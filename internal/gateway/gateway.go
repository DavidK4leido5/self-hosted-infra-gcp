package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"time"
)

const (
	headerUserID    = "X-User-ID"
	headerUserEmail = "X-User-Email"
)

var errUnauthenticated = errors.New("unauthenticated")

type Config struct {
	AuthURL  *url.URL
	LinksURL *url.URL

	// AuthTransport and LinksTransport optionally override the HTTP transport
	// used for auth and links upstream requests. Nil uses a clone of
	// http.DefaultTransport with a 5s ResponseHeaderTimeout.
	AuthTransport  http.RoundTripper
	LinksTransport http.RoundTripper
}

type identity struct {
	UserID int64  `json:"user_id"`
	Email  string `json:"email"`
}

type gateway struct {
	authURL    *url.URL
	authClient *http.Client
	authProxy  http.Handler
	linksProxy http.Handler
}

// NewHandler returns the public gateway routes.
func NewHandler(cfg Config) http.Handler {
	fallback := http.DefaultTransport.(*http.Transport).Clone()
	fallback.ResponseHeaderTimeout = 5 * time.Second
	authTransport := cfg.AuthTransport
	if authTransport == nil {
		authTransport = fallback
	}
	linksTransport := cfg.LinksTransport
	if linksTransport == nil {
		linksTransport = fallback
	}

	g := &gateway{
		authURL:    cfg.AuthURL,
		authClient: &http.Client{Timeout: 2 * time.Second, Transport: authTransport},
	}

	g.authProxy = newReverseProxy(cfg.AuthURL, authTransport, nil)
	g.linksProxy = newReverseProxy(cfg.LinksURL, linksTransport, func(pr *httputil.ProxyRequest) {
		pr.Out.Header.Del("Cookie")
		pr.Out.Header.Del("Authorization")
	})

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", handleHealthz)
	mux.Handle("/api/auth/", g.authProxy)
	mux.Handle("POST /api/links", g.requireAuth(g.linksProxy))
	mux.Handle("GET /{code}", g.linksProxy)

	// Never trust identity or forwarding headers supplied by the client.
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Del(headerUserID)
		r.Header.Del(headerUserEmail)
		r.Header.Del("X-Forwarded-For")
		r.Header.Del("X-Forwarded-Host")
		r.Header.Del("X-Forwarded-Proto")
		r.Header.Del("X-Real-IP")
		mux.ServeHTTP(w, r)
	})
}

func handleHealthz(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (g *gateway) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, err := g.validateSession(r.Context(), r.Header.Get("Cookie"))
		if errors.Is(err, errUnauthenticated) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
			return
		}
		if err != nil {
			slog.Error("validate session", "err", err)
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "authentication unavailable"})
			return
		}

		r.Header.Set(headerUserID, strconv.FormatInt(id.UserID, 10))
		r.Header.Set(headerUserEmail, id.Email)
		next.ServeHTTP(w, r)
	})
}

func (g *gateway) validateSession(ctx context.Context, cookie string) (identity, error) {
	if cookie == "" {
		return identity{}, errUnauthenticated
	}

	u := g.authURL.JoinPath("internal", "sessions", "validate")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return identity{}, fmt.Errorf("build validate request: %w", err)
	}
	req.Header.Set("Cookie", cookie)

	resp, err := g.authClient.Do(req)
	if err != nil {
		return identity{}, fmt.Errorf("call auth: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized {
		return identity{}, errUnauthenticated
	}
	if resp.StatusCode != http.StatusOK {
		return identity{}, fmt.Errorf("auth validate status %d", resp.StatusCode)
	}

	var id identity
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&id); err != nil {
		return identity{}, fmt.Errorf("decode auth response: %w", err)
	}
	if id.UserID <= 0 || id.Email == "" {
		return identity{}, errors.New("auth response missing identity")
	}
	return id, nil
}

func newReverseProxy(target *url.URL, transport http.RoundTripper, mutate func(*httputil.ProxyRequest)) *httputil.ReverseProxy {
	return &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			pr.Out.Host = target.Host
			pr.SetXForwarded()
			if mutate != nil {
				mutate(pr)
			}
		},
		Transport: transport,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			slog.Error("upstream request failed", "path", r.URL.Path, "err", err)
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "upstream unavailable"})
		},
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
