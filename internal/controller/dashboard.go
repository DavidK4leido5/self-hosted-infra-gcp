package controller

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	dashboardInterval          = 2 * time.Second
	dashboardHistoryWindow     = 300 * time.Second
	dashboardMaxEvents         = 200
	dashboardMaxLogs           = 200
	dashboardQueryTimeout      = 1500 * time.Millisecond
	dashboardPendingTTL        = 10 * time.Minute
	dashboardPendingRemovedTTL = 2 * time.Minute
)

const (
	dashboardEdgeIngressGateway = "ingress-gateway"
	dashboardEdgeGatewayAuth    = "gateway-auth"
	dashboardEdgeGatewayLinks   = "gateway-links"
)

var dashboardEdgeOrder = []string{dashboardEdgeIngressGateway, dashboardEdgeGatewayAuth, dashboardEdgeGatewayLinks}

type dashboardSpecs struct {
	InstanceType string  `json:"instanceType"`
	VCPU         int     `json:"vcpu"`
	MemoryGb     float64 `json:"memoryGb"`
	DiskGb       int     `json:"diskGb"`
}

type dashboardVM struct {
	ID            string         `json:"id"`
	Name          string         `json:"name"`
	Service       string         `json:"service"`
	Slot          int            `json:"slot"`
	State         string         `json:"state"`
	CPUPercent    float64        `json:"cpuPercent"`
	MemoryPercent float64        `json:"memoryPercent"`
	NetworkMbps   float64        `json:"networkMbps"`
	LatencyMs     float64        `json:"latencyMs"`
	IPAddress     string         `json:"ipAddress"`
	Zone          string         `json:"zone"`
	Specs         dashboardSpecs `json:"specs"`
	StartedAt     int64          `json:"startedAt"`
	Reason        string         `json:"reason,omitempty"`
}

type dashboardVMSample struct {
	VMID          string  `json:"vmId"`
	Name          string  `json:"name"`
	Service       string  `json:"service"`
	Slot          int     `json:"slot"`
	CPUPercent    float64 `json:"cpuPercent"`
	MemoryPercent float64 `json:"memoryPercent"`
	NetworkMbps   float64 `json:"networkMbps"`
	LatencyMs     float64 `json:"latencyMs"`
}

type dashboardPoolState struct {
	Service             string  `json:"service"`
	MinVms              int     `json:"minVms"`
	MaxVms              int     `json:"maxVms"`
	DesiredVms          int     `json:"desiredVms"`
	CPUPercent          float64 `json:"cpuPercent"`
	TargetCpuPercent    float64 `json:"targetCpuPercent"`
	ScaleDownCpuPercent float64 `json:"scaleDownCpuPercent"`
	RequestsPerSec      float64 `json:"requestsPerSec"`
}

type dashboardPoolHistory struct {
	Service        string  `json:"service"`
	RunningVms     int     `json:"runningVms"`
	HealthyVms     int     `json:"healthyVms"`
	DesiredVms     int     `json:"desiredVms"`
	CPUPercent     float64 `json:"cpuPercent"`
	MemoryPercent  float64 `json:"memoryPercent"`
	NetworkMbps    float64 `json:"networkMbps"`
	LatencyMs      float64 `json:"latencyMs"`
	RequestsPerSec float64 `json:"requestsPerSec"`
}

type dashboardHTTPEdge struct {
	Edge             string  `json:"edge"`
	RequestsPerSec   float64 `json:"requestsPerSec"`
	P95LatencyMs     float64 `json:"p95LatencyMs"`
	ErrorRatePercent float64 `json:"errorRatePercent"`
}

type dashboardHistoryPoint struct {
	Timestamp          int64                  `json:"timestamp"`
	RequestsPerSec     float64                `json:"requestsPerSec"`
	P95LatencyMs       float64                `json:"p95LatencyMs"`
	ErrorRatePercent   float64                `json:"errorRatePercent"`
	PeakPoolCpuPercent float64                `json:"peakPoolCpuPercent"`
	Pools              []dashboardPoolHistory `json:"pools"`
	VMs                []dashboardVMSample    `json:"vms"`
	HTTPEdges          []dashboardHTTPEdge    `json:"httpEdges"`
}

type dashboardMetrics struct {
	RequestsPerSec     float64 `json:"requestsPerSec"`
	P95LatencyMs       float64 `json:"p95LatencyMs"`
	ErrorRatePercent   float64 `json:"errorRatePercent"`
	PeakPoolCpuPercent float64 `json:"peakPoolCpuPercent"`
	AvgCpuPercent      float64 `json:"avgCpuPercent"`
	AvgMemoryPercent   float64 `json:"avgMemoryPercent"`
	AvgLatencyMs       float64 `json:"avgLatencyMs"`
	AvgNetworkMbps     float64 `json:"avgNetworkMbps"`
}

type dashboardEvent struct {
	ID          string `json:"id"`
	Timestamp   int64  `json:"timestamp"`
	Service     string `json:"service"`
	Action      string `json:"action"`
	Reason      string `json:"reason"`
	DurationSec int    `json:"durationSec"`
	VMName      string `json:"vmName,omitempty"`
	Replacement string `json:"replacement,omitempty"`
	FromVms     int    `json:"fromVms,omitempty"`
	ToVms       int    `json:"toVms,omitempty"`
}

