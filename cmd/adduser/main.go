package main

import (
	"context"
	"log/slog"
	"net/mail"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"shortener/internal/auth"
)

func main() {
	email := strings.ToLower(strings.TrimSpace(os.Getenv("ADMIN_EMAIL")))
	password := os.Getenv("ADMIN_PASSWORD")

	if email == "" || password == "" {
		slog.Error("ADMIN_EMAIL and ADMIN_PASSWORD are required")
		os.Exit(1)
	}
	if len(password) < 12 {
		slog.Error("ADMIN_PASSWORD must be at least 12 characters")
		os.Exit(1)
	}
	addr, err := mail.ParseAddress(email)
	if err != nil || addr.Address != email {
		slog.Error("ADMIN_EMAIL is not a valid email address")
		os.Exit(1)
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

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	if err := pool.Ping(ctx); err != nil {
		slog.Error("connect to database", "err", err)
		os.Exit(1)
	}

	hash, err := auth.HashPassword(password)
	if err != nil {
		slog.Error("hash password", "err", err)
		os.Exit(1)
	}

	user, err := auth.NewPostgresStore(pool).CreateUser(ctx, email, hash)
	if err != nil {
		slog.Error("create user", "err", err)
		os.Exit(1)
	}

	slog.Info("user created", "id", user.ID, "email", user.Email)
}
