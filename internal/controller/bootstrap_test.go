package controller

import (
	"strings"
	"testing"
)

func testBootstrap() BootstrapConfig {
	return BootstrapConfig{
		ManagerURL:   "http://10.10.0.10:8080",
		DatabaseURL:  "postgres://user:pass@example.neon.tech/db?sslmode=require",
		CookieSecure: true,
	}
}

func TestServiceBootstrapScripts(t *testing.T) {
	b := testBootstrap()
	gw, err := b.ServiceBootstrapScript("gateway", 8080)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"http://10.10.0.10:8080/artifacts/gateway",
		"AUTH_URL=\"http://127.0.0.1:10000\"",
		"LINKS_URL=\"http://127.0.0.1:10000\"",
		"SIDECAR_ADMIN_URL=\"http://127.0.0.1:9902/ready\"",
		"PORT=\"8080\"",
		"POOL='gateway'",
		"UNIT=\"shortener-$POOL.service\"",
		"id: shortener-gateway-sidecar",
		"address: \"10.10.0.10\"",
		"docker pull envoyproxy/envoy:v1.39.6",
		"--network host",
		"http://127.0.0.1:9902/ready",
	} {
		if !strings.Contains(gw, want) {
			t.Errorf("gateway script missing %q", want)
		}
	}
	if strings.Contains(gw, "DATABASE_URL") {
		t.Error("gateway script should not contain the database URL")
	}
	if strings.Contains(gw, "{{SIDECAR_CONFIG}}") || strings.Contains(gw, "{{SIDECAR_SETUP}}") {
		t.Error("gateway script still contains template placeholders")
	}

	auth, err := b.ServiceBootstrapScript("auth", 8081)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"http://10.10.0.10:8080/artifacts/auth",
		"DATABASE_URL=\"postgres://user:pass@example.neon.tech/db?sslmode=require\"",
		"COOKIE_SECURE=\"true\"",
		"PORT=\"8081\"",
	} {
		if !strings.Contains(auth, want) {
			t.Errorf("auth script missing %q", want)
		}
	}
	if strings.Contains(auth, "AUTH_URL") {
		t.Error("auth script should not contain gateway AUTH_URL")
	}
	if strings.Contains(auth, "gateway-sidecar") || strings.Contains(auth, "docker run") {
		t.Error("auth script should not install the gateway sidecar")
	}

	links, err := b.ServiceBootstrapScript("links", 8082)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(links, "DATABASE_URL=") || !strings.Contains(links, "/artifacts/links") {
		t.Error("links script missing DB or artifact URL")
	}
	if !strings.Contains(links, "pool_max_conns=16") {
		t.Error("links script should size its pgx pool to 16 connections")
	}
}

func TestWorkerStartupScript(t *testing.T) {
	script, err := testBootstrap().WorkerStartupScript("links")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"http://10.10.0.10:8080/bootstrap/links.sh",
		"/var/log/shortener-startup.log",
		"apt-get install -y curl ca-certificates",
		"bash /tmp/shortener-bootstrap.sh",
	} {
		if !strings.Contains(script, want) {
			t.Errorf("worker startup script missing %q", want)
		}
	}
}

func TestBootstrapRejectsBadInputs(t *testing.T) {
	b := testBootstrap()
	if _, err := b.ServiceBootstrapScript("unknown", 8080); err == nil {
		t.Error("unknown pool should fail")
	}
	if _, err := b.ServiceBootstrapScript("gateway", 8081); err == nil {
		t.Error("mismatched gateway port should fail")
	}
	b.ManagerURL = "ftp://manager"
	if err := b.Validate(); err == nil {
		t.Error("non-http manager URL should fail validation")
	}
	b = testBootstrap()
	b.DatabaseURL = ""
	if err := b.Validate(); err == nil {
		t.Error("missing database URL should fail validation")
	}
	b = testBootstrap()
	b.ManagerURL = "http://manager.example:8080"
	if _, err := b.ServiceBootstrapScript("gateway", 8080); err == nil {
		t.Error("gateway sidecar should require an IP xDS host")
	}
}

func TestEnvLineQuoting(t *testing.T) {
	got := envLine("KEY", "a\"b\\c")
	want := "KEY=\"a\\\"b\\\\c\""
	if got != want {
		t.Fatalf("envLine = %s, want %s", got, want)
	}
}
