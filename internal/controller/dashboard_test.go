package controller

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func dashboardTestConfig() Config {
	cfg := defaultConfig()
	cfg.DiskSizeGB = 20
	cfg.Pools = []PoolConfig{
		{Name: "gateway", Port: 8080, Min: 1, Max: 4, MachineType: "e2-standard-2"},
		{Name: "auth", Port: 8081, Min: 1, Max: 3, MachineType: "e2-standard-2"},
		{Name: "links", Port: 8082, Min: 1, Max: 4, MachineType: "e2-standard-2"},
	}
	return cfg
}

func dashboardSinglePoolConfig(pool string, port int) Config {
	cfg := defaultConfig()
	cfg.DiskSizeGB = 20
	cfg.Pools = []PoolConfig{{Name: pool, Port: port, Min: 1, Max: 4, MachineType: "e2-standard-2"}}
	return cfg
}

func newDashboardTestCollector(t *testing.T, cfg Config, zone string) *DashboardCollector {
	t.Helper()
	ctrl := New(cfg, testBootstrap(), &fakeProvider{instances: map[string]Instance{}}, &fakePublisher{}, "")
	d := NewDashboardCollector(ctrl, cfg, zone)
	d.now = func() time.Time { return time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC) }
	return d
}

func statusHealthyVM(name, ip string, created time.Time) dashboardStatusVM {
	return dashboardStatusVM{Name: name, IP: ip, Status: "RUNNING", Ready: true, CreatedAt: created}
}

func statusDrainingVM(name, ip string, created time.Time) dashboardStatusVM {
	return dashboardStatusVM{Name: name, IP: ip, Status: "RUNNING", Draining: true, CreatedAt: created}
}

func statusBootingVM(name, ip string, created time.Time) dashboardStatusVM {
	return dashboardStatusVM{Name: name, IP: ip, Status: "RUNNING", CreatedAt: created}
}

func statusProvisioningVM(name string, created time.Time) dashboardStatusVM {
	return dashboardStatusVM{Name: name, Status: "PROVISIONING", CreatedAt: created}
}

func singlePoolStatus(pool string, port, desired int, cpu float64, pending []string, vms ...dashboardStatusVM) dashboardStatus {
	return dashboardStatus{Reconciled: true, Pools: []dashboardStatusPool{{
		Name:       pool,
		Desired:    desired,
		Min:        1,
		Max:        4,
		Port:       port,
		Pending:    pending,
		CPUPercent: &cpu,
		VMs:        vms,
	}}}
}

func decodeDashboardSnapshot(t *testing.T, body []byte) dashboardSnapshot {
	t.Helper()
	var snap dashboardSnapshot
	if err := json.Unmarshal(body, &snap); err != nil {
		t.Fatalf("decode dashboard snapshot: %v body: %s", err, body)
	}
	return snap
}

func almostEqual(t *testing.T, name string, got, want float64) {
	t.Helper()
	if math.Abs(got-want) > 1e-6 {
		t.Errorf("%s = %v, want %v", name, got, want)
	}
}

type promTestSample struct {
	Metric map[string]string
	Value  float64
}

