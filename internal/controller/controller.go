package controller

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"shortener/internal/xds"
)

// EndpointPublisher is the xDS surface used by the controller.
type EndpointPublisher interface {
	Update(pools xds.PoolEndpoints) (bool, error)
}

type probeTarget struct {
	name, ip string
	port     int
}

type vmState struct {
	Instance
	Ready          bool
	Draining       bool
	UnhealthySince time.Time
	FirstSeen      time.Time
	DeleteAt       time.Time
	DeleteLogged   bool
}

// PoolState is the controller's in-memory view of one service pool.
type PoolState struct {
	Config             PoolConfig
	Desired            int
	UpStreak           int
	DownStreak         int
	LastScale          time.Time
	CPU                *float64
	Initialized        bool
	VMStates           map[string]*vmState
	PendingCreates     map[string]time.Time
	CreateBackoffUntil time.Time
}

// Controller reconciles VM pools against GCE and publishes ready endpoints.
type Controller struct {
	cfg          Config
	bootstrap    BootstrapConfig
	provider     VMProvider
	xds          EndpointPublisher
	promURL      string
	healthClient *http.Client
	promClient   *http.Client
	now          func() time.Time
	log          *slog.Logger

	mu         sync.Mutex
	pools      map[string]*PoolState
	order      []string
	reconciled bool
	xdsOK      bool
}

// New builds a controller for a validated config.
func New(cfg Config, bootstrap BootstrapConfig, provider VMProvider, xdsServer EndpointPublisher, prometheusURL string) *Controller {
	c := &Controller{
		cfg:          cfg,
		bootstrap:    bootstrap,
		provider:     provider,
		xds:          xdsServer,
		promURL:      strings.TrimRight(prometheusURL, "/"),
		healthClient: &http.Client{Timeout: 1500 * time.Millisecond},
		promClient:   &http.Client{Timeout: 3 * time.Second},
		now:          time.Now,
		log:          slog.Default(),
		pools:        make(map[string]*PoolState, len(cfg.Pools)),
	}
	for _, pool := range cfg.Pools {
		c.pools[pool.Name] = &PoolState{
			Config:         pool,
			Desired:        pool.Min,
			VMStates:       make(map[string]*vmState),
			PendingCreates: make(map[string]time.Time),
		}
		c.order = append(c.order, pool.Name)
	}
	return c
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func (c *Controller) SetLogger(log *slog.Logger) {
	if log != nil {
		c.log = log
	}
}

// Run reconciles immediately and then on fixed health and CPU sample ticks.
func (c *Controller) Run(ctx context.Context) {
	if err := c.Reconcile(ctx); err != nil {
		c.log.Error("initial reconcile failed", "error", err)
	}
	healthTicker := time.NewTicker(seconds(c.cfg.HealthIntervalSeconds))
	scaleTicker := time.NewTicker(seconds(c.cfg.SampleIntervalSeconds))
	defer healthTicker.Stop()
	defer scaleTicker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-healthTicker.C:
			if err := c.Reconcile(ctx); err != nil {
				c.log.Warn("reconcile failed", "error", err)
			}
		case <-scaleTicker.C:
			if c.Scale(ctx) {
				if err := c.Reconcile(ctx); err != nil {
					c.log.Warn("reconcile after scaling failed", "error", err)
				}
			}
		}
	}
}

