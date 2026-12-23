package controller

import (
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