func writePromVector(w http.ResponseWriter, samples []promTestSample) {
	type result struct {
		Metric map[string]string `json:"metric"`
		Value  []any             `json:"value"`
	}
	payload := struct {
		Status string `json:"status"`
		Data   struct {
			ResultType string   `json:"resultType"`
			Result     []result `json:"result"`
		} `json:"data"`
	}{Status: "success"}
	payload.Data.ResultType = "vector"
	payload.Data.Result = make([]result, 0, len(samples))
	for _, sample := range samples {
		metric := sample.Metric
		if metric == nil {
			metric = map[string]string{}
		}
		payload.Data.Result = append(payload.Data.Result, result{
			Metric: metric,
			Value:  []any{1700000000, strconv.FormatFloat(sample.Value, 'f', -1, 64)},
		})
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(payload)
}

func newDashboardFakeProm(t *testing.T) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/query" {
			t.Errorf("unexpected prometheus path %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		query := r.URL.Query().Get("query")
		service := ""
		for _, candidate := range []string{"gateway", "auth", "links"} {
			if strings.Contains(query, `service="`+candidate+`"`) {
				service = candidate
				break
			}
		}
		upstream := "auth"
		if strings.Contains(query, `upstream="links"`) {
			upstream = "links"
		}
		switch {
		case strings.Contains(query, "shortener_upstream_http_request_duration_seconds_bucket"):
			values := map[string]float64{"auth": 55, "links": 150}
			writePromVector(w, []promTestSample{{Metric: map[string]string{"upstream": upstream}, Value: values[upstream]}})
		case strings.Contains(query, "shortener_upstream_http_requests_total"):
			if strings.Contains(query, "status=~") {
				values := map[string]float64{"auth": 0.5, "links": 2}
				writePromVector(w, []promTestSample{{Metric: map[string]string{"upstream": upstream}, Value: values[upstream]}})
				return
			}
			values := map[string]float64{"auth": 30, "links": 60}
			writePromVector(w, []promTestSample{{Metric: map[string]string{"upstream": upstream}, Value: values[upstream]}})
		case strings.Contains(query, "shortener_http_request_duration_seconds_bucket"):
			if strings.Contains(query, "sum by (le, instance)") {
				var samples []promTestSample
				switch service {
				case "gateway":
					samples = []promTestSample{
						{Metric: map[string]string{"instance": "10.0.0.1:8080"}, Value: 120},
						{Metric: map[string]string{"instance": "10.0.0.2:8080"}, Value: 200},
					}
				case "auth":
					samples = []promTestSample{{Metric: map[string]string{"instance": "10.0.0.3:8081"}, Value: 40}}
				case "links":
					samples = []promTestSample{{Metric: map[string]string{"instance": "10.0.0.4:8082"}, Value: 90}}
				}
				writePromVector(w, samples)
				return
			}
			writePromVector(w, []promTestSample{{Value: 250}})
		case strings.Contains(query, "shortener_http_requests_total"):
			if strings.Contains(query, "status=~") {
				writePromVector(w, []promTestSample{{Value: 1.5}})
				return
			}
			values := map[string]float64{"gateway": 100, "auth": 40, "links": 60}
			writePromVector(w, []promTestSample{{Value: values[service]}})
		case strings.Contains(query, "shortener_host_cpu_utilization_percent"):
			var samples []promTestSample
			switch service {
			case "gateway":
				samples = []promTestSample{
					{Metric: map[string]string{"instance": "10.0.0.1:8080", "service": "gateway"}, Value: 55},
					{Metric: map[string]string{"instance": "10.0.0.2:8080", "service": "gateway"}, Value: 65},
				}
			case "auth":
				samples = []promTestSample{{Metric: map[string]string{"instance": "10.0.0.3:8081", "service": "auth"}, Value: 35}}
			case "links":
				samples = []promTestSample{{Metric: map[string]string{"instance": "10.0.0.4:8082", "service": "links"}, Value: 45}}
			}
			writePromVector(w, samples)
		case strings.Contains(query, "process_resident_memory_bytes"):
			const gib = 1024 * 1024 * 1024
			writePromVector(w, []promTestSample{
				{Metric: map[string]string{"instance": "10.0.0.1:8080"}, Value: 4 * gib},
				{Metric: map[string]string{"instance": "10.0.0.2:8080"}, Value: 2 * gib},
				{Metric: map[string]string{"instance": "10.0.0.3:8081"}, Value: 1 * gib},
				{Metric: map[string]string{"instance": "10.0.0.4:8082"}, Value: 2 * gib},
			})
		default:
			t.Errorf("unexpected prometheus query: %s", query)
			writePromVector(w, nil)
		}
	}))
}

