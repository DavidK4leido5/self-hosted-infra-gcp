package main

import (
	"context"
	"log/slog"
	"net"
	"net/http"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"shortener/internal/lifecycle"
	"shortener/internal/links"
	"shortener/internal/metrics"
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

	databaseURL := os.Getenv("DATABASE_URL")
	if databaseURL == "" {
		slog.Error("DATABASE_URL is required")
		os.Exit(1)
	}

	pool, err := pgxpool.New(context.Background(), databaseURL)
	if err != nil {
		slog.Error("create database pool", "err", err)
		os.Exit(1)
	}
	defer pool.Close()

	pingCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := pool.Ping(pingCtx); err != nil {
		slog.Error("connect to database", "err", err)
		os.Exit(1)
	}

	m := metrics.New("links")
	app := links.NewHandler(links.NewPostgresStore(pool))
	gate := &lifecycle.Gate{}
	mux := http.NewServeMux()
	mux.Handle("GET /metrics", m.Handler())
	mux.Handle("/", gate.Middleware(m.Middleware(app)))

	srv := &http.Server{
		Addr:              net.JoinHostPort(host, port),
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}

	slog.Info("links listening", "addr", srv.Addr)
	if err := lifecycle.Run(srv, gate, lifecycle.DefaultDrain); err != nil {
		slog.Error("links stopped", "err", err)
		os.Exit(1)
	}
}
