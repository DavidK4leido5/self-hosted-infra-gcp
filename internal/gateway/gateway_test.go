package gateway

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"shortener/internal/metrics"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

type fakeAuth struct {
	mu            sync.Mutex
	validateCalls int
}

func (f *fakeAuth) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /internal/sessions/validate", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.validateCalls++
		f.mu.Unlock()

		if r.Header.Get("Cookie") == "session=good-token" {
			writeJSON(w, http.StatusOK, map[string]any{"user_id": 42, "email": "admin@example.com"})
			return
		}
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
	})
	mux.HandleFunc("GET /api/auth/me", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"user_id": 42, "email": "admin@example.com"})
	})
	return mux
}

func (f *fakeAuth) calls() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.validateCalls
}

type linksCall struct {
	method string
	path   string
	userID string
	email  string
	cookie string
	authz  string
}

type fakeLinks struct {
	mu    sync.Mutex
	calls []linksCall
}

func (f *fakeLinks) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.calls = append(f.calls, linksCall{
			method: r.Method,
			path:   r.URL.Path,
			userID: r.Header.Get("X-User-ID"),
			email:  r.Header.Get("X-User-Email"),
			cookie: r.Header.Get("Cookie"),
			authz:  r.Header.Get("Authorization"),
		})
		f.mu.Unlock()

		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/abc12345":
			http.Redirect(w, r, "https://example.com/", http.StatusFound)
		case r.Method == http.MethodPost && r.URL.Path == "/api/links":
			writeJSON(w, http.StatusCreated, map[string]string{"code": "abc12345"})
		default:
			http.NotFound(w, r)
		}
	})
}

func (f *fakeLinks) last() linksCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.calls) == 0 {
		return linksCall{}
	}
	return f.calls[len(f.calls)-1]
}

func (f *fakeLinks) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.calls)
}

func newTestGateway(t *testing.T, authHandler, linksHandler http.Handler) http.Handler {
	t.Helper()

	authURL, linksURL := newTestGatewayURLs(t, authHandler, linksHandler)
	return NewHandler(Config{AuthURL: authURL, LinksURL: linksURL})
}

func newTestGatewayURLs(t *testing.T, authHandler, linksHandler http.Handler) (*url.URL, *url.URL) {
	t.Helper()

	authSrv := httptest.NewServer(authHandler)
	t.Cleanup(authSrv.Close)
	linksSrv := httptest.NewServer(linksHandler)
	t.Cleanup(linksSrv.Close)

	authURL, err := url.Parse(authSrv.URL)
	if err != nil {
		t.Fatalf("parse auth URL: %v", err)
	}
	linksURL, err := url.Parse(linksSrv.URL)
	if err != nil {
		t.Fatalf("parse links URL: %v", err)
	}

	return authURL, linksURL
}

func TestHealthz(t *testing.T) {
	h := newTestGateway(t, (&fakeAuth{}).handler(), (&fakeLinks{}).handler())

	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if body["status"] != "ok" {
		t.Fatalf("status field = %q, want %q", body["status"], "ok")
	}
}

func TestPublicRedirectDoesNotCallAuth(t *testing.T) {
	auth := &fakeAuth{}
	links := &fakeLinks{}
	h := newTestGateway(t, auth.handler(), links.handler())

	req := httptest.NewRequest(http.MethodGet, "/abc12345", nil)
	req.Header.Set("Cookie", "session=good-token")
	req.Header.Set("X-User-ID", "999")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusFound {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusFound)
	}
	if got := rec.Header().Get("Location"); got != "https://example.com/" {
		t.Fatalf("Location = %q", got)
	}
	if auth.calls() != 0 {
		t.Fatalf("auth validate called %d times, want 0", auth.calls())
	}
	call := links.last()
	if call.userID != "" || call.cookie != "" {
		t.Fatalf("links received userID=%q cookie=%q, want both empty", call.userID, call.cookie)
	}
}

func TestProtectedRouteRequiresSession(t *testing.T) {
	auth := &fakeAuth{}
	links := &fakeLinks{}
	h := newTestGateway(t, auth.handler(), links.handler())

	req := httptest.NewRequest(http.MethodPost, "/api/links", strings.NewReader(`{"url":"https://example.com/"}`))
	req.Header.Set("X-User-ID", "999")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("no cookie: status = %d, want %d", rec.Code, http.StatusUnauthorized)
	}
	if links.count() != 0 {
		t.Fatalf("links called without a session")
	}

	req = httptest.NewRequest(http.MethodPost, "/api/links", strings.NewReader(`{"url":"https://example.com/"}`))
	req.Header.Set("Cookie", "session=bad-token")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("bad cookie: status = %d, want %d", rec.Code, http.StatusUnauthorized)
	}
	if links.count() != 0 {
		t.Fatalf("links called with an invalid session")
	}
}