func TestDashboardSnapshotCollectorAndHTTP(t *testing.T) {
	prom := newDashboardFakeProm(t)
	defer prom.Close()

	cfg := dashboardTestConfig()
	ctrl := New(cfg, testBootstrap(), &fakeProvider{instances: map[string]Instance{}}, &fakePublisher{}, prom.URL)
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	created := now.Add(-10 * time.Minute)
	gatewayCPU, authCPU, linksCPU := 60.0, 20.0, 30.0

	ctrl.mu.Lock()
	ctrl.reconciled = true
	gateway := ctrl.pools["gateway"]
	gateway.Desired = 2
	gateway.CPU = &gatewayCPU
	gateway.VMStates["shortener-gateway-aaa"] = &vmState{
		Instance: Instance{Name: "shortener-gateway-aaa", IP: "10.0.0.1", Pool: "gateway", Status: "RUNNING", CreatedAt: created},
		Ready:    true,
	}
	gateway.VMStates["shortener-gateway-bbb"] = &vmState{
		Instance: Instance{Name: "shortener-gateway-bbb", IP: "10.0.0.2", Pool: "gateway", Status: "RUNNING", CreatedAt: created},
		Draining: true,
	}
	auth := ctrl.pools["auth"]
	auth.Desired = 1
	auth.CPU = &authCPU
	auth.VMStates["shortener-auth-aaa"] = &vmState{
		Instance: Instance{Name: "shortener-auth-aaa", IP: "10.0.0.3", Pool: "auth", Status: "RUNNING", CreatedAt: created},
		Ready:    true,
	}
	links := ctrl.pools["links"]
	links.Desired = 1
	links.CPU = &linksCPU
	links.VMStates["shortener-links-aaa"] = &vmState{
		Instance: Instance{Name: "shortener-links-aaa", IP: "10.0.0.4", Pool: "links", Status: "RUNNING", CreatedAt: created},
		Ready:    true,
	}
	ctrl.mu.Unlock()

	collector := NewDashboardCollector(ctrl, cfg, "asia-southeast1-b")
	collector.now = func() time.Time { return now }
	collector.collect(context.Background())

	handler := Handler(ctrl, t.TempDir(), collector)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/dashboard/snapshot", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("snapshot status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Errorf("Content-Type = %q", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q", got)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "*" {
		t.Errorf("Access-Control-Allow-Origin = %q", got)
	}

	body := rec.Body.Bytes()
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(body, &raw); err != nil {
		t.Fatalf("snapshot is not valid JSON: %v", err)
	}
	for _, key := range []string{"timestamp", "pools", "vms", "metrics", "history", "events", "logs"} {
		if _, ok := raw[key]; !ok {
			t.Errorf("snapshot missing top-level key %q", key)
		}
	}
	var rawMetrics map[string]json.RawMessage
	if err := json.Unmarshal(raw["metrics"], &rawMetrics); err != nil {
		t.Fatalf("decode metrics: %v", err)
	}
	for _, key := range []string{"requestsPerSec", "p95LatencyMs", "errorRatePercent", "peakPoolCpuPercent", "avgCpuPercent", "avgMemoryPercent", "avgLatencyMs", "avgNetworkMbps"} {
		if _, ok := rawMetrics[key]; !ok {
			t.Errorf("metrics missing key %q", key)
		}
	}
	var rawHistory []map[string]json.RawMessage
	if err := json.Unmarshal(raw["history"], &rawHistory); err != nil || len(rawHistory) != 1 {
		t.Fatalf("decode history: err=%v len=%d", err, len(rawHistory))
	}
	if _, ok := rawHistory[0]["httpEdges"]; !ok {
		t.Error("history point missing httpEdges")
	}

	snap := decodeDashboardSnapshot(t, body)
	if snap.Timestamp != now.UnixMilli() {
		t.Errorf("timestamp = %d, want %d", snap.Timestamp, now.UnixMilli())
	}
	if len(snap.Pools) != 3 {
		t.Fatalf("pools = %d, want 3", len(snap.Pools))
	}
	poolByService := map[string]dashboardPoolState{}
	for _, pool := range snap.Pools {
		poolByService[pool.Service] = pool
	}
	gatewayPool := poolByService["gateway"]
	if gatewayPool.MinVms != 1 || gatewayPool.MaxVms != 4 || gatewayPool.DesiredVms != 2 {
		t.Errorf("gateway pool bounds = %+v", gatewayPool)
	}
	almostEqual(t, "gateway pool cpu", gatewayPool.CPUPercent, 60)
	almostEqual(t, "gateway pool target", gatewayPool.TargetCpuPercent, 60)
	almostEqual(t, "gateway pool scaleDown", gatewayPool.ScaleDownCpuPercent, 30)
	almostEqual(t, "gateway pool rps", gatewayPool.RequestsPerSec, 100)
	almostEqual(t, "auth pool cpu", poolByService["auth"].CPUPercent, 20)
	almostEqual(t, "links pool cpu", poolByService["links"].CPUPercent, 30)
	almostEqual(t, "auth pool rps", poolByService["auth"].RequestsPerSec, 40)
	almostEqual(t, "links pool rps", poolByService["links"].RequestsPerSec, 60)

	if len(snap.VMs) != 4 {
		t.Fatalf("vms = %d, want 4", len(snap.VMs))
	}
	vmByName := map[string]dashboardVM{}
	for _, vm := range snap.VMs {
		vmByName[vm.Name] = vm
	}
	gwA := vmByName["shortener-gateway-aaa"]
	if gwA.ID != gwA.Name || gwA.Service != "gateway" || gwA.Slot != 0 || gwA.State != "healthy" {
		t.Errorf("gateway-aaa identity = %+v", gwA)
	}
	if gwA.IPAddress != "10.0.0.1" || gwA.Zone != "asia-southeast1-b" || gwA.StartedAt != created.UnixMilli() {
		t.Errorf("gateway-aaa placement = %+v", gwA)
	}
	if gwA.Specs.InstanceType != "e2-standard-2" || gwA.Specs.VCPU != 2 || gwA.Specs.MemoryGb != 8 || gwA.Specs.DiskGb != 20 {
		t.Errorf("gateway-aaa specs = %+v", gwA.Specs)
	}
	almostEqual(t, "gateway-aaa cpu", gwA.CPUPercent, 55)
	almostEqual(t, "gateway-aaa memory", gwA.MemoryPercent, 50)
	almostEqual(t, "gateway-aaa latency", gwA.LatencyMs, 120)
	almostEqual(t, "gateway-aaa network", gwA.NetworkMbps, 0)

	gwB := vmByName["shortener-gateway-bbb"]
	if gwB.State != "draining" || gwB.Reason != "scale-down" || gwB.Slot != 1 {
		t.Errorf("gateway-bbb state = %+v", gwB)
	}
	almostEqual(t, "gateway-bbb cpu", gwB.CPUPercent, 65)
	almostEqual(t, "gateway-bbb memory", gwB.MemoryPercent, 25)
	almostEqual(t, "gateway-bbb latency", gwB.LatencyMs, 200)

	authVM := vmByName["shortener-auth-aaa"]
	almostEqual(t, "auth cpu", authVM.CPUPercent, 35)
	almostEqual(t, "auth memory", authVM.MemoryPercent, 12.5)
	almostEqual(t, "auth latency", authVM.LatencyMs, 40)
	linksVM := vmByName["shortener-links-aaa"]
	almostEqual(t, "links cpu", linksVM.CPUPercent, 45)
	almostEqual(t, "links memory", linksVM.MemoryPercent, 25)
	almostEqual(t, "links latency", linksVM.LatencyMs, 90)

	almostEqual(t, "metrics rps", snap.Metrics.RequestsPerSec, 100)
	almostEqual(t, "metrics p95", snap.Metrics.P95LatencyMs, 250)
	almostEqual(t, "metrics error", snap.Metrics.ErrorRatePercent, 1.5)
	almostEqual(t, "metrics peak cpu", snap.Metrics.PeakPoolCpuPercent, 60)
	almostEqual(t, "metrics avg cpu", snap.Metrics.AvgCpuPercent, 45)
	almostEqual(t, "metrics avg memory", snap.Metrics.AvgMemoryPercent, (50+12.5+25)/3)
	almostEqual(t, "metrics avg latency", snap.Metrics.AvgLatencyMs, 250.0/3)
	almostEqual(t, "metrics avg network", snap.Metrics.AvgNetworkMbps, 0)

	if len(snap.Events) != 0 {
		t.Fatalf("first sample events = %+v, want none", snap.Events)
	}
	if len(snap.Logs) != 1 {
		t.Fatalf("logs = %d, want startup line only", len(snap.Logs))
	}
	if snap.Logs[0].VMName != "controller" || snap.Logs[0].Level != "info" || snap.Logs[0].VMID != nil {
		t.Errorf("startup log = %+v", snap.Logs[0])
	}
	if snap.Logs[0].Fields["source"] != "controller" || snap.Logs[0].Fields["derived"] != true {
		t.Errorf("startup log fields = %+v", snap.Logs[0].Fields)
	}

	if len(snap.History) != 1 {
		t.Fatalf("history = %d, want 1", len(snap.History))
	}
	point := snap.History[0]
	if point.Timestamp != now.UnixMilli() {
		t.Errorf("history timestamp = %d, want %d", point.Timestamp, now.UnixMilli())
	}
	wantEdges := []dashboardHTTPEdge{
		{Edge: "ingress-gateway", RequestsPerSec: 100, P95LatencyMs: 250, ErrorRatePercent: 1.5},
		{Edge: "gateway-auth", RequestsPerSec: 30, P95LatencyMs: 55, ErrorRatePercent: 0.5},
		{Edge: "gateway-links", RequestsPerSec: 60, P95LatencyMs: 150, ErrorRatePercent: 2},
	}
	if len(point.HTTPEdges) != len(wantEdges) {
		t.Fatalf("history httpEdges = %d, want %d", len(point.HTTPEdges), len(wantEdges))
	}
	for i, want := range wantEdges {
		got := point.HTTPEdges[i]
		if got.Edge != want.Edge {
			t.Errorf("httpEdges[%d].edge = %q, want %q", i, got.Edge, want.Edge)
		}
		almostEqual(t, "httpEdges["+want.Edge+"].rps", got.RequestsPerSec, want.RequestsPerSec)
		almostEqual(t, "httpEdges["+want.Edge+"].p95", got.P95LatencyMs, want.P95LatencyMs)
		almostEqual(t, "httpEdges["+want.Edge+"].error", got.ErrorRatePercent, want.ErrorRatePercent)
	}
	if len(point.Pools) != 3 {
		t.Fatalf("history pools = %d, want 3", len(point.Pools))
	}
	historyPoolByService := map[string]dashboardPoolHistory{}
	for _, pool := range point.Pools {
		historyPoolByService[pool.Service] = pool
	}
	gwHistory := historyPoolByService["gateway"]
	if gwHistory.RunningVms != 2 || gwHistory.HealthyVms != 1 || gwHistory.DesiredVms != 2 {
		t.Errorf("gateway history counts = %+v", gwHistory)
	}
	almostEqual(t, "gateway history cpu", gwHistory.CPUPercent, 60)
	almostEqual(t, "gateway history memory", gwHistory.MemoryPercent, 50)
	almostEqual(t, "gateway history latency", gwHistory.LatencyMs, 120)
	almostEqual(t, "gateway history rps", gwHistory.RequestsPerSec, 100)
	if len(point.VMs) != 3 {
		t.Errorf("history vms = %d, want 3 healthy samples", len(point.VMs))
	}
	for _, sample := range point.VMs {
		if sample.VMID != sample.Name {
			t.Errorf("history sample vmId/name mismatch: %+v", sample)
		}
	}
}

