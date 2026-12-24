package controller

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHTTPHandlerEndpoints(t *testing.T) {
	cfg := defaultConfig()
	cfg.Pools = []PoolConfig{{Name: "gateway", Port: 8080, Min: 1, Max: 2, MachineType: "e2-small"}}
	artifacts := t.TempDir()
	if err := os.WriteFile(filepath.Join(artifacts, "gateway"), []byte("fake-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	ctrl := New(cfg, testBootstrap(), &fakeProvider{instances: map[string]Instance{}}, &fakePublisher{}, "")
	server := httptest.NewServer(Handler(ctrl, artifacts))
	defer server.Close()

	get := func(path string) (int, string) {
		t.Helper()
		resp, err := http.Get(server.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(body)
	}

	if code, _ := get("/healthz"); code != http.StatusOK {
		t.Fatalf("healthz = %d", code)
	}
	if code, _ := get("/readyz"); code != http.StatusServiceUnavailable {
		t.Fatalf("readyz before reconcile = %d, want 503", code)
	}
	code, body := get("/status")
	if code != http.StatusOK {
		t.Fatalf("status = %d", code)
	}
	var status map[string]any
	if err := json.Unmarshal([]byte(body), &status); err != nil || status["ready"] != false {
		t.Fatalf("status body invalid or ready: %s err=%v", body, err)
	}
	if code, _ := get("/unknown"); code != http.StatusNotFound {
		t.Fatalf("unknown = %d", code)
	}
	if code, _ := get("/prometheus/targets?pool=gateway"); code != http.StatusOK {
		t.Fatalf("prometheus targets = %d", code)
	}
	if code, _ := get("/prometheus/targets?pool=missing"); code != http.StatusNotFound {
		t.Fatalf("unknown pool targets = %d", code)
	}
	code, body = get("/bootstrap/gateway.sh")
	if code != http.StatusOK || !strings.Contains(body, "AUTH_URL=") {
		t.Fatalf("bootstrap gateway code=%d body=%s", code, body)
	}
	if code, _ := get("/bootstrap/auth.sh"); code != http.StatusNotFound {
		t.Fatalf("bootstrap for unconfigured pool = %d", code)
	}
	code, body = get("/artifacts/gateway")
	if code != http.StatusOK || body != "fake-binary" {
		t.Fatalf("artifact gateway code=%d body=%q", code, body)
	}
	if code, _ := get("/artifacts/controller"); code != http.StatusNotFound {
		t.Fatalf("artifact controller = %d, want 404", code)
	}
}

func getEndpoints(handler http.Handler, path string) (int, string) {
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	return rec.Code, rec.Body.String()
}

func TestHTTPDashboardSnapshot(t *testing.T) {
	cfg := defaultConfig()
	cfg.Pools = []PoolConfig{
		{Name: "gateway", Port: 8080, Min: 1, Max: 4, MachineType: "e2-standard-2"},
		{Name: "auth", Port: 8081, Min: 1, Max: 3, MachineType: "e2-standard-2"},
		{Name: "links", Port: 8082, Min: 1, Max: 4, MachineType: "e2-standard-2"},
	}
	ctrl := New(cfg, testBootstrap(), &fakeProvider{instances: map[string]Instance{}}, &fakePublisher{}, "")
	collector := NewDashboardCollector(ctrl, cfg, "asia-southeast1-b")
	collector.collect(context.Background())
	handler := Handler(ctrl, t.TempDir(), collector)

	// CORS preflight is allowed without touching the snapshot.
	preflight := httptest.NewRequest(http.MethodOptions, "/dashboard/snapshot", nil)
	preflight.Header.Set("Origin", "https://example.github.io")
	preflight.Header.Set("Access-Control-Request-Method", "GET")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, preflight)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("OPTIONS /dashboard/snapshot = %d, want 204", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "*" {
		t.Errorf("OPTIONS Access-Control-Allow-Origin = %q, want *", got)
	}
	methods := rec.Header().Get("Access-Control-Allow-Methods")
	if !strings.Contains(methods, "GET") || !strings.Contains(methods, "OPTIONS") {
		t.Errorf("OPTIONS Access-Control-Allow-Methods = %q, want GET and OPTIONS", methods)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("OPTIONS Cache-Control = %q, want no-store", got)
	}

	req := httptest.NewRequest(http.MethodGet, "/dashboard/snapshot", nil)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /dashboard/snapshot = %d, body = %s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Errorf("GET Content-Type = %q, want application/json", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("GET Cache-Control = %q, want no-store", got)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "*" {
		t.Errorf("GET Access-Control-Allow-Origin = %q, want *", got)
	}
	var snapshot map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &snapshot); err != nil {
		t.Fatalf("GET /dashboard/snapshot is not valid JSON: %v", err)
	}
	for _, key := range []string{"timestamp", "pools", "vms", "metrics", "history", "events", "logs"} {
		if _, ok := snapshot[key]; !ok {
			t.Errorf("snapshot missing %q", key)
		}
	}
	var pools []map[string]any
	if err := json.Unmarshal(snapshot["pools"], &pools); err != nil || len(pools) != 3 {
		t.Fatalf("snapshot pools = %v err=%v, want 3", string(snapshot["pools"]), err)
	}
	for _, pool := range pools {
		for _, key := range []string{"service", "minVms", "maxVms", "desiredVms", "cpuPercent", "targetCpuPercent", "scaleDownCpuPercent", "requestsPerSec"} {
			if _, ok := pool[key]; !ok {
				t.Errorf("pool %v missing %q", pool["service"], key)
			}
		}
	}
	var history []map[string]any
	if err := json.Unmarshal(snapshot["history"], &history); err != nil || len(history) == 0 {
		t.Fatalf("snapshot history = %s err=%v, want at least one point", string(snapshot["history"]), err)
	}
	edges, ok := history[0]["httpEdges"].([]any)
	if !ok || len(edges) != 3 {
		t.Fatalf("snapshot history[0].httpEdges = %v, want 3 ordered edges", history[0]["httpEdges"])
	}
	for i, want := range []string{"ingress-gateway", "gateway-auth", "gateway-links"} {
		edge, _ := edges[i].(map[string]any)
		if edge["edge"] != want {
			t.Errorf("httpEdges[%d].edge = %v, want %q", i, edge["edge"], want)
		}
	}

	// Only GET and OPTIONS are allowed.
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/dashboard/snapshot", nil))
	if rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST /dashboard/snapshot = %d, want 405", rec.Code)
	}
	if got := rec.Header().Get("Allow"); got != "GET, OPTIONS" {
		t.Errorf("POST Allow = %q, want GET, OPTIONS", got)
	}

	// The variadic collector stays optional for existing callers; without one
	// the endpoint still serves a valid cold snapshot.
	legacy := Handler(ctrl, t.TempDir())
	rec = httptest.NewRecorder()
	legacy.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/dashboard/snapshot", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("legacy Handler snapshot = %d", rec.Code)
	}
	var legacySnapshot map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &legacySnapshot); err != nil {
		t.Fatalf("legacy snapshot invalid JSON: %v", err)
	}
	if _, ok := legacySnapshot["pools"]; !ok {
		t.Error("legacy snapshot missing pools")
	}
	if code, _ := getEndpoints(legacy, "/unknown"); code != http.StatusNotFound {
		t.Errorf("legacy unknown = %d, want 404", code)
	}
}