// Reconcile lists workers, probes readiness, self-heals failures, applies
// desired counts, and publishes the current endpoints.
func (c *Controller) Reconcile(ctx context.Context) error {
	c.mu.Lock()
	defer c.mu.Unlock()

	now := c.now()
	managed, err := c.provider.ListManaged(ctx)
	if err != nil {
		return err
	}

	byName := make(map[string]Instance, len(managed))
	grouped := make(map[string][]Instance)
	for _, inst := range managed {
		byName[inst.Name] = inst
		if _, ok := c.pools[inst.Pool]; !ok {
			c.log.Warn("ignoring worker with unknown pool label", "instance", inst.Name, "pool", inst.Pool)
			continue
		}
		grouped[inst.Pool] = append(grouped[inst.Pool], inst)
	}

	bootGrace := seconds(c.cfg.BootGraceSeconds)
	for _, name := range c.order {
		pool := c.pools[name]
		for vmName := range pool.VMStates {
			if _, ok := byName[vmName]; !ok {
				delete(pool.VMStates, vmName)
			}
		}
		for vmName, since := range pool.PendingCreates {
			if _, ok := byName[vmName]; ok {
				delete(pool.PendingCreates, vmName)
				continue
			}
			if now.Sub(since) > bootGrace+2*time.Minute {
				delete(pool.PendingCreates, vmName)
				c.log.Warn("worker create did not appear; will retry", "pool", name, "instance", vmName)
			}
		}
		if !pool.Initialized {
			existing := len(grouped[name])
			pool.Desired = clampInt(existing, pool.Config.Min, pool.Config.Max)
			pool.Initialized = true
			c.log.Info("pool initialized", "pool", name, "existing", existing, "desired", pool.Desired)
		}
		for _, inst := range grouped[name] {
			state, ok := pool.VMStates[inst.Name]
			if !ok {
				state = &vmState{FirstSeen: now}
				pool.VMStates[inst.Name] = state
			}
			state.Instance = inst
		}
	}

	var targets []probeTarget
	for _, name := range c.order {
		pool := c.pools[name]
		for _, state := range pool.VMStates {
			if !state.Draining && state.Status == "RUNNING" && state.IP != "" {
				targets = append(targets, probeTarget{name: state.Name, ip: state.IP, port: pool.Config.Port})
			}
		}
	}
	probes := c.probeAll(ctx, targets)

	unhealthyGrace := seconds(c.cfg.UnhealthyGraceSeconds)
	for _, name := range c.order {
		pool := c.pools[name]
		for _, state := range pool.VMStates {
			if state.Draining {
				state.Ready = false
				if !now.Before(state.DeleteAt) {
					if err := c.provider.Delete(ctx, state.Name); err != nil {
						c.log.Warn("delete worker failed; will retry", "pool", name, "instance", state.Name, "error", err)
					} else if !state.DeleteLogged {
						c.log.Info("deleted worker", "pool", name, "instance", state.Name)
					}
					state.DeleteLogged = true
					state.DeleteAt = now.Add(2 * time.Second)
				}
				continue
			}

			healthy := probes[state.Name] && state.Status == "RUNNING" && state.IP != ""
			if healthy {
				state.Ready = true
				state.UnhealthySince = time.Time{}
				continue
			}
			state.Ready = false
			if state.UnhealthySince.IsZero() {
				state.UnhealthySince = now
			}
			created := state.CreatedAt
			if created.IsZero() {
				created = state.FirstSeen
			}
			if now.Sub(created) >= bootGrace && now.Sub(state.UnhealthySince) >= unhealthyGrace {
				state.Draining = true
				state.DeleteAt = now
				c.log.Warn("replacing unhealthy worker", "pool", name, "instance", state.Name, "unhealthyFor", now.Sub(state.UnhealthySince).Round(time.Second).String())
			}
		}
	}

	for _, name := range c.order {
		pool := c.pools[name]
		active := len(pool.PendingCreates)
		for _, state := range pool.VMStates {
			if !state.Draining {
				active++
			}
		}
		desired := clampInt(pool.Desired, pool.Config.Min, pool.Config.Max)
		pool.Desired = desired

		switch {
		case active > desired:
			excess := active - desired
			candidates := make([]*vmState, 0, active)
			for _, state := range pool.VMStates {
				if !state.Draining {
					candidates = append(candidates, state)
				}
			}
			sort.Slice(candidates, func(i, j int) bool {
				if candidates[i].Ready != candidates[j].Ready {
					return !candidates[i].Ready
				}
				return candidates[i].CreatedAt.After(candidates[j].CreatedAt)
			})
			if excess > len(candidates) {
				excess = len(candidates)
			}
			for i := 0; i < excess; i++ {
				state := candidates[i]
				state.Draining = true
				state.Ready = false
				state.DeleteAt = now.Add(seconds(c.cfg.DrainSeconds))
				c.log.Info("draining worker for scale-in", "pool", name, "instance", state.Name, "drainSeconds", c.cfg.DrainSeconds)
			}
		case active < desired:
			if now.Before(pool.CreateBackoffUntil) {
				continue
			}
			need := desired - active
			script, scriptErr := c.bootstrap.WorkerStartupScript(name)
			if scriptErr != nil {
				c.log.Error("generate worker startup script", "pool", name, "error", scriptErr)
				continue
			}
			for i := 0; i < need; i++ {
				vmName, nameErr := newWorkerName(name, byName, pool.PendingCreates)
				if nameErr != nil {
					c.log.Error("generate worker name", "pool", name, "error", nameErr)
					break
				}
				req := CreateRequest{
					Name:          vmName,
					Pool:          name,
					MachineType:   pool.Config.MachineType,
					StartupScript: script,
				}
				if err := c.provider.Create(ctx, req); err != nil {
					c.log.Error("create worker", "pool", name, "instance", vmName, "error", err)
					pool.CreateBackoffUntil = now.Add(10 * time.Second)
					break
				}
				pool.CreateBackoffUntil = time.Time{}
				pool.PendingCreates[vmName] = now
				c.log.Info("created worker", "pool", name, "instance", vmName)
			}
		}
	}

	endpoints := make(xds.PoolEndpoints, len(c.order))
	for _, name := range c.order {
		pool := c.pools[name]
		for _, state := range pool.VMStates {
			if state.Ready && !state.Draining && state.IP != "" {
				endpoints[name] = append(endpoints[name], xds.Endpoint{Address: state.IP, Port: uint32(pool.Config.Port)})
			}
		}
	}
	changed, xdsErr := c.xds.Update(endpoints)
	if xdsErr != nil {
		c.log.Error("publish xds endpoints", "error", xdsErr)
		c.xdsOK = false
	} else {
		c.xdsOK = true
		if changed {
			c.log.Info("published xds endpoints", "pools", endpointSummary(endpoints))
		}
	}
	c.reconciled = true
	return nil
}