func TestDashboardCollectorHistoryTrimOrderAndEdges(t *testing.T) {
	cfg := dashboardSinglePoolConfig("gateway", 8080)
	base := time.Date(2026, 1, 2, 3, 0, 0, 0, time.UTC)
	collector := newDashboardTestCollector(t, cfg, "asia-southeast1-b")
	status := singlePoolStatus("gateway", 8080, 1, 50, nil, statusHealthyVM("shortener-gateway-aaa", "10.0.0.1", base))

	for i := 0; i <= 250; i++ {
		collector.recordSample(base.Add(time.Duration(i)*2*time.Second), status, dashboardPromData{})
	}

	collector.mu.RLock()
	history := append([]dashboardHistoryPoint(nil), collector.history...)
	events := append([]dashboardEvent(nil), collector.events...)
	collector.mu.RUnlock()

	if len(history) != 151 {
		t.Fatalf("history = %d points, want 151 (300s window at 2s)", len(history))
	}
	if got, want := history[0].Timestamp, base.Add(200*time.Second).UnixMilli(); got != want {
		t.Errorf("oldest history timestamp = %d, want %d", got, want)
	}
	if got, want := history[len(history)-1].Timestamp, base.Add(500*time.Second).UnixMilli(); got != want {
		t.Errorf("newest history timestamp = %d, want %d", got, want)
	}
	for i := 1; i < len(history); i++ {
		if history[i].Timestamp <= history[i-1].Timestamp {
			t.Fatalf("history not ordered oldest to newest at %d: %d then %d", i, history[i-1].Timestamp, history[i].Timestamp)
		}
	}
	for i, point := range history {
		if len(point.HTTPEdges) != 3 {
			t.Fatalf("history[%d] httpEdges = %d, want 3", i, len(point.HTTPEdges))
		}
		wantOrder := []string{"ingress-gateway", "gateway-auth", "gateway-links"}
		for j, edge := range point.HTTPEdges {
			if edge.Edge != wantOrder[j] {
				t.Fatalf("history[%d].httpEdges[%d] = %q, want %q", i, j, edge.Edge, wantOrder[j])
			}
		}
	}
	if len(events) != 0 {
		t.Errorf("stable pool produced events: %+v", events)
	}

	snap := decodeDashboardSnapshot(t, collector.snapshotJSONBytes())
	if len(snap.History) != 151 || len(snap.History[0].HTTPEdges) != 3 {
		t.Errorf("cached snapshot history mismatch: len=%d edges=%d", len(snap.History), len(snap.History[0].HTTPEdges))
	}
}

