package lifecycle

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func serveReadyz(g *Gate) *httptest.ResponseRecorder {
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("app"))
	})
	rec := httptest.NewRecorder()
	g.Middleware(next).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	return rec
}

func TestReadyzReflectsDraining(t *testing.T) {
	g := &Gate{}
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("app"))
	})
	h := g.Middleware(next)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("ready before draining = %d, want 200", rec.Code)
	}

	g.draining.Store(true)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("ready while draining = %d, want 503", rec.Code)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "app" {
		t.Fatalf("other route while draining = %d %q, want 200 app", rec.Code, rec.Body.String())
	}
}

func TestReadyzHealthyDependency(t *testing.T) {
	path := make(chan string, 1)
	dep := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path <- r.URL.Path
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	}))
	defer dep.Close()

	check, err := NewHTTPReadyCheck(dep.URL + "/ready")
	if err != nil {
		t.Fatalf("NewHTTPReadyCheck: %v", err)
	}
	rec := serveReadyz(&Gate{ReadyCheck: check})
	if rec.Code != http.StatusOK {
		t.Fatalf("ready with healthy dependency = %d, want 200", rec.Code)
	}
	if got := <-path; got != "/ready" {
		t.Fatalf("dependency path = %q, want /ready", got)
	}
}

func TestReadyzFailingDependency(t *testing.T) {
	dep := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer dep.Close()

	check, err := NewHTTPReadyCheck(dep.URL)
	if err != nil {
		t.Fatalf("NewHTTPReadyCheck: %v", err)
	}
	rec := serveReadyz(&Gate{ReadyCheck: check})
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("ready with failing dependency = %d, want 503", rec.Code)
	}
}

func TestReadyzSlowDependency(t *testing.T) {
	done := make(chan struct{})
	hit := make(chan struct{}, 1)
	dep := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit <- struct{}{}
		select {
		case <-r.Context().Done():
		case <-done:
		}
	}))
	defer dep.Close()
	defer close(done)

	check, err := NewHTTPReadyCheck(dep.URL)
	if err != nil {
		t.Fatalf("NewHTTPReadyCheck: %v", err)
	}
	start := time.Now()
	rec := serveReadyz(&Gate{ReadyCheck: check})
	elapsed := time.Since(start)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("ready with slow dependency = %d, want 503", rec.Code)
	}
	select {
	case <-hit:
	default:
		t.Fatal("dependency was not contacted")
	}
	if elapsed > 3*time.Second {
		t.Fatalf("slow dependency check took %v, want about %v", elapsed, ReadyTimeout)
	}
}

func TestReadyzDrainingSkipsDependency(t *testing.T) {
	called := false
	g := &Gate{ReadyCheck: func(context.Context) error {
		called = true
		return nil
	}}
	g.draining.Store(true)
	if rec := serveReadyz(g); rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("ready while draining = %d, want 503", rec.Code)
	}
	if called {
		t.Fatal("dependency check was called while draining")
	}
}

func TestNewHTTPReadyCheckRejectsInvalidURL(t *testing.T) {
	for _, raw := range []string{"", "127.0.0.1:9902/ready", "ftp://127.0.0.1/ready", "http://"} {
		if _, err := NewHTTPReadyCheck(raw); err == nil {
			t.Errorf("NewHTTPReadyCheck(%q) = nil error, want error", raw)
		}
	}
}