func endpointSummary(endpoints xds.PoolEndpoints) string {
	parts := make([]string, 0, len(endpoints))
	for name, list := range endpoints {
		parts = append(parts, fmt.Sprintf("%s=%d", name, len(list)))
	}
	sort.Strings(parts)
	return strings.Join(parts, ",")
}

func (c *Controller) probeAll(ctx context.Context, targets []probeTarget) map[string]bool {
	results := make(map[string]bool, len(targets))
	var wg sync.WaitGroup
	var mu sync.Mutex
	for _, target := range targets {
		wg.Add(1)
		go func(target probeTarget) {
			defer wg.Done()
			healthy := c.probeReady(ctx, target.ip, target.port)
			mu.Lock()
			results[target.name] = healthy
			mu.Unlock()
		}(target)
	}
	wg.Wait()
	return results
}

func (c *Controller) probeReady(ctx context.Context, ip string, port int) bool {
	probeCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, "http://"+net.JoinHostPort(ip, strconv.Itoa(port))+"/readyz", nil)
	if err != nil {
		return false
	}
	resp, err := c.healthClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 512))
	return resp.StatusCode >= 200 && resp.StatusCode < 300
}

// Scale samples per-pool average host CPU from Prometheus and applies the
// hysteresis policy. It returns true when a desired count changed.
func (c *Controller) Scale(ctx context.Context) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.reconciled {
		return false
	}
	changed := false
	for _, name := range c.order {
		pool := c.pools[name]
		cpu, ok, err := c.queryCPU(ctx, name)
		if err != nil {
			c.log.Warn("cpu sample failed", "pool", name, "error", err)
			pool.CPU = nil
			pool.UpStreak = 0
			pool.DownStreak = 0
			continue
		}
		if !ok {
			pool.CPU = nil
			pool.UpStreak = 0
			pool.DownStreak = 0
			continue
		}
		value := cpu
		pool.CPU = &value
		action := evaluateScale(c.cfg, pool, c.now())
		if action > 0 {
			c.log.Info("scaled pool up", "pool", name, "cpuPercent", cpu, "desired", pool.Desired)
			changed = true
		} else if action < 0 {
			c.log.Info("scaled pool down", "pool", name, "cpuPercent", cpu, "desired", pool.Desired)
			changed = true
		}
	}
	return changed
}

func (c *Controller) queryCPU(ctx context.Context, pool string) (float64, bool, error) {
	if c.promURL == "" {
		return 0, false, fmt.Errorf("PROMETHEUS_URL is empty")
	}
	query := fmt.Sprintf("avg(shortener_host_cpu_utilization_percent{service=%q})", pool)
	target := c.promURL + "/api/v1/query?" + url.Values{"query": []string{query}}.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return 0, false, err
	}
	resp, err := c.promClient.Do(req)
	if err != nil {
		return 0, false, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return 0, false, err
	}
	if resp.StatusCode != http.StatusOK {
		return 0, false, fmt.Errorf("prometheus returned %d", resp.StatusCode)
	}
	var payload map[string]any
	if err := json.Unmarshal(data, &payload); err != nil {
		return 0, false, fmt.Errorf("decode prometheus response: %w", err)
	}
	if status, _ := payload["status"].(string); status != "success" {
		return 0, false, fmt.Errorf("prometheus query failed: %v", payload["error"])
	}
	dataMap, _ := payload["data"].(map[string]any)
	result, _ := dataMap["result"].([]any)
	if len(result) == 0 {
		return 0, false, nil
	}
	first, _ := result[0].(map[string]any)
	value, _ := first["value"].([]any)
	if len(value) < 2 {
		return 0, false, fmt.Errorf("prometheus result has no value")
	}
	raw, _ := value[1].(string)
	parsed, err := strconv.ParseFloat(raw, 64)
	if err != nil {
		return 0, false, fmt.Errorf("parse cpu sample: %w", err)
	}
	return parsed, true, nil
}

