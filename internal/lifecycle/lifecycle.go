// Package lifecycle handles readiness flips and graceful HTTP shutdown.
package lifecycle

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sync/atomic"
	"syscall"
	"time"
)

// Gate serves /readyz and can mark the process as draining before shutdown.
type Gate struct {
	draining atomic.Bool
}

// DefaultDrain is the time given to Envoy health checks to remove a replica.
const DefaultDrain = 7 * time.Second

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