func TestDashboardCollectorScaleEvents(t *testing.T) {
	cfg := dashboardSinglePoolConfig("gateway", 8080)
	base := time.Date(2026, 1, 2, 3, 0, 0, 0, time.UTC)
	collector := newDashboardTestCollector(t, cfg, "asia-southeast1-b")
	collector.logs[0].Timestamp = base.Add(-time.Second).UnixMilli()
	created := base

	collector.recordSample(base, singlePoolStatus("gateway", 8080, 1, 50, nil,
		statusHealthyVM("shortener-gateway-aaa", "10.0.0.1", created)), dashboardPromData{})
	if len(collector.events) != 0 {
		t.Fatalf("baseline sample emitted events: %+v", collector.events)
	}

	// Desired count rises: expect a scale-up event naming the pending VM.
	scaleUpAt := base.Add(2 * time.Second)
	collector.recordSample(scaleUpAt, singlePoolStatus("gateway", 8080, 2, 70,
		[]string{"shortener-gateway-bbb"},
		statusHealthyVM("shortener-gateway-aaa", "10.0.0.1", created),
		statusProvisioningVM("shortener-gateway-bbb", created)), dashboardPromData{})
	if len(collector.events) != 1 {
		t.Fatalf("events after scale-up = %+v", collector.events)
	}
	up := collector.events[0]
	if up.Action != "scale-up" || up.Service != "gateway" || up.VMName != "shortener-gateway-bbb" {
		t.Errorf("scale-up event = %+v", up)
	}
	if up.FromVms != 1 || up.ToVms != 2 || up.DurationSec != 0 || up.Timestamp != scaleUpAt.UnixMilli() {
		t.Errorf("scale-up counts/timestamp = %+v", up)
	}
	if !strings.Contains(up.Reason, "70") || !strings.Contains(up.Reason, "60") {
		t.Errorf("scale-up reason should carry CPU and target: %q", up.Reason)
	}

	// New worker becomes healthy: duration is filled in while the event stays.
	collector.recordSample(base.Add(4*time.Second), singlePoolStatus("gateway", 8080, 2, 72, nil,
		statusHealthyVM("shortener-gateway-aaa", "10.0.0.1", created),
		statusHealthyVM("shortener-gateway-bbb", "10.0.0.2", created)), dashboardPromData{})
	if len(collector.events) != 1 {
		t.Fatalf("events after worker healthy = %+v", collector.events)
	}
	if collector.events[0].DurationSec != 2 {
		t.Errorf("scale-up durationSec = %d, want 2", collector.events[0].DurationSec)
	}

	// Desired count drops: expect a scale-down event naming the draining VM.
	scaleDownAt := base.Add(6 * time.Second)
	collector.recordSample(scaleDownAt, singlePoolStatus("gateway", 8080, 1, 10, nil,
		statusHealthyVM("shortener-gateway-aaa", "10.0.0.1", created),
		statusDrainingVM("shortener-gateway-bbb", "10.0.0.2", created)), dashboardPromData{})
	if len(collector.events) != 2 {
		t.Fatalf("events after scale-down = %+v", collector.events)
	}
	down := collector.events[1]
	if down.Action != "scale-down" || down.Service != "gateway" || down.VMName != "shortener-gateway-bbb" {
		t.Errorf("scale-down event = %+v", down)
	}
	if down.FromVms != 2 || down.ToVms != 1 || down.Timestamp != scaleDownAt.UnixMilli() {
		t.Errorf("scale-down counts/timestamp = %+v", down)
	}
	if !strings.Contains(down.Reason, "10") || !strings.Contains(down.Reason, "30") {
		t.Errorf("scale-down reason should carry CPU and threshold: %q", down.Reason)
	}

	// Draining VM is deleted: its scale-down duration closes, no self-heal.
	collector.recordSample(base.Add(8*time.Second), singlePoolStatus("gateway", 8080, 1, 12, nil,
		statusHealthyVM("shortener-gateway-aaa", "10.0.0.1", created)), dashboardPromData{})
	if len(collector.events) != 2 {
		t.Fatalf("events after drain removal = %+v", collector.events)
	}
	if collector.events[1].DurationSec != 2 {
		t.Errorf("scale-down durationSec = %d, want 2", collector.events[1].DurationSec)
	}

	snap := decodeDashboardSnapshot(t, collector.snapshotJSONBytes())
	if len(snap.Events) != 2 {
		t.Fatalf("snapshot events = %+v, want 2", snap.Events)
	}
	if snap.Events[0].Action != "scale-up" || snap.Events[1].Action != "scale-down" {
		t.Errorf("event order = %+v", snap.Events)
	}
	if len(snap.Logs) != 3 {
		t.Fatalf("logs = %d, want startup + 2 derived transitions", len(snap.Logs))
	}
	for i, entry := range snap.Logs {
		if entry.VMName != "controller" || entry.Level != "info" || entry.VMID != nil {
			t.Errorf("log[%d] identity = %+v", i, entry)
		}
		if i > 0 && entry.Timestamp < snap.Logs[i-1].Timestamp {
			t.Errorf("logs not oldest to newest at %d", i)
		}
		if entry.Fields["source"] != "controller" || entry.Fields["derived"] != true {
			t.Errorf("log[%d] derived fields = %+v", i, entry.Fields)
		}
	}
	if snap.Logs[1].Fields["fromVms"] != float64(1) || snap.Logs[1].Fields["toVms"] != float64(2) || snap.Logs[1].Fields["cpuPercent"] != float64(70) {
		t.Errorf("scale-up log fields = %+v", snap.Logs[1].Fields)
	}
	if snap.Logs[2].Fields["fromVms"] != float64(2) || snap.Logs[2].Fields["toVms"] != float64(1) || snap.Logs[2].Fields["cpuPercent"] != float64(10) {
		t.Errorf("scale-down log fields = %+v", snap.Logs[2].Fields)
	}
}