type dashboardLogEntry struct {
	ID        string         `json:"id"`
	Timestamp int64          `json:"timestamp"`
	VMID      *string        `json:"vmId"`
	VMName    string         `json:"vmName"`
	Level     string         `json:"level"`
	Message   string         `json:"message"`
	Fields    map[string]any `json:"fields"`
}

type dashboardSnapshot struct {
	Timestamp int64                   `json:"timestamp"`
	Pools     []dashboardPoolState    `json:"pools"`
	VMs       []dashboardVM           `json:"vms"`
	Metrics   dashboardMetrics        `json:"metrics"`
	History   []dashboardHistoryPoint `json:"history"`
	Events    []dashboardEvent        `json:"events"`
	Logs      []dashboardLogEntry     `json:"logs"`
}

// dashboardStatus mirrors the JSON produced by Controller.Status.
type dashboardStatus struct {
	Reconciled bool                  `json:"reconciled"`
	Pools      []dashboardStatusPool `json:"pools"`
}

type dashboardStatusPool struct {
	Name       string              `json:"name"`
	Desired    int                 `json:"desired"`
	Min        int                 `json:"min"`
	Max        int                 `json:"max"`
	Port       int                 `json:"port"`
	Ready      int                 `json:"ready"`
	Draining   int                 `json:"draining"`
	Pending    []string            `json:"pending"`
	CPUPercent *float64            `json:"cpu_percent"`
	VMs        []dashboardStatusVM `json:"vms"`
}

type dashboardStatusVM struct {
	Name      string    `json:"name"`
	IP        string    `json:"ip"`
	Status    string    `json:"status"`
	Ready     bool      `json:"ready"`
	Draining  bool      `json:"draining"`
	CreatedAt time.Time `json:"created_at"`
}

type dashboardPoolView struct {
	healthy int
	active  int
	states  map[string]string
}

type dashboardFrame struct {
	poolStates   []dashboardPoolState
	vms          []dashboardVM
	historyPools []dashboardPoolHistory
	historyVMs   []dashboardVMSample
	edges        []dashboardHTTPEdge
	metrics      dashboardMetrics
	states       map[string]map[string]string
	desired      map[string]int
	pending      map[string][]string
	views        map[string]dashboardPoolView
	cpuByPool    map[string]float64
}

type dashboardPoolTrack struct {
	desired        int
	states         map[string]string
	pendingRemoved map[string]time.Time
	explained      map[string]bool
}

type dashboardPendingEvent struct {
	id          string
	service     string
	action      string
	vmName      string
	replacement string
	toVms       int
	started     time.Time
}

type promSample struct {
	Metric map[string]string
	Value  float64
}

type dashboardPromData struct {
	edges          map[string]dashboardHTTPEdge
	poolRPS        map[string]float64
	cpuSamples     map[string][]promSample
	memSamples     []promSample
	latencySamples map[string][]promSample
}

// DashboardCollector polls controller status and Prometheus every two seconds
// and keeps a five minute history for GET /dashboard/snapshot.
type DashboardCollector struct {
	ctrl *Controller
	cfg  Config
	zone string

	now        func() time.Time
	interval   time.Duration
	promURL    string
	promClient *http.Client

	mu           sync.RWMutex
	snapshotJSON []byte
	history      []dashboardHistoryPoint
	events       []dashboardEvent
	logs         []dashboardLogEntry
	eventSeq     int
	logSeq       int
	pending      map[string]*dashboardPendingEvent
	prev         map[string]*dashboardPoolTrack
}

// NewDashboardCollector builds a collector for the controller. The first
// sample is taken immediately by Run; a cold snapshot is seeded so the handler
// can always serve valid JSON.
func NewDashboardCollector(ctrl *Controller, cfg Config, zone string) *DashboardCollector {
	d := &DashboardCollector{
		ctrl:     ctrl,
		cfg:      cfg,
		zone:     zone,
		now:      time.Now,
		interval: dashboardInterval,
		history:  make([]dashboardHistoryPoint, 0),
		events:   make([]dashboardEvent, 0),
		logs:     make([]dashboardLogEntry, 0),
		pending:  make(map[string]*dashboardPendingEvent),
		prev:     make(map[string]*dashboardPoolTrack),
	}
	if ctrl != nil {
		d.promURL = strings.TrimRight(ctrl.promURL, "/")
		d.promClient = ctrl.promClient
	}
	if d.promClient == nil {
		d.promClient = &http.Client{Timeout: 3 * time.Second}
	}
	now := d.now()
	d.logs = append(d.logs, dashboardLogEntry{
		ID:        d.nextLogID(),
		Timestamp: now.UnixMilli(),
		VMName:    "controller",
		Level:     "info",
		Message:   "Dashboard collector started; scaling events and logs are derived from controller status samples",
		Fields:    map[string]any{"source": "controller", "derived": true},
	})
	d.seedSnapshotLocked(now)
	return d
}

