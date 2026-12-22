package main

import (
	"log/slog"
	"net"
	"net/http"
	"os"
	"time"

	"shortener/internal/links"
)

func main() {
	host := os.Getenv("HOST")
	if host == "" {
		host = "127.0.0.1"
	}

	port := os.Getenv("PORT")
	if port == "" {
		port = "8082"
	}

	srv := &http.Server{
		Addr:              net.JoinHostPort(host, port),
		Handler:           links.NewHandler(),
		ReadHeaderTimeout: 5 * time.Second,
	}

	slog.Info("links listening", "addr", srv.Addr)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		slog.Error("links stopped", "err", err)
		os.Exit(1)
	}
}
