// Package lifecycle handles readiness flips and graceful HTTP shutdown.
package lifecycle

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"sync/atomic"
	"syscall"
	"time"
)

// Gate serves /readyz and can mark the process as draining before shutdown.
type Gate struct {
	draining atomic.Bool

	// ReadyCheck is an optional dependency check consulted by /readyz after
	// draining is cleared. A non-nil error fails readiness. It receives a
	// context bounded by ReadyTimeout and must be set before serving.
	ReadyCheck func(context.Context) error
}

// DefaultDrain is the time given to Envoy health checks to remove a replica.
const DefaultDrain = 7 * time.Second

// ReadyTimeout bounds an optional readiness check, including its HTTP request.
const ReadyTimeout = 750 * time.Millisecond

// NewHTTPReadyCheck returns a readiness check that GETs rawURL and succeeds
// only for a 2xx response. Redirects are not followed.
func NewHTTPReadyCheck(rawURL string) (func(context.Context) error, error) {
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("readiness URL must be an absolute http or https URL")
	}
	client := &http.Client{
		Timeout: ReadyTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	return func(ctx context.Context) error {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
		if err != nil {
			return fmt.Errorf("readiness request failed")
		}
		resp, err := client.Do(req)
		if err != nil {
			return fmt.Errorf("readiness request failed")
		}
		defer resp.Body.Close()
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 512))
		if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
			return fmt.Errorf("readiness status %d", resp.StatusCode)
		}
		return nil
	}, nil
}

// Middleware makes /readyz return 503 while the process is draining.
func (g *Gate) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/readyz" {
			w.Header().Set("Content-Type", "application/json")
			if g.draining.Load() {
				w.WriteHeader(http.StatusServiceUnavailable)
				_, _ = w.Write([]byte(`{"status":"draining"}`))
				return
			}
			if g.ReadyCheck != nil {
				ctx, cancel := context.WithTimeout(r.Context(), ReadyTimeout)
				err := g.ReadyCheck(ctx)
				cancel()
				if err != nil {
					w.WriteHeader(http.StatusServiceUnavailable)
					_, _ = w.Write([]byte(`{"status":"not_ready"}`))
					return
				}
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"status":"ready"}`))
			return
		}
		next.ServeHTTP(w, r)
	})
}

// Run serves until SIGINT/SIGTERM. On a signal it fails /readyz, waits drain,
// and then shuts down the HTTP server so the load balancer can remove it first.
func Run(srv *http.Server, gate *Gate, drain time.Duration) error {
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(sig)

	errCh := make(chan error, 1)
	go func() { errCh <- srv.ListenAndServe() }()

	select {
	case err := <-errCh:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case s := <-sig:
		slog.Info("shutdown requested", "signal", s.String(), "drain_delay", drain.String())
		gate.draining.Store(true)
		time.Sleep(drain)
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return srv.Shutdown(ctx)
	}
}