// Run samples immediately and then on the collector interval until ctx ends.
func (d *DashboardCollector) Run(ctx context.Context) {
	d.collect(ctx)
	interval := d.interval
	if interval <= 0 {
		interval = dashboardInterval
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			d.collect(ctx)
		}
	}
}

// snapshotJSONBytes returns the last cached snapshot. The returned bytes are
// never mutated after publication, so handlers can write them without holding
// the collector lock.
func (d *DashboardCollector) snapshotJSONBytes() []byte {
	d.mu.RLock()
	defer d.mu.RUnlock()
	if len(d.snapshotJSON) == 0 {
		return []byte("{}")
	}
	return d.snapshotJSON
}

// Reset clears the derived history, events, and logs without restarting the
// controller, so existing xDS streams and gateway sidecars stay connected.
func (d *DashboardCollector) Reset() {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.history = make([]dashboardHistoryPoint, 0)
	d.events = make([]dashboardEvent, 0)
	d.logs = make([]dashboardLogEntry, 0)
	d.eventSeq = 0
	d.logSeq = 0
	d.pending = make(map[string]*dashboardPendingEvent)
	d.prev = make(map[string]*dashboardPoolTrack)
	now := d.now()
	d.logs = append(d.logs, dashboardLogEntry{
		ID:        d.nextLogID(),
		Timestamp: now.UnixMilli(),
		VMName:    "controller",
		Level:     "info",
		Message:   "Dashboard history reset; workers and xDS streams untouched",
		Fields:    map[string]any{"source": "controller", "derived": true},
	})
	d.seedSnapshotLocked(now)
}

func (d *DashboardCollector) nextLogID() string {
	d.logSeq++
	return fmt.Sprintf("log-%d", d.logSeq)
}

func (d *DashboardCollector) collect(ctx context.Context) {
	now := d.now()
	status, err := d.readStatus()
	if err != nil {
		return
	}
	qctx, cancel := context.WithTimeout(ctx, dashboardQueryTimeout)
	prom := d.queryMetrics(qctx)
	cancel()
	d.recordSample(now, status, prom)
}

func (d *DashboardCollector) readStatus() (dashboardStatus, error) {
	if d.ctrl == nil {
		return dashboardStatus{}, fmt.Errorf("dashboard collector has no controller")
	}
	raw, err := json.Marshal(d.ctrl.Status())
	if err != nil {
		return dashboardStatus{}, err
	}
	var status dashboardStatus
	if err := json.Unmarshal(raw, &status); err != nil {
		return dashboardStatus{}, err
	}
	return status, nil
}

func (d *DashboardCollector) recordSample(now time.Time, status dashboardStatus, prom dashboardPromData) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.applySampleLocked(now, status, prom)
}

func (d *DashboardCollector) seedSnapshotLocked(now time.Time) {
	var status dashboardStatus
	if s, err := d.readStatus(); err == nil {
		status = s
	}
	frame := d.buildFrame(now, status, dashboardPromData{})
	snap := dashboardSnapshot{
		Timestamp: now.UnixMilli(),
		Pools:     frame.poolStates,
		VMs:       frame.vms,
		Metrics:   frame.metrics,
		History:   d.history,
		Events:    d.events,
		Logs:      d.logs,
	}
	if raw, err := json.Marshal(snap); err == nil {
		d.snapshotJSON = raw
	}
}

func (d *DashboardCollector) applySampleLocked(now time.Time, status dashboardStatus, prom dashboardPromData) {
	frame := d.buildFrame(now, status, prom)
	d.observeTransitionsLocked(now, status, frame)
	d.finalizeEventsLocked(now, frame)

	point := dashboardHistoryPoint{
		Timestamp:          now.UnixMilli(),
		RequestsPerSec:     frame.metrics.RequestsPerSec,
		P95LatencyMs:       frame.metrics.P95LatencyMs,
		ErrorRatePercent:   frame.metrics.ErrorRatePercent,
		PeakPoolCpuPercent: frame.metrics.PeakPoolCpuPercent,
		Pools:              frame.historyPools,
		VMs:                frame.historyVMs,
		HTTPEdges:          frame.edges,
	}
	d.history = append(d.history, point)
	cutoff := now.Add(-dashboardHistoryWindow).UnixMilli()
	drop := 0
	for drop < len(d.history) && d.history[drop].Timestamp < cutoff {
		drop++
	}
	if drop > 0 {
		d.history = append([]dashboardHistoryPoint(nil), d.history[drop:]...)
	}

	snap := dashboardSnapshot{
		Timestamp: now.UnixMilli(),
		Pools:     frame.poolStates,
		VMs:       frame.vms,
		Metrics:   frame.metrics,
		History:   d.history,
		Events:    d.events,
		Logs:      d.logs,
	}
	if raw, err := json.Marshal(snap); err == nil {
		d.snapshotJSON = raw
	}
}

