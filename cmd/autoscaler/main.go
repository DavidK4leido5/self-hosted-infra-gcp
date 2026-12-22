package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

type serviceState struct {
	name       string
	replicas   int
	lastChange time.Time
}

type autoscaler struct {
	promURL     string
	composeDir  string
	interval    time.Duration
	cooldown    time.Duration
	targetRPS   float64
	minReplicas int
	maxReplicas int
	maxStepUp   int
	maxStepDown int
	window      time.Duration
	client      *http.Client
	services    []*serviceState
}

// desiredReplicas converts a total request rate into a replica count.
func desiredReplicas(totalRPS, targetRPS float64, minReplicas, maxReplicas int) int {
	if targetRPS <= 0 {
		return minReplicas
	}
	desired := int(math.Ceil(totalRPS / targetRPS))
	if desired < minReplicas {
		desired = minReplicas
	}
	if desired > maxReplicas {
		desired = maxReplicas
	}
	return desired
}

func main() {
	promURL := flag.String("prometheus", envOr("PROMETHEUS_URL", "http://127.0.0.1:9090"), "Prometheus base URL")
	composeDir := flag.String("compose-dir", ".", "directory containing compose.yaml")
	interval := flag.Duration("interval", 5*time.Second, "how often to evaluate")
	cooldown := flag.Duration("cooldown", 15*time.Second, "minimum time between replica changes")
	targetRPS := flag.Float64("target-rps", 20, "target requests per second per replica")
	minReplicas := flag.Int("min-replicas", 1, "minimum replicas per service")
	maxReplicas := flag.Int("max-replicas", 4, "maximum replicas per service")
	maxStepUp := flag.Int("max-step-up", 2, "maximum replicas added in one adjustment")
	maxStepDown := flag.Int("max-step-down", 1, "maximum replicas removed in one adjustment")
	window := flag.Duration("window", 30*time.Second, "rate window used for the request rate")
	runFor := flag.Duration("run-for", 0, "stop after this duration; 0 runs until interrupted")
	flag.Parse()

	if *targetRPS <= 0 || *minReplicas < 1 || *maxReplicas < *minReplicas || *interval <= 0 || *cooldown < 0 || *maxStepUp < 1 || *maxStepDown < 1 {
		slog.Error("invalid autoscaler settings")
		os.Exit(2)
	}

	a := &autoscaler{
		promURL:     strings.TrimRight(*promURL, "/"),
		composeDir:  *composeDir,
		interval:    *interval,
		cooldown:    *cooldown,
		targetRPS:   *targetRPS,
		minReplicas: *minReplicas,
		maxReplicas: *maxReplicas,
		maxStepUp:   *maxStepUp,
		maxStepDown: *maxStepDown,
		window:      *window,
		client:      &http.Client{Timeout: 5 * time.Second},
		services:    []*serviceState{{name: "gateway"}, {name: "links"}},
	}

	ctx := context.Background()
	if *runFor > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, *runFor)
		defer cancel()
	}

	slog.Info("autoscaler started", "prometheus", a.promURL, "target_rps", a.targetRPS, "min", a.minReplicas, "max", a.maxReplicas, "interval", a.interval, "cooldown", a.cooldown)
	a.initializeReplicas(ctx)
	a.run(ctx)
}

// initializeReplicas reads the actual Compose replica counts once at startup.
// Prometheus discovery can lag after a manual scale-down, so it is not used as
// the startup source of truth.
func (a *autoscaler) initializeReplicas(ctx context.Context) {
	counts, err := a.composeRunningCounts(ctx)
	if err != nil {
		slog.Warn("could not initialize replica counts from Compose", "err", err)
		return
	}
	for _, svc := range a.services {
		if n := counts[svc.name]; n > 0 {
			svc.replicas = n
			slog.Info("initial replica count", "service", svc.name, "replicas", n)
		}
	}
}

// composeRunningCounts counts currently running containers per Compose service.
// It is also used for reconciliation, so a killed replica is replaced without
// waiting for Prometheus discovery and health counters to catch up.
func (a *autoscaler) composeRunningCounts(ctx context.Context) (map[string]int, error) {
	cmd := exec.CommandContext(ctx, "docker", "compose", "ps", "--format", "{{.Service}}")
	cmd.Dir = a.composeDir
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}
	counts := make(map[string]int)
	for _, line := range strings.Split(string(out), "\n") {
		name := strings.TrimSpace(line)
		if name != "" {
			counts[name]++
		}
	}
	return counts, nil
}

func (a *autoscaler) run(ctx context.Context) {
	for {
		a.tick(ctx)
		select {
		case <-ctx.Done():
			slog.Info("autoscaler stopped")
			return
		case <-time.After(a.interval):
		}
	}
}

