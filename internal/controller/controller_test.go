package controller

import (
	"context"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"shortener/internal/xds"
)

type fakeProvider struct {
	mu        sync.Mutex
	instances map[string]Instance
	creates   []CreateRequest
	deletes   []string
	ip        string
	now       func() time.Time
}

func (f *fakeProvider) ListManaged(context.Context) ([]Instance, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]Instance, 0, len(f.instances))
	for _, inst := range f.instances {
		out = append(out, inst)
	}
	return out, nil
}

func (f *fakeProvider) Create(_ context.Context, req CreateRequest) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.creates = append(f.creates, req)
	f.instances[req.Name] = Instance{
		Name:      req.Name,
		IP:        f.ip,
		Pool:      req.Pool,
		Status:    "RUNNING",
		CreatedAt: f.now(),
	}
	return nil
}

func (f *fakeProvider) Delete(_ context.Context, name string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.deletes = append(f.deletes, name)
	delete(f.instances, name)
	return nil
}

func (f *fakeProvider) countCreates() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.creates)
}

func (f *fakeProvider) countDeletes() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.deletes)
}

type fakePublisher struct {
	mu    sync.Mutex
	last  xds.PoolEndpoints
	calls int
}

func (p *fakePublisher) Update(pools xds.PoolEndpoints) (bool, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	copied := make(xds.PoolEndpoints, len(pools))
	for name, list := range pools {
		copied[name] = append([]xds.Endpoint(nil), list...)
	}
	p.last = copied
	p.calls++
	return true, nil
}

func (p *fakePublisher) endpoints(pool string) []xds.Endpoint {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]xds.Endpoint(nil), p.last[pool]...)
}

func quietLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func TestReconcileCreatesAndSelfHeals(t *testing.T) {
	var healthy atomic.Bool
	healthy.Store(true)
	healthServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/readyz" || !healthy.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer healthServer.Close()
	u, _ := url.Parse(healthServer.URL)
	port, _ := strconv.Atoi(u.Port())

	cfg := defaultConfig()
	cfg.ScaleUpSamples, cfg.ScaleDownSamples = 1, 1
	cfg.CooldownSeconds, cfg.DrainSeconds = 0, 0
	cfg.BootGraceSeconds, cfg.UnhealthyGraceSeconds = 1, 1
	cfg.Pools = []PoolConfig{{Name: "gateway", Port: port, Min: 1, Max: 2, MachineType: "e2-small"}}

	clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	provider := &fakeProvider{instances: map[string]Instance{}, ip: "127.0.0.1", now: func() time.Time { return clock }}
	publisher := &fakePublisher{}
	ctrl := New(cfg, testBootstrap(), provider, publisher, "")
	ctrl.now = func() time.Time { return clock }
	ctrl.SetLogger(quietLogger())
	ctx := context.Background()

	// No VMs yet: create the pool minimum, no endpoints.
	if err := ctrl.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if provider.countCreates() != 1 || len(publisher.endpoints("gateway")) != 0 {
		t.Fatalf("first reconcile: creates=%d endpoints=%v", provider.countCreates(), publisher.endpoints("gateway"))
	}
	if ctrl.Ready() {
		t.Fatal("controller reported ready before any worker was healthy")
	}

	// New VM appears, passes /readyz, and becomes an endpoint.
	clock = clock.Add(2 * time.Second)
	if err := ctrl.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	eps := publisher.endpoints("gateway")
	if len(eps) != 1 || eps[0].Address != "127.0.0.1" || eps[0].Port != uint32(port) {
		t.Fatalf("ready endpoints = %+v", eps)
	}
	if !ctrl.Ready() {
		t.Fatal("controller should be ready with one healthy worker")
	}

	// A failed probe removes the endpoint immediately.
	healthy.Store(false)
	clock = clock.Add(2 * time.Second)
	if err := ctrl.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if len(publisher.endpoints("gateway")) != 0 || ctrl.Ready() {
		t.Fatal("unhealthy worker was still published or reported ready")
	}
	if provider.countDeletes() != 0 {
		t.Fatal("worker deleted before self-heal grace expired")
	}

	// After boot/unhealthy grace the worker is marked draining and a
	// replacement is requested without waiting for the old VM to disappear.
	clock = clock.Add(2 * time.Second)
	if err := ctrl.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if provider.countDeletes() != 0 || provider.countCreates() != 2 {
		t.Fatalf("at drain start: deletes=%d creates=%d, want 0/2", provider.countDeletes(), provider.countCreates())
	}

	// Next reconcile deletes the draining VM; the replacement is already pending.
	clock = clock.Add(2 * time.Second)
	if err := ctrl.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if provider.countDeletes() != 1 || provider.countCreates() != 2 {
		t.Fatalf("after delete: deletes=%d creates=%d, want 1/2", provider.countDeletes(), provider.countCreates())
	}

	// Replacement becomes healthy.
	healthy.Store(true)
	clock = clock.Add(2 * time.Second)
	if err := ctrl.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if eps := publisher.endpoints("gateway"); len(eps) != 1 || !ctrl.Ready() {
		t.Fatalf("replacement not serving: endpoints=%+v ready=%v", eps, ctrl.Ready())
	}
}

func TestQueryCPU(t *testing.T) {
	response := `{"status":"success","data":{"resultType":"vector","result":[{"metric":{},"value":[1700000000,"63.5"]}]}}`
	prom := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/query" {
			t.Errorf("unexpected prometheus path %s", r.URL.Path)
		}
		if !strings.Contains(r.URL.Query().Get("query"), "shortener_host_cpu_utilization_percent") {
			t.Errorf("unexpected query %q", r.URL.Query().Get("query"))
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, response)
	}))
	defer prom.Close()

	cfg := defaultConfig()
	cfg.Pools = []PoolConfig{{Name: "gateway", Port: 8080, Min: 1, Max: 2, MachineType: "e2-small"}}
	ctrl := New(cfg, testBootstrap(), &fakeProvider{instances: map[string]Instance{}}, &fakePublisher{}, prom.URL)
	if _, err := net.ResolveTCPAddr("tcp", "127.0.0.1:1"); err != nil {
		t.Fatal(err)
	}
	cpu, ok, err := ctrl.queryCPU(context.Background(), "gateway")
	if err != nil || !ok || cpu != 63.5 {
		t.Fatalf("queryCPU = cpu=%v ok=%v err=%v, want 63.5/true/nil", cpu, ok, err)
	}
}

func TestQueryCPUNoData(t *testing.T) {
	prom := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{"status":"success","data":{"resultType":"vector","result":[]}}`)
	}))
	defer prom.Close()
	cfg := defaultConfig()
	cfg.Pools = []PoolConfig{{Name: "gateway", Port: 8080, Min: 1, Max: 2, MachineType: "e2-small"}}
	ctrl := New(cfg, testBootstrap(), &fakeProvider{instances: map[string]Instance{}}, &fakePublisher{}, prom.URL)
	if _, ok, err := ctrl.queryCPU(context.Background(), "gateway"); err != nil || ok {
		t.Fatalf("no data: ok=%v err=%v, want false/nil", ok, err)
	}
}
