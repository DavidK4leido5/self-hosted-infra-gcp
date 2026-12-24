package metrics

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"
	dto "github.com/prometheus/client_model/go"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func histogramSampleCount(t *testing.T, o prometheus.Observer) uint64 {
	t.Helper()
	h, ok := o.(prometheus.Histogram)
	if !ok {
		t.Fatalf("observer type = %T, want prometheus.Histogram", o)
	}
	pb := &dto.Metric{}
	if err := h.Write(pb); err != nil {
		t.Fatalf("write histogram: %v", err)
	}
	return pb.GetHistogram().GetSampleCount()
}

func TestMiddlewareRecordsRequests(t *testing.T) {
	m := New("test")
	mux := http.NewServeMux()
	mux.HandleFunc("GET /hello", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	})

	h := m.Middleware(mux)
	req := httptest.NewRequest(http.MethodGet, "/hello", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusTeapot {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusTeapot)
	}
	if got := testutil.ToFloat64(m.requests.WithLabelValues(http.MethodGet, "GET /hello", "418")); got != 1 {
		t.Fatalf("request counter = %v, want 1", got)
	}
	if got := testutil.ToFloat64(m.inFlight); got != 0 {
		t.Fatalf("in-flight gauge after request = %v, want 0", got)
	}

	scrape := httptest.NewRecorder()
	m.Handler().ServeHTTP(scrape, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if scrape.Code != http.StatusOK {
		t.Fatalf("metrics status = %d, want %d", scrape.Code, http.StatusOK)
	}
	body := scrape.Body.String()
	for _, want := range []string{
		"shortener_http_requests_total",
		"shortener_http_request_duration_seconds",
		"shortener_http_in_flight_requests",
		"route=\"GET /hello\"",
		"service=\"test\"",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("metrics output does not contain %q", want)
		}
	}
}

func TestMiddlewareSkipsHealthCheck(t *testing.T) {
	m := New("test")
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})

	h := m.Middleware(mux)
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/healthz", nil))

	scrape := httptest.NewRecorder()
	m.Handler().ServeHTTP(scrape, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if strings.Contains(scrape.Body.String(), "GET /healthz") {
		t.Fatal("health checks should not be recorded in HTTP metrics")
	}
}

func TestInstrumentTransportRecordsUpstreamMetrics(t *testing.T) {
	m := New("gateway")
	wantResp := &http.Response{
		StatusCode: http.StatusCreated,
		Header:     make(http.Header),
		Body:       io.NopCloser(strings.NewReader("ok")),
	}
	var seen *http.Request
	next := roundTripFunc(func(req *http.Request) (*http.Response, error) {
		seen = req
		return wantResp, nil
	})
	auth := m.InstrumentTransport("auth", next)
	links := m.InstrumentTransport("links", next)

	req := httptest.NewRequest(http.MethodPost, "http://auth.internal/api/auth/login", strings.NewReader("payload"))
	resp, err := auth.RoundTrip(req)
	if err != nil {
		t.Fatalf("auth RoundTrip: %v", err)
	}
	if resp != wantResp {
		t.Fatal("RoundTrip did not return the upstream response unchanged")
	}
	if seen != req {
		t.Fatal("RoundTrip did not pass the original request to the next transport")
	}

	if _, err := links.RoundTrip(httptest.NewRequest(http.MethodGet, "http://links.internal/abc12345", nil)); err != nil {
		t.Fatalf("links RoundTrip: %v", err)
	}

	if got := testutil.ToFloat64(m.upstreamRequests.WithLabelValues("auth", "201")); got != 1 {
		t.Fatalf("auth 201 counter = %v, want 1", got)
	}
	if got := testutil.ToFloat64(m.upstreamRequests.WithLabelValues("links", "201")); got != 1 {
		t.Fatalf("links 201 counter = %v, want 1", got)
	}
	if got := histogramSampleCount(t, m.upstreamDuration.WithLabelValues("auth")); got != 1 {
		t.Fatalf("auth duration samples = %d, want 1", got)
	}
	if got := histogramSampleCount(t, m.upstreamDuration.WithLabelValues("links")); got != 1 {
		t.Fatalf("links duration samples = %d, want 1", got)
	}

	scrape := httptest.NewRecorder()
	m.Handler().ServeHTTP(scrape, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	body := scrape.Body.String()
	for _, want := range []string{
		`shortener_upstream_http_requests_total{service="gateway",status="201",upstream="auth"} 1`,
		`shortener_upstream_http_requests_total{service="gateway",status="201",upstream="links"} 1`,
		`shortener_upstream_http_request_duration_seconds_count{service="gateway",upstream="auth"} 1`,
		`shortener_upstream_http_request_duration_seconds_count{service="gateway",upstream="links"} 1`,
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("metrics output does not contain %q\n%s", want, body)
		}
	}
}

func TestInstrumentTransportRecordsErrorStatus(t *testing.T) {
	m := New("gateway")
	wantErr := errors.New("upstream unreachable")
	next := roundTripFunc(func(*http.Request) (*http.Response, error) {
		return nil, wantErr
	})
	rt := m.InstrumentTransport("links", next)

	resp, err := rt.RoundTrip(httptest.NewRequest(http.MethodGet, "http://links.internal/abc12345", nil))
	if err != wantErr {
		t.Fatalf("RoundTrip error = %v, want unchanged %v", err, wantErr)
	}
	if resp != nil {
		t.Fatalf("RoundTrip response = %v, want nil", resp)
	}
	if got := testutil.ToFloat64(m.upstreamRequests.WithLabelValues("links", "error")); got != 1 {
		t.Fatalf("links error counter = %v, want 1", got)
	}
	if got := histogramSampleCount(t, m.upstreamDuration.WithLabelValues("links")); got != 1 {
		t.Fatalf("links duration samples after error = %d, want 1", got)
	}
}

func TestInstrumentTransportConcurrent(t *testing.T) {
	m := New("gateway")
	next := roundTripFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: http.NoBody}, nil
	})
	rt := m.InstrumentTransport("auth", next)

	const calls = 25
	var wg sync.WaitGroup
	for i := 0; i < calls; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			resp, err := rt.RoundTrip(httptest.NewRequest(http.MethodGet, "http://auth.internal/healthz", nil))
			if err != nil {
				t.Errorf("RoundTrip: %v", err)
				return
			}
			resp.Body.Close()
		}()
	}
	wg.Wait()

	if got := testutil.ToFloat64(m.upstreamRequests.WithLabelValues("auth", "200")); got != calls {
		t.Fatalf("auth 200 counter = %v, want %d", got, calls)
	}
	if got := histogramSampleCount(t, m.upstreamDuration.WithLabelValues("auth")); got != calls {
		t.Fatalf("auth duration samples = %d, want %d", got, calls)
	}
}
