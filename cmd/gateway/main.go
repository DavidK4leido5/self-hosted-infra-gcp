package main

import (
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"time"

	"shortener/internal/gateway"
	"shortener/internal/lifecycle"
	"shortener/internal/metrics"
)

func main() {
	host := os.Getenv("HOST")
	if host == "" {
		host = "127.0.0.1"
	}

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	authURL, err := serviceURL("AUTH_URL", "http://127.0.0.1:8081")
	if err != nil {
		slog.Error("invalid AUTH_URL", "err", err)
		os.Exit(1)
	}
	linksURL, err := serviceURL("LINKS_URL", "http://127.0.0.1:8082")
	if err != nil {
		slog.Error("invalid LINKS_URL", "err", err)
		os.Exit(1)
	}

	m := metrics.New("gateway")
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = 5 * time.Second
	app := gateway.NewHandler(gateway.Config{
		AuthURL:        authURL,
		LinksURL:       linksURL,
		AuthTransport:  m.InstrumentTransport("auth", transport),
		LinksTransport: m.InstrumentTransport("links", transport),
	})
	gate := &lifecycle.Gate{}
	sidecarURL := os.Getenv("SIDECAR_ADMIN_URL")
	if sidecarURL != "" {
		check, err := lifecycle.NewHTTPReadyCheck(sidecarURL)
		if err != nil {
			slog.Error("invalid SIDECAR_ADMIN_URL", "err", err)
			os.Exit(1)
		}
		gate.ReadyCheck = check
	}
	mux := http.NewServeMux()
	mux.Handle("GET /metrics", m.Handler())
	mux.Handle("/", gate.Middleware(m.Middleware(app)))

	srv := &http.Server{
		Addr:              net.JoinHostPort(host, port),
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	slog.Info("gateway listening", "addr", srv.Addr, "auth", authURL.String(), "links", linksURL.String(), "sidecar_ready_check", sidecarURL != "")
	if err := lifecycle.Run(srv, gate, lifecycle.DefaultDrain); err != nil {
		slog.Error("gateway stopped", "err", err)
		os.Exit(1)
	}
}

func serviceURL(envName, fallback string) (*url.URL, error) {
	raw := os.Getenv(envName)
	if raw == "" {
		raw = fallback
	}
	u, err := url.Parse(raw)
	if err != nil {
		return nil, err
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("%s must be an absolute http or https URL", envName)
	}
	return u, nil
}