func (d *DashboardCollector) buildFrame(now time.Time, status dashboardStatus, prom dashboardPromData) dashboardFrame {
	ts := now.UnixMilli()
	statusPools := make(map[string]dashboardStatusPool, len(status.Pools))
	totalVMs := 0
	for _, sp := range status.Pools {
		statusPools[sp.Name] = sp
		totalVMs += len(sp.VMs)
	}
	frame := dashboardFrame{
		poolStates:   make([]dashboardPoolState, 0, len(d.cfg.Pools)),
		vms:          make([]dashboardVM, 0, totalVMs),
		historyPools: make([]dashboardPoolHistory, 0, len(d.cfg.Pools)),
		historyVMs:   make([]dashboardVMSample, 0, totalVMs),
		edges:        make([]dashboardHTTPEdge, 0, len(dashboardEdgeOrder)),
		states:       make(map[string]map[string]string, len(d.cfg.Pools)),
		desired:      make(map[string]int, len(d.cfg.Pools)),
		pending:      make(map[string][]string, len(d.cfg.Pools)),
		views:        make(map[string]dashboardPoolView, len(d.cfg.Pools)),
		cpuByPool:    make(map[string]float64, len(d.cfg.Pools)),
	}
	var cpuSum, memorySum, latencySum float64
	sampleCount := 0

	for _, poolCfg := range d.cfg.Pools {
		sp, hasStatus := statusPools[poolCfg.Name]
		desired := poolCfg.Min
		if hasStatus {
			desired = sp.Desired
		}
		poolCPU := 0.0
		if hasStatus && sp.CPUPercent != nil {
			poolCPU = percentValue(*sp.CPUPercent)
		} else if avg, ok := averageSampleValues(prom.cpuSamples[poolCfg.Name]); ok {
			poolCPU = percentValue(avg)
		}
		frame.cpuByPool[poolCfg.Name] = poolCPU

		sortedVMs := append([]dashboardStatusVM(nil), sp.VMs...)
		sort.Slice(sortedVMs, func(i, j int) bool { return sortedVMs[i].Name < sortedVMs[j].Name })
		allowSingle := len(sortedVMs) == 1

		states := make(map[string]string, len(sortedVMs))
		healthy := 0
		running := 0
		active := 0
		poolMemorySum, poolLatencySum := 0.0, 0.0
		for slot, sv := range sortedVMs {
			state := dashboardVMState(sv)
			specs := dashboardSpecsFor(poolCfg.MachineType, d.cfg.DiskSizeGB)
			vmCPU := percentValue(lookupSampleValue(prom.cpuSamples[poolCfg.Name], sv.IP, poolCfg.Port, allowSingle))
			vmMemory := 0.0
			if rss := lookupSampleValue(prom.memSamples, sv.IP, poolCfg.Port, totalVMs == 1); rss > 0 && specs.MemoryGb > 0 {
				vmMemory = percentValue(rss / (specs.MemoryGb * 1024 * 1024 * 1024) * 100)
			}
			vmLatency := nonNegative(lookupSampleValue(prom.latencySamples[poolCfg.Name], sv.IP, poolCfg.Port, allowSingle))
			startedAt := ts
			if !sv.CreatedAt.IsZero() {
				startedAt = sv.CreatedAt.UnixMilli()
			}
			vm := dashboardVM{
				ID:            sv.Name,
				Name:          sv.Name,
				Service:       poolCfg.Name,
				Slot:          slot,
				State:         state,
				CPUPercent:    vmCPU,
				MemoryPercent: vmMemory,
				NetworkMbps:   0,
				LatencyMs:     vmLatency,
				IPAddress:     sv.IP,
				Zone:          d.zone,
				Specs:         specs,
				StartedAt:     startedAt,
			}
			if state == "draining" {
				vm.Reason = "scale-down"
			}
			frame.vms = append(frame.vms, vm)
			states[sv.Name] = state
			if state != "provisioning" {
				running++
			}
			if state != "draining" {
				active++
			}
			if state == "healthy" {
				healthy++
				frame.historyVMs = append(frame.historyVMs, dashboardVMSample{
					VMID:          vm.ID,
					Name:          vm.Name,
					Service:       vm.Service,
					Slot:          vm.Slot,
					CPUPercent:    vm.CPUPercent,
					MemoryPercent: vm.MemoryPercent,
					NetworkMbps:   vm.NetworkMbps,
					LatencyMs:     vm.LatencyMs,
				})
				poolMemorySum += vm.MemoryPercent
				poolLatencySum += vm.LatencyMs
				cpuSum += vm.CPUPercent
				memorySum += vm.MemoryPercent
				latencySum += vm.LatencyMs
				sampleCount++
			}
		}

		memoryAvg, latencyAvg := 0.0, 0.0
		if healthy > 0 {
			memoryAvg = poolMemorySum / float64(healthy)
			latencyAvg = poolLatencySum / float64(healthy)
		}
		rps := nonNegative(prom.poolRPS[poolCfg.Name])
		frame.poolStates = append(frame.poolStates, dashboardPoolState{
			Service:             poolCfg.Name,
			MinVms:              poolCfg.Min,
			MaxVms:              poolCfg.Max,
			DesiredVms:          desired,
			CPUPercent:          poolCPU,
			TargetCpuPercent:    d.cfg.TargetCPUPercentFor(poolCfg),
			ScaleDownCpuPercent: d.cfg.ScaleDownThresholdFor(poolCfg),
			RequestsPerSec:      rps,
		})
		frame.historyPools = append(frame.historyPools, dashboardPoolHistory{
			Service:        poolCfg.Name,
			RunningVms:     running,
			HealthyVms:     healthy,
			DesiredVms:     desired,
			CPUPercent:     poolCPU,
			MemoryPercent:  memoryAvg,
			NetworkMbps:    0,
			LatencyMs:      latencyAvg,
			RequestsPerSec: rps,
		})
		frame.states[poolCfg.Name] = states
		frame.desired[poolCfg.Name] = desired
		pending := append([]string(nil), sp.Pending...)
		sort.Strings(pending)
		frame.pending[poolCfg.Name] = pending
		frame.views[poolCfg.Name] = dashboardPoolView{healthy: healthy, active: active, states: states}
	}

	for _, name := range dashboardEdgeOrder {
		edge, ok := prom.edges[name]
		if !ok {
			edge = dashboardHTTPEdge{Edge: name}
		}
		edge.Edge = name
		edge.RequestsPerSec = nonNegative(edge.RequestsPerSec)
		edge.P95LatencyMs = nonNegative(edge.P95LatencyMs)
		edge.ErrorRatePercent = percentValue(edge.ErrorRatePercent)
		frame.edges = append(frame.edges, edge)
	}

	gateway := frame.edges[0]
	peak := 0.0
	for _, ps := range frame.poolStates {
		if ps.CPUPercent > peak {
			peak = ps.CPUPercent
		}
	}
	avgCPU, avgMemory, avgLatency := 0.0, 0.0, 0.0
	if sampleCount > 0 {
		avgCPU = cpuSum / float64(sampleCount)
		avgMemory = memorySum / float64(sampleCount)
		avgLatency = latencySum / float64(sampleCount)
	}
	frame.metrics = dashboardMetrics{
		RequestsPerSec:     gateway.RequestsPerSec,
		P95LatencyMs:       gateway.P95LatencyMs,
		ErrorRatePercent:   gateway.ErrorRatePercent,
		PeakPoolCpuPercent: peak,
		AvgCpuPercent:      avgCPU,
		AvgMemoryPercent:   avgMemory,
		AvgLatencyMs:       avgLatency,
		AvgNetworkMbps:     0,
	}
	return frame
}