func TestDashboardCollectorSelfHealEvents(t *testing.T) {
	cfg := dashboardSinglePoolConfig("links", 8082)
	base := time.Date(2026, 1, 2, 3, 0, 0, 0, time.UTC)
	collector := newDashboardTestCollector(t, cfg, "asia-southeast1-b")
	created := base

	collector.recordSample(base, singlePoolStatus("links", 8082, 1, 50, nil,
		statusHealthyVM("shortener-links-aaa", "10.0.0.4", created)), dashboardPromData{})

	// Replacement appears while the old worker is still draining.
	collector.recordSample(base.Add(2*time.Second), singlePoolStatus("links", 8082, 1, 60, nil,
		statusDrainingVM("shortener-links-aaa", "10.0.0.4", created),
		statusProvisioningVM("shortener-links-bbb", created)), dashboardPromData{})
	if len(collector.events) != 1 {
		t.Fatalf("self-heal events = %+v", collector.events)
	}
	heal := collector.events[0]
	if heal.Action != "self-heal" || heal.VMName != "shortener-links-aaa" || heal.Replacement != "shortener-links-bbb" {
		t.Errorf("self-heal event = %+v", heal)
	}
	if heal.FromVms != 0 || heal.ToVms != 0 {
		t.Errorf("self-heal should omit scale counts: %+v", heal)
	}

	collector.recordSample(base.Add(4*time.Second), singlePoolStatus("links", 8082, 1, 60, nil,
		statusDrainingVM("shortener-links-aaa", "10.0.0.4", created),
		statusBootingVM("shortener-links-bbb", "10.0.0.5", created)), dashboardPromData{})
	if len(collector.events) != 1 {
		t.Fatalf("events while replacement boots = %+v", collector.events)
	}
	if collector.events[0].DurationSec != 0 {
		t.Errorf("self-heal duration before healthy = %d, want 0", collector.events[0].DurationSec)
	}

	collector.recordSample(base.Add(6*time.Second), singlePoolStatus("links", 8082, 1, 60, nil,
		statusDrainingVM("shortener-links-aaa", "10.0.0.4", created),
		statusHealthyVM("shortener-links-bbb", "10.0.0.5", created)), dashboardPromData{})
	if len(collector.events) != 1 || collector.events[0].DurationSec != 4 {
		t.Fatalf("self-heal duration after healthy = %+v", collector.events)
	}

	// Old worker disappears: already explained, no duplicate self-heal.
	collector.recordSample(base.Add(8*time.Second), singlePoolStatus("links", 8082, 1, 60, nil,
		statusHealthyVM("shortener-links-bbb", "10.0.0.5", created)), dashboardPromData{})
	if len(collector.events) != 1 {
		t.Fatalf("drain removal created duplicate event: %+v", collector.events)
	}

	// A worker disappears and another appears between two samples at the same
	// desired count: still a self-heal event.
	collector.recordSample(base.Add(10*time.Second), singlePoolStatus("links", 8082, 1, 60, nil,
		statusHealthyVM("shortener-links-ccc", "10.0.0.6", created)), dashboardPromData{})
	if len(collector.events) != 2 {
		t.Fatalf("same-sample replacement events = %+v", collector.events)
	}
	second := collector.events[1]
	if second.Action != "self-heal" || second.VMName != "shortener-links-bbb" || second.Replacement != "shortener-links-ccc" {
		t.Errorf("same-sample self-heal event = %+v", second)
	}

	snap := decodeDashboardSnapshot(t, collector.snapshotJSONBytes())
	if len(snap.Events) != 2 || snap.Events[0].Action != "self-heal" || snap.Events[1].Action != "self-heal" {
		t.Fatalf("snapshot events = %+v", snap.Events)
	}
}