func (a *autoscaler) tick(ctx context.Context) {
	now := time.Now()
	next := make(map[string]int, len(a.services))
	changed := make(map[string]bool, len(a.services))
	reconciled := make(map[string]bool, len(a.services))

	runningCounts, err := a.composeRunningCounts(ctx)
	if err != nil {
		slog.Warn("skipping tick: compose state unavailable", "err", err)
		return
	}

	for _, svc := range a.services {
		observedF, err := a.query(ctx, fmt.Sprintf(`count(up{job="%s"})`, svc.name))
		if err != nil {
			slog.Warn("skipping tick: replica count unavailable", "service", svc.name, "err", err)
			return
		}
		healthyF, err := a.query(ctx, fmt.Sprintf(`count(up{job="%s"} == 1)`, svc.name))
		if err != nil {
			slog.Warn("skipping tick: healthy replica count unavailable", "service", svc.name, "err", err)
			return
		}
		rps, err := a.query(ctx, fmt.Sprintf(`sum(rate(shortener_http_requests_total{service="%s"}[%s]))`, svc.name, a.window))
		if err != nil {
			slog.Warn("skipping tick: request rate unavailable", "service", svc.name, "err", err)
			return
		}
		observed := int(math.Round(observedF))
		healthy := int(math.Round(healthyF))
		if observed < 1 || healthy < 1 {
			slog.Warn("skipping tick: no healthy replicas", "service", svc.name, "observed", observed, "healthy", healthy)
			return
		}

		// Prometheus discovery lags Docker Compose by a few seconds. Keep the
		// authoritative replica count in memory so a scale-up of one service
		// cannot pass a stale count for the other service back to Compose.
		if svc.replicas == 0 {
			svc.replicas = observed
		}
		cur := svc.replicas
		perReplica := rps / float64(healthy)
		desired := desiredReplicas(rps, a.targetRPS, a.minReplicas, a.maxReplicas)
		running := runningCounts[svc.name]
		n := cur
		action := "none"
		switch {
		case desired == cur:
			if (observed < cur || healthy < cur || running < cur) && now.Sub(svc.lastChange) >= a.cooldown {
				action = "reconcile"
				reconciled[svc.name] = true
			}
		case now.Sub(svc.lastChange) < a.cooldown:
			action = "cooldown"
		case desired > cur:
			n = cur + a.maxStepUp
			if n > desired {
				n = desired
			}
			action = "scale-up"
		case desired < cur && perReplica < a.targetRPS*0.5:
			n = cur - a.maxStepDown
			if n < desired {
				n = desired
			}
			action = "scale-down"
		default:
			action = "hold"
		}
		slog.Info("autoscaler tick",
			"service", svc.name,
			"current_replicas", cur,
			"observed_replicas", observed,
			"running_replicas", running,
			"healthy", healthy,
			"rps", round2(rps),
			"per_replica_rps", round2(perReplica),
			"target_rps", a.targetRPS,
			"desired", desired,
			"action", action,
		)
		next[svc.name] = n
		changed[svc.name] = n != cur
	}

	if !changed["gateway"] && !changed["links"] && !reconciled["gateway"] && !reconciled["links"] {
		return
	}

	if err := a.scale(ctx, next["gateway"], next["links"]); err != nil {
		slog.Error("scale command failed", "err", err)
		return
	}
	for _, svc := range a.services {
		if reconciled[svc.name] {
			slog.Info("reconcile applied", "service", svc.name, "replicas", svc.replicas)
			svc.lastChange = time.Now()
		}
		if changed[svc.name] {
			slog.Info("scale applied", "service", svc.name, "from", svc.replicas, "to", next[svc.name])
			svc.replicas = next[svc.name]
			svc.lastChange = time.Now()
		}
	}
}

func (a *autoscaler) query(ctx context.Context, expr string) (float64, error) {
	u := a.promURL + "/api/v1/query?" + url.Values{"query": {expr}}.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return 0, err
	}
	resp, err := a.client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return 0, err
	}
	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("prometheus status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var payload struct {
		Status string `json:"status"`
		Error  string `json:"error"`
		Data   struct {
			Result []struct {
				Value [2]json.RawMessage `json:"value"`
			} `json:"result"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return 0, err
	}
	if payload.Status != "success" {
		return 0, fmt.Errorf("prometheus query failed: %s", payload.Error)
	}
	if len(payload.Data.Result) == 0 {
		return 0, errors.New("prometheus returned no data")
	}
	v, err := parseValue(payload.Data.Result[0].Value[1])
	if err != nil {
		return 0, err
	}
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0, errors.New("prometheus returned a non-finite value")
	}
	return v, nil
}

// parseValue accepts both the string and numeric JSON forms Prometheus uses.
func parseValue(raw json.RawMessage) (float64, error) {
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		return strconv.ParseFloat(s, 64)
	}
	var v float64
	if err := json.Unmarshal(raw, &v); err != nil {
		return 0, err
	}
	return v, nil
}

func (a *autoscaler) scale(ctx context.Context, gateway, links int) error {
	args := []string{
		"compose", "up", "-d", "--no-recreate",
		"--scale", fmt.Sprintf("gateway=%d", gateway),
		"--scale", fmt.Sprintf("links=%d", links),
		"gateway", "links",
	}
	cmd := exec.CommandContext(ctx, "docker", args...)
	cmd.Dir = a.composeDir
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

func envOr(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}