func dashboardVMState(vm dashboardStatusVM) string {
	switch {
	case vm.Draining:
		return "draining"
	case vm.Ready:
		return "healthy"
	case vm.Status == "RUNNING":
		return "booting"
	default:
		return "provisioning"
	}
}

func dashboardSpecsFor(machineType string, diskGB int) dashboardSpecs {
	vcpu, memoryGB := 2, 8.0
	switch strings.ToLower(machineType) {
	case "e2-standard-2":
		vcpu, memoryGB = 2, 8
	case "e2-standard-4":
		vcpu, memoryGB = 4, 16
	case "e2-standard-8":
		vcpu, memoryGB = 8, 32
	case "e2-medium":
		vcpu, memoryGB = 2, 4
	case "e2-small":
		vcpu, memoryGB = 2, 2
	case "e2-micro":
		vcpu, memoryGB = 2, 1
	case "n2-standard-2":
		vcpu, memoryGB = 2, 8
	case "n1-standard-2":
		vcpu, memoryGB = 2, 7.5
	}
	if diskGB <= 0 {
		diskGB = 20
	}
	return dashboardSpecs{InstanceType: machineType, VCPU: vcpu, MemoryGb: memoryGB, DiskGb: diskGB}
}

func (d *DashboardCollector) observeTransitionsLocked(now time.Time, status dashboardStatus, frame dashboardFrame) {
	if !status.Reconciled {
		// The controller's desired counts are still settling before its first
		// reconcile; re-baseline once it is reconciled so adoption is not
		// reported as scaling.
		d.prev = make(map[string]*dashboardPoolTrack, len(d.cfg.Pools))
		return
	}
	for _, poolCfg := range d.cfg.Pools {
		name := poolCfg.Name
		states := frame.states[name]
		if states == nil {
			states = map[string]string{}
		}
		desired := frame.desired[name]
		pending := frame.pending[name]
		track, known := d.prev[name]
		if !known {
			d.prev[name] = &dashboardPoolTrack{
				desired:        desired,
				states:         copyStringMap(states),
				pendingRemoved: make(map[string]time.Time),
				explained:      make(map[string]bool),
			}
			continue
		}
		removed, added, draining := diffPoolVMs(track.states, states)
		cpu := frame.cpuByPool[name]
		target := d.cfg.TargetCPUPercentFor(poolCfg)
		switch {
		case desired > track.desired:
			vmName := ""
			if len(pending) > 0 {
				vmName = pending[0]
			}
			if vmName == "" && len(added) > 0 {
				vmName = added[0]
			}
			reason := fmt.Sprintf("Average CPU %.1f%% at or above %.0f%% target", cpu, target)
			d.emitTransitionLocked(now, name, "scale-up", reason, vmName, "", track.desired, desired, desired, cpu)
			// A pending replacement queued before the scale change must not be
			// paired with the newly created worker later.
			for n := range track.pendingRemoved {
				delete(track.pendingRemoved, n)
			}
		case desired < track.desired:
			vmName := firstDraining(states, track.explained)
			if vmName == "" && len(draining) > 0 {
				vmName = draining[0]
			}
			if vmName == "" && len(removed) > 0 {
				vmName = removed[0]
			}
			reason := fmt.Sprintf("Average CPU %.1f%% below %.1f%% scale-down threshold (target %.0f%%)", cpu, target*0.5, target)
			d.emitTransitionLocked(now, name, "scale-down", reason, vmName, "", track.desired, desired, desired, cpu)
			for n, state := range states {
				if state == "draining" {
					track.explained[n] = true
				}
			}
			for _, n := range removed {
				track.explained[n] = true
			}
			for n := range track.pendingRemoved {
				delete(track.pendingRemoved, n)
			}
		default:
			usedRemoved := make(map[string]bool, len(removed))
			for _, newVM := range added {
				old := ""
				for _, r := range removed {
					if !usedRemoved[r] && !track.explained[r] {
						old = r
						usedRemoved[r] = true
						break
					}
				}
				if old == "" {
					old = takePendingRemoved(track, now)
				}
				if old == "" {
					for _, n := range draining {
						if n != newVM && !track.explained[n] {
							old = n
							break
						}
					}
				}
				if old == "" {
					continue
				}
				reason := fmt.Sprintf("Observed worker replacement: %s replaced by %s at desired %d (CPU %.1f%%, target %.0f%%)", old, newVM, desired, cpu, d.cfg.TargetCPUPercentFor(poolCfg))
				d.emitTransitionLocked(now, name, "self-heal", reason, old, newVM, desired, desired, desired, cpu)
				track.explained[old] = true
				delete(track.pendingRemoved, old)
			}
			for _, r := range removed {
				if usedRemoved[r] || track.explained[r] {
					continue
				}
				if _, pending := track.pendingRemoved[r]; !pending {
					track.pendingRemoved[r] = now
				}
			}
		}
		for n := range track.explained {
			if _, ok := states[n]; !ok {
				delete(track.explained, n)
			}
		}
		for n := range track.pendingRemoved {
			if _, ok := states[n]; ok {
				delete(track.pendingRemoved, n)
			}
		}
		track.desired = desired
		track.states = copyStringMap(states)
	}
}