func TestDashboardCollectorFailingPrometheusYieldsZeros(t *testing.T) {
	prom := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer prom.Close()

	cfg := dashboardSinglePoolConfig("gateway", 8080)
	collector := newDashboardTestCollector(t, cfg, "asia-southeast1-b")
	collector.promURL = prom.URL
	collector.promClient = prom.Client()
	now := collector.now()
	status := singlePoolStatus("gateway", 8080, 1, 50, nil, statusHealthyVM("shortener-gateway-aaa", "10.0.0.1", now))

	promData := collector.queryMetrics(context.Background())
	collector.recordSample(now, status, promData)

	snap := decodeDashboardSnapshot(t, collector.snapshotJSONBytes())
	almostEqual(t, "failing prom metrics rps", snap.Metrics.RequestsPerSec, 0)
	almostEqual(t, "failing prom metrics p95", snap.Metrics.P95LatencyMs, 0)
	almostEqual(t, "failing prom metrics error", snap.Metrics.ErrorRatePercent, 0)
	if len(snap.History) != 1 || len(snap.History[0].HTTPEdges) != 3 {
		t.Fatalf("history/edges after failing prometheus = %+v", snap.History)
	}
	for _, edge := range snap.History[0].HTTPEdges {
		almostEqual(t, "failed "+edge.Edge+" rps", edge.RequestsPerSec, 0)
		almostEqual(t, "failed "+edge.Edge+" p95", edge.P95LatencyMs, 0)
		almostEqual(t, "failed "+edge.Edge+" error", edge.ErrorRatePercent, 0)
	}
	if len(snap.VMs) != 1 {
		t.Fatalf("vms = %d, want 1", len(snap.VMs))
	}
	almostEqual(t, "failed vm cpu", snap.VMs[0].CPUPercent, 0)
	almostEqual(t, "failed pool cpu still uses status sample", snap.Pools[0].CPUPercent, 50)
	almostEqual(t, "failed vm memory", snap.VMs[0].MemoryPercent, 0)
	almostEqual(t, "failed vm latency", snap.VMs[0].LatencyMs, 0)
	if !json.Valid(collector.snapshotJSONBytes()) {
		t.Error("cached snapshot is not valid JSON")
	}
}