func TestProtectedRouteForwardsTrustedIdentity(t *testing.T) {
	auth := &fakeAuth{}
	links := &fakeLinks{}
	h := newTestGateway(t, auth.handler(), links.handler())

	req := httptest.NewRequest(http.MethodPost, "/api/links", strings.NewReader(`{"url":"https://example.com/"}`))
	req.Header.Set("Cookie", "session=good-token")
	req.Header.Set("X-User-ID", "999")
	req.Header.Set("X-User-Email", "attacker@example.com")
	req.Header.Set("Authorization", "Bearer stolen")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want %d; body = %s", rec.Code, http.StatusCreated, rec.Body.String())
	}
	if auth.calls() != 1 {
		t.Fatalf("auth validate called %d times, want 1", auth.calls())
	}
	call := links.last()
	if call.userID != "42" {
		t.Fatalf("X-User-ID = %q, want %q", call.userID, "42")
	}
	if call.email != "admin@example.com" {
		t.Fatalf("X-User-Email = %q, want %q", call.email, "admin@example.com")
	}
	if call.cookie != "" || call.authz != "" {
		t.Fatalf("links received cookie=%q authorization=%q, want both empty", call.cookie, call.authz)
	}
}

func TestInternalEndpointIsNotPublic(t *testing.T) {
	auth := &fakeAuth{}
	h := newTestGateway(t, auth.handler(), (&fakeLinks{}).handler())

	req := httptest.NewRequest(http.MethodGet, "/internal/sessions/validate", nil)
	req.Header.Set("Cookie", "session=good-token")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusNotFound)
	}
	if auth.calls() != 0 {
		t.Fatalf("auth validate called %d times, want 0", auth.calls())
	}
}

func TestAuthUnavailableFailsClosed(t *testing.T) {
	links := &fakeLinks{}
	failingAuth := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "auth down", http.StatusInternalServerError)
	})
	h := newTestGateway(t, failingAuth, links.handler())

	req := httptest.NewRequest(http.MethodPost, "/api/links", strings.NewReader(`{"url":"https://example.com/"}`))
	req.Header.Set("Cookie", "session=good-token")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusServiceUnavailable)
	}
	if links.count() != 0 {
		t.Fatalf("links called while auth validation was failing")
	}
}

func TestHandlerUsesConfiguredTransports(t *testing.T) {
	auth := &fakeAuth{}
	links := &fakeLinks{}
	authURL, linksURL := newTestGatewayURLs(t, auth.handler(), links.handler())

	var authCalls, linksCalls atomic.Int32
	authTransport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		authCalls.Add(1)
		return http.DefaultTransport.RoundTrip(r)
	})
	linksTransport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		linksCalls.Add(1)
		return http.DefaultTransport.RoundTrip(r)
	})
	h := NewHandler(Config{
		AuthURL:        authURL,
		LinksURL:       linksURL,
		AuthTransport:  authTransport,
		LinksTransport: linksTransport,
	})

	req := httptest.NewRequest(http.MethodPost, "/api/links", strings.NewReader(`{"url":"https://example.com/"}`))
	req.Header.Set("Cookie", "session=good-token")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("protected request status = %d, want %d; body = %s", rec.Code, http.StatusCreated, rec.Body.String())
	}
	if got := authCalls.Load(); got != 1 {
		t.Fatalf("auth transport calls after validateSession = %d, want 1", got)
	}
	if got := linksCalls.Load(); got != 1 {
		t.Fatalf("links transport calls after links proxy = %d, want 1", got)
	}

	req = httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("auth proxy status = %d, want %d; body = %s", rec.Code, http.StatusOK, rec.Body.String())
	}
	if got := authCalls.Load(); got != 2 {
		t.Fatalf("auth transport calls after auth proxy = %d, want 2", got)
	}
	if got := linksCalls.Load(); got != 1 {
		t.Fatalf("links transport calls after auth proxy = %d, want 1", got)
	}
}

func TestGatewayUpstreamMetrics(t *testing.T) {
	auth := &fakeAuth{}
	links := &fakeLinks{}
	authURL, linksURL := newTestGatewayURLs(t, auth.handler(), links.handler())

	m := metrics.New("gateway")
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = 5 * time.Second
	h := NewHandler(Config{
		AuthURL:        authURL,
		LinksURL:       linksURL,
		AuthTransport:  m.InstrumentTransport("auth", transport),
		LinksTransport: m.InstrumentTransport("links", transport),
	})

	// validateSession calls auth, then the links proxy calls links.
	req := httptest.NewRequest(http.MethodPost, "/api/links", strings.NewReader(`{"url":"https://example.com/"}`))
	req.Header.Set("Cookie", "session=good-token")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("protected request status = %d, want %d; body = %s", rec.Code, http.StatusCreated, rec.Body.String())
	}

	// The auth reverse proxy also goes through the auth transport.
	req = httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("auth proxy status = %d, want %d; body = %s", rec.Code, http.StatusOK, rec.Body.String())
	}

	// Public redirect uses the links transport.
	req = httptest.NewRequest(http.MethodGet, "/abc12345", nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusFound {
		t.Fatalf("redirect status = %d, want %d; body = %s", rec.Code, http.StatusFound, rec.Body.String())
	}

	scrape := httptest.NewRecorder()
	m.Handler().ServeHTTP(scrape, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	body := scrape.Body.String()
	for _, want := range []string{
		`shortener_upstream_http_requests_total{service="gateway",status="200",upstream="auth"} 2`,
		`shortener_upstream_http_requests_total{service="gateway",status="201",upstream="links"} 1`,
		`shortener_upstream_http_requests_total{service="gateway",status="302",upstream="links"} 1`,
		`shortener_upstream_http_request_duration_seconds_count{service="gateway",upstream="auth"} 2`,
		`shortener_upstream_http_request_duration_seconds_count{service="gateway",upstream="links"} 2`,
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("metrics output does not contain %q\n%s", want, body)
		}
	}
}