func (d *DashboardCollector) emitTransitionLocked(now time.Time, service, action, reason, vmName, replacement string, fromVms, toVms, desired int, cpu float64) {
	evt := dashboardEvent{
		ID:          fmt.Sprintf("evt-%d", d.eventSeq+1),
		Timestamp:   now.UnixMilli(),
		Service:     service,
		Action:      action,
		Reason:      reason,
		DurationSec: 0,
		VMName:      vmName,
		Replacement: replacement,
	}
	d.eventSeq++
	if action != "self-heal" {
		evt.FromVms = fromVms
		evt.ToVms = toVms
	}
	d.events = append(d.events, evt)
	if len(d.events) > dashboardMaxEvents {
		d.events = append([]dashboardEvent(nil), d.events[len(d.events)-dashboardMaxEvents:]...)
	}
	d.pending[evt.ID] = &dashboardPendingEvent{
		id:          evt.ID,
		service:     service,
		action:      action,
		vmName:      vmName,
		replacement: replacement,
		toVms:       desired,
		started:     now,
	}

	message := ""
	target := d.targetCPU(service)
	switch action {
	case "scale-up":
		message = fmt.Sprintf("Derived controller scale-up: %s desired %d -> %d (CPU %.1f%%, target %.0f%%)", service, fromVms, toVms, cpu, target)
	case "scale-down":
		message = fmt.Sprintf("Derived controller scale-down: %s desired %d -> %d (CPU %.1f%%, scale-down threshold %.1f%%)", service, fromVms, toVms, cpu, target*0.5)
	case "self-heal":
		message = fmt.Sprintf("Derived controller self-heal: %s replacement %s -> %s (desired %d, CPU %.1f%%)", service, vmName, replacement, desired, cpu)
	default:
		message = fmt.Sprintf("Derived controller transition: %s %s", service, action)
	}
	d.logs = append(d.logs, dashboardLogEntry{
		ID:        d.nextLogID(),
		Timestamp: now.UnixMilli(),
		VMName:    "controller",
		Level:     "info",
		Message:   message,
		Fields: map[string]any{
			"source":     "controller",
			"derived":    true,
			"service":    service,
			"cpuPercent": cpu,
			"fromVms":    fromVms,
			"toVms":      toVms,
		},
	})
	if len(d.logs) > dashboardMaxLogs {
		d.logs = append([]dashboardLogEntry(nil), d.logs[len(d.logs)-dashboardMaxLogs:]...)
	}
}

func (d *DashboardCollector) targetCPU(service string) float64 {
	for _, pool := range d.cfg.Pools {
		if pool.Name == service {
			return d.cfg.TargetCPUPercentFor(pool)
		}
	}
	return d.cfg.TargetCPUPercent
}