func newWorkerName(pool string, used map[string]Instance, pending map[string]time.Time) (string, error) {
	for i := 0; i < 8; i++ {
		buf := make([]byte, 3)
		if _, err := rand.Read(buf); err != nil {
			return "", err
		}
		name := "shortener-" + pool + "-" + hex.EncodeToString(buf)
		if _, exists := used[name]; exists {
			continue
		}
		if _, exists := pending[name]; exists {
			continue
		}
		return name, nil
	}
	return "", fmt.Errorf("could not generate a unique worker name")
}

// Ready reports whether every pool has at least its minimum number of ready
// endpoints and xDS publishing is healthy.
func (c *Controller) Ready() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.reconciled || !c.xdsOK {
		return false
	}
	for _, name := range c.order {
		pool := c.pools[name]
		ready := 0
		for _, state := range pool.VMStates {
			if state.Ready && !state.Draining {
				ready++
			}
		}
		if ready < pool.Config.Min {
			return false
		}
	}
	return true
}

// Status returns a JSON-friendly snapshot for up.sh and operators.
func (c *Controller) Status() map[string]any {
	c.mu.Lock()
	defer c.mu.Unlock()
	pools := make([]any, 0, len(c.order))
	for _, name := range c.order {
		pool := c.pools[name]
		vms := make([]any, 0, len(pool.VMStates))
		ready, draining := 0, 0
		names := make([]string, 0, len(pool.VMStates))
		for n := range pool.VMStates {
			names = append(names, n)
		}
		sort.Strings(names)
		for _, n := range names {
			state := pool.VMStates[n]
			if state.Ready && !state.Draining {
				ready++
			}
			if state.Draining {
				draining++
			}
			vms = append(vms, map[string]any{
				"name":       state.Name,
				"ip":         state.IP,
				"status":     state.Status,
				"ready":      state.Ready,
				"draining":   state.Draining,
				"created_at": state.CreatedAt,
			})
		}
		pending := make([]string, 0, len(pool.PendingCreates))
		for n := range pool.PendingCreates {
			pending = append(pending, n)
		}
		sort.Strings(pending)
		entry := map[string]any{
			"name":     name,
			"desired":  pool.Desired,
			"min":      pool.Config.Min,
			"max":      pool.Config.Max,
			"port":     pool.Config.Port,
			"ready":    ready,
			"draining": draining,
			"pending":  pending,
			"vms":      vms,
		}
		if pool.CPU != nil {
			entry["cpu_percent"] = *pool.CPU
		}
		pools = append(pools, entry)
	}
	return map[string]any{
		"reconciled":         c.reconciled,
		"xds_ok":             c.xdsOK,
		"ready":              c.ReadyLocked(),
		"target_cpu_percent": c.cfg.TargetCPUPercent,
		"pools":              pools,
	}
}

// ReadyLocked is Ready without taking the lock; callers must hold c.mu.
func (c *Controller) ReadyLocked() bool {
	if !c.reconciled || !c.xdsOK {
		return false
	}
	for _, name := range c.order {
		pool := c.pools[name]
		ready := 0
		for _, state := range pool.VMStates {
			if state.Ready && !state.Draining {
				ready++
			}
		}
		if ready < pool.Config.Min {
			return false
		}
	}
	return true
}

// PromTargets lists scrape targets for one pool.
func (c *Controller) PromTargets(pool string) []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	ps, ok := c.pools[pool]
	if !ok {
		return nil
	}
	targets := make([]string, 0, len(ps.VMStates))
	for _, state := range ps.VMStates {
		if state.Status == "RUNNING" && state.IP != "" && !state.Draining {
			targets = append(targets, net.JoinHostPort(state.IP, strconv.Itoa(ps.Config.Port)))
		}
	}
	sort.Strings(targets)
	return targets
}

func (c *Controller) HasPool(name string) bool {
	_, ok := c.pools[name]
	return ok
}

func (c *Controller) PoolPort(name string) (int, bool) {
	pool, ok := c.pools[name]
	if !ok {
		return 0, false
	}
	return pool.Config.Port, true
}

func (c *Controller) PoolNames() []string {
	return append([]string(nil), c.order...)
}

func (c *Controller) BootstrapScript(pool string) (string, error) {
	port, ok := c.PoolPort(pool)
	if !ok {
		return "", fmt.Errorf("unknown pool")
	}
	return c.bootstrap.ServiceBootstrapScript(pool, port)
}

func (c *Controller) Config() Config {
	return c.cfg
}
