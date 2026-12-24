package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"shortener/internal/controller"
	"shortener/internal/xds"
)

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func required(key string) (string, error) {
	value := os.Getenv(key)
	if value == "" {
		return "", fmt.Errorf("missing required environment variable %s", key)
	}
	return value, nil
}

func main() {
	os.Exit(run())
}

func run() int {
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(logger)

	cfgPath, err := required("POOLS_CONFIG")
	if err != nil {
		logger.Error("configuration error", "error", err)
		return 1
	}
	cfg, err := controller.LoadConfig(cfgPath)
	if err != nil {
		logger.Error("load pool config", "error", err)
		return 1
	}

	requiredEnv := []string{
		"PROJECT_ID", "ZONE", "REGION", "NETWORK_NAME", "SUBNETWORK_NAME",
		"WORKER_IMAGE", "WORKER_SERVICE_ACCOUNT", "MANAGER_URL", "DATABASE_URL",
	}
	values := make(map[string]string, len(requiredEnv))
	for _, key := range requiredEnv {
		value, err := required(key)
		if err != nil {
			logger.Error("configuration error", "error", err)
			return 1
		}
		values[key] = value
	}
	cookieSecure := true
	if raw := os.Getenv("COOKIE_SECURE"); raw != "" {
		parsed, err := strconv.ParseBool(raw)
		if err != nil {
			logger.Error("COOKIE_SECURE must be a boolean", "error", err)
			return 1
		}
		cookieSecure = parsed
	}

	bootstrap := controller.BootstrapConfig{
		ManagerURL:   values["MANAGER_URL"],
		DatabaseURL:  values["DATABASE_URL"],
		CookieSecure: cookieSecure,
	}
	if err := bootstrap.Validate(); err != nil {
		logger.Error("invalid bootstrap configuration", "error", err)
		return 1
	}

	poolNames := make([]string, 0, len(cfg.Pools))
	for _, pool := range cfg.Pools {
		poolNames = append(poolNames, pool.Name)
	}
	xdsListen := env("XDS_LISTEN", "0.0.0.0:18000")
	xdsViews := []xds.View{
		{NodeID: "shortener-ingress", PoolNames: []string{"gateway"}},
		{NodeID: "shortener-gateway-sidecar", PoolNames: []string{"auth", "links"}},
	}
	xdsServer, err := xds.New(xdsListen, xdsViews)
	if err != nil {
		logger.Error("start xds server", "error", err)
		return 1
	}
	defer xdsServer.Close()

	provider := controller.NewGCPProvider(controller.GCPConfig{
		ProjectID:            values["PROJECT_ID"],
		Zone:                 values["ZONE"],
		Region:               values["REGION"],
		NetworkName:          values["NETWORK_NAME"],
		SubnetworkName:       values["SUBNETWORK_NAME"],
		WorkerImage:          values["WORKER_IMAGE"],
		WorkerServiceAccount: values["WORKER_SERVICE_ACCOUNT"],
		WorkerTag:            env("WORKER_TAG", "shortener-worker"),
		DiskSizeGB:           cfg.DiskSizeGB,
	})
	ctrl := controller.New(cfg, bootstrap, provider, xdsServer, env("PROMETHEUS_URL", "http://127.0.0.1:9090"))
	ctrl.SetLogger(logger)

	artifactsDir := env("ARTIFACTS_DIR", "/opt/shortener/artifacts")
	if err := os.MkdirAll(artifactsDir, 0o755); err != nil {
		logger.Error("create artifacts directory", "error", err)
		return 1
	}
	httpListen := env("HTTP_LISTEN", "0.0.0.0:8080")
	listener, err := net.Listen("tcp", httpListen)
	if err != nil {
		logger.Error("listen controller http", "error", err, "address", httpListen)
		return 1
	}

	signalCtx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	runCtx, cancel := context.WithCancel(signalCtx)
	defer cancel()

	dashboardCollector := controller.NewDashboardCollector(ctrl, cfg, values["ZONE"])
	go dashboardCollector.Run(runCtx)

	httpServer := &http.Server{
		Handler:           controller.Handler(ctrl, artifactsDir, dashboardCollector),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      120 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		logger.Info("controller listening", "http", listener.Addr().String(), "xds", xdsServer.Addr(), "xdsViews", "shortener-ingress,shortener-gateway-sidecar", "pools", poolNames)
		if err := httpServer.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("controller http server failed", "error", err)
			cancel()
		}
	}()

	ctrl.Run(runCtx)

	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutdownCancel()
	_ = httpServer.Shutdown(shutdownCtx)
	return 0
}