func TestDashboardHandlerServesCachedSnapshotWhilePrometheusSlow(t *testing.T) {
	release := make(chan struct{})
	hit := make(chan struct{}, 32)
	prom := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case hit <- struct{}{}:
		default:
		}
		<-release
		writePromVector(w, nil)
	}))
	defer prom.Close()

	cfg := dashboardSinglePoolConfig("gateway", 8080)
	collector := newDashboardTestCollector(t, cfg, "asia-southeast1-b")
	collector.promURL = prom.URL
	collector.promClient = prom.Client()
	handler := Handler(collector.ctrl, t.TempDir(), collector)

	done := make(chan struct{})
	go func() {
		collector.collect(context.Background())
		close(done)
	}()
	select {
	case <-hit:
	case <-time.After(2 * time.Second):
		t.Fatal("collector never queried prometheus")
	}

	start := time.Now()
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/dashboard/snapshot", nil))
	elapsed := time.Since(start)
	if rec.Code != http.StatusOK {
		t.Fatalf("snapshot during slow prometheus = %d", rec.Code)
	}
	if elapsed > 500*time.Millisecond {
		t.Errorf("handler took %v while prometheus was blocked; want cached response", elapsed)
	}
	if !json.Valid(rec.Body.Bytes()) {
		t.Error("cached snapshot response is not valid JSON")
	}
	close(release)
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("collector did not return after prometheus was released")
	}
}

func TestDashboardCollectorMachineSpecsFallback(t *testing.T) {
	specs := dashboardSpecsFor("e2-standard-2", 20)
	if specs.InstanceType != "e2-standard-2" || specs.VCPU != 2 || specs.MemoryGb != 8 || specs.DiskGb != 20 {
		t.Errorf("e2-standard-2 specs = %+v", specs)
	}
	fallback := dashboardSpecsFor("custom-type", 0)
	if fallback.InstanceType != "custom-type" || fallback.VCPU != 2 || fallback.MemoryGb != 8 || fallback.DiskGb != 20 {
		t.Errorf("fallback specs = %+v", fallback)
	}
}