func (d *DashboardCollector) finalizeEventsLocked(now time.Time, frame dashboardFrame) {
	for id, p := range d.pending {
		view, ok := frame.views[p.service]
		if !ok {
			delete(d.pending, id)
			continue
		}
		done := false
		switch p.action {
		case "scale-up":
			done = (p.vmName != "" && view.states[p.vmName] == "healthy") || view.healthy >= p.toVms
		case "scale-down":
			if p.vmName != "" {
				_, present := view.states[p.vmName]
				done = !present
			} else {
				done = view.active <= p.toVms
			}
		case "self-heal":
			done = (p.replacement != "" && view.states[p.replacement] == "healthy") || view.healthy >= p.toVms
		}
		if !done {
			if now.Sub(p.started) > dashboardPendingTTL {
				delete(d.pending, id)
			}
			continue
		}
		secs := int(now.Sub(p.started).Seconds())
		if secs < 0 {
			secs = 0
		}
		for i := range d.events {
			if d.events[i].ID == id {
				d.events[i].DurationSec = secs
				break
			}
		}
		delete(d.pending, id)
	}
}

func (d *DashboardCollector) queryMetrics(ctx context.Context) dashboardPromData {
	data := dashboardPromData{
		edges:          make(map[string]dashboardHTTPEdge, len(dashboardEdgeOrder)),
		poolRPS:        make(map[string]float64, len(d.cfg.Pools)),
		cpuSamples:     make(map[string][]promSample, len(d.cfg.Pools)),
		latencySamples: make(map[string][]promSample, len(d.cfg.Pools)),
	}
	if d.promURL == "" {
		return data
	}
	type queryJob struct {
		kind   string
		name   string
		metric string
		expr   string
	}
	jobs := []queryJob{
		{kind: "edge", name: dashboardEdgeIngressGateway, metric: "rps", expr: httpRPSQuery("gateway")},
		{kind: "edge", name: dashboardEdgeIngressGateway, metric: "p95", expr: httpP95Query("gateway")},
		{kind: "edge", name: dashboardEdgeIngressGateway, metric: "err", expr: httpErrorQuery("gateway")},
	}
	for _, upstream := range []string{"auth", "links"} {
		name := "gateway-" + upstream
		jobs = append(jobs,
			queryJob{kind: "edge", name: name, metric: "rps", expr: upstreamRPSQuery(upstream)},
			queryJob{kind: "edge", name: name, metric: "p95", expr: upstreamP95Query(upstream)},
			queryJob{kind: "edge", name: name, metric: "err", expr: upstreamErrorQuery(upstream)},
		)
	}
	for _, pool := range d.cfg.Pools {
		jobs = append(jobs,
			queryJob{kind: "poolrps", name: pool.Name, expr: httpRPSQuery(pool.Name)},
			queryJob{kind: "cpu", name: pool.Name, expr: fmt.Sprintf(`shortener_host_cpu_utilization_percent{service=%q}`, pool.Name)},
			queryJob{kind: "latency", name: pool.Name, expr: latencyByInstanceQuery(pool.Name)},
		)
	}
	jobs = append(jobs, queryJob{kind: "memory", expr: "process_resident_memory_bytes"})

	results := make([][]promSample, len(jobs))
	var wg sync.WaitGroup
	for i := range jobs {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			samples, err := d.queryVector(ctx, jobs[i].expr)
			if err == nil {
				results[i] = samples
			}
		}(i)
	}
	wg.Wait()

	edgeVals := make(map[string]map[string]float64, len(dashboardEdgeOrder))
	for i, job := range jobs {
		switch job.kind {
		case "edge":
			if edgeVals[job.name] == nil {
				edgeVals[job.name] = make(map[string]float64)
			}
			edgeVals[job.name][job.metric] = firstSampleValue(results[i])
		case "poolrps":
			data.poolRPS[job.name] = nonNegative(firstSampleValue(results[i]))
		case "cpu":
			data.cpuSamples[job.name] = results[i]
		case "latency":
			data.latencySamples[job.name] = results[i]
		case "memory":
			data.memSamples = results[i]
		}
	}
	for _, name := range dashboardEdgeOrder {
		vals := edgeVals[name]
		data.edges[name] = dashboardHTTPEdge{
			Edge:             name,
			RequestsPerSec:   nonNegative(vals["rps"]),
			P95LatencyMs:     nonNegative(vals["p95"]),
			ErrorRatePercent: percentValue(vals["err"]),
		}
	}
	return data
}

func (d *DashboardCollector) queryVector(ctx context.Context, expr string) ([]promSample, error) {
	target := d.promURL + "/api/v1/query?" + url.Values{"query": []string{expr}}.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	resp, err := d.promClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("prometheus returned %d", resp.StatusCode)
	}
	var payload struct {
		Status string `json:"status"`
		Error  string `json:"error"`
		Data   struct {
			Result []struct {
				Metric map[string]string `json:"metric"`
				Value  []json.RawMessage `json:"value"`
			} `json:"result"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, fmt.Errorf("decode prometheus response: %w", err)
	}
	if payload.Status != "success" {
		return nil, fmt.Errorf("prometheus query failed: %s", payload.Error)
	}
	samples := make([]promSample, 0, len(payload.Data.Result))
	for _, result := range payload.Data.Result {
		if len(result.Value) < 2 {
			continue
		}
		var raw string
		if err := json.Unmarshal(result.Value[1], &raw); err != nil {
			var number float64
			if err := json.Unmarshal(result.Value[1], &number); err != nil {
				continue
			}
			raw = strconv.FormatFloat(number, 'g', -1, 64)
		}
		value, err := strconv.ParseFloat(raw, 64)
		if err != nil {
			continue
		}
		samples = append(samples, promSample{Metric: result.Metric, Value: finiteValue(value)})
	}
	return samples, nil
}

func httpRPSQuery(service string) string {
	return fmt.Sprintf(`sum(rate(shortener_http_requests_total{service=%q}[1m]))`, service)
}

func httpP95Query(service string) string {
	return fmt.Sprintf(`histogram_quantile(0.95, sum by (le) (rate(shortener_http_request_duration_seconds_bucket{service=%q}[1m]))) * 1000`, service)
}

func httpErrorQuery(service string) string {
	return fmt.Sprintf(`100 * sum(rate(shortener_http_requests_total{service=%q,status=~"5.."}[1m])) / clamp_min(sum(rate(shortener_http_requests_total{service=%q}[1m])), 1)`, service, service)
}

func upstreamRPSQuery(upstream string) string {
	return fmt.Sprintf(`sum(rate(shortener_upstream_http_requests_total{service="gateway",upstream=%q}[1m]))`, upstream)
}

func upstreamP95Query(upstream string) string {
	return fmt.Sprintf(`histogram_quantile(0.95, sum by (le) (rate(shortener_upstream_http_request_duration_seconds_bucket{service="gateway",upstream=%q}[1m]))) * 1000`, upstream)
}

func upstreamErrorQuery(upstream string) string {
	return fmt.Sprintf(`100 * sum(rate(shortener_upstream_http_requests_total{service="gateway",upstream=%q,status=~"5..|error"}[1m])) / clamp_min(sum(rate(shortener_upstream_http_requests_total{service="gateway",upstream=%q}[1m])), 1)`, upstream, upstream)
}

func latencyByInstanceQuery(service string) string {
	return fmt.Sprintf(`histogram_quantile(0.95, sum by (le, instance) (rate(shortener_http_request_duration_seconds_bucket{service=%q}[1m]))) * 1000`, service)
}

func lookupSampleValue(samples []promSample, ip string, port int, allowSingle bool) float64 {
	if len(samples) == 0 {
		return 0
	}
	if ip != "" {
		want := net.JoinHostPort(ip, strconv.Itoa(port))
		for _, sample := range samples {
			instance := sample.Metric["instance"]
			if instance != "" && instance == want {
				return finiteValue(sample.Value)
			}
		}
		for _, sample := range samples {
			instance := sample.Metric["instance"]
			if instance == "" {
				continue
			}
			if host, _, err := net.SplitHostPort(instance); err == nil && host == ip {
				return finiteValue(sample.Value)
			}
			if instance == ip {
				return finiteValue(sample.Value)
			}
		}
	}
	if allowSingle && len(samples) == 1 && samples[0].Metric["instance"] == "" {
		return finiteValue(samples[0].Value)
	}
	return 0
}

func averageSampleValues(samples []promSample) (float64, bool) {
	if len(samples) == 0 {
		return 0, false
	}
	var sum float64
	for _, sample := range samples {
		sum += finiteValue(sample.Value)
	}
	return sum / float64(len(samples)), true
}

func firstSampleValue(samples []promSample) float64 {
	if len(samples) == 0 {
		return 0
	}
	return finiteValue(samples[0].Value)
}

func diffPoolVMs(prev, cur map[string]string) (removed, added, draining []string) {
	for name := range prev {
		if _, ok := cur[name]; !ok {
			removed = append(removed, name)
		}
	}
	for name, state := range cur {
		if _, ok := prev[name]; !ok {
			added = append(added, name)
		}
		if state == "draining" {
			draining = append(draining, name)
		}
	}
	sort.Strings(removed)
	sort.Strings(added)
	sort.Strings(draining)
	return removed, added, draining
}

func firstDraining(states map[string]string, explained map[string]bool) string {
	var names []string
	for name, state := range states {
		if state == "draining" && !explained[name] {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	if len(names) == 0 {
		return ""
	}
	return names[0]
}

func takePendingRemoved(track *dashboardPoolTrack, now time.Time) string {
	best := ""
	var bestAt time.Time
	for name, at := range track.pendingRemoved {
		if now.Sub(at) > dashboardPendingRemovedTTL {
			delete(track.pendingRemoved, name)
			continue
		}
		if best == "" || at.Before(bestAt) || (at.Equal(bestAt) && name < best) {
			best = name
			bestAt = at
		}
	}
	if best != "" {
		delete(track.pendingRemoved, best)
	}
	return best
}

func copyStringMap(in map[string]string) map[string]string {
	out := make(map[string]string, len(in))
	for key, value := range in {
		out[key] = value
	}
	return out
}

func finiteValue(value float64) float64 {
	if math.IsNaN(value) || math.IsInf(value, 0) {
		return 0
	}
	return value
}

func nonNegative(value float64) float64 {
	value = finiteValue(value)
	if value < 0 {
		return 0
	}
	return value
}

func percentValue(value float64) float64 {
	value = nonNegative(value)
	if value > 100 {
		return 100
	}
	return value
}
