package controller

import (
	_ "embed"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
)

//go:embed templates/worker-startup.sh.tmpl
var workerStartupTemplate string

//go:embed templates/service-bootstrap.sh.tmpl
var serviceBootstrapTemplate string

//go:embed templates/gateway-sidecar.yaml.tmpl
var gatewaySidecarTemplate string

//go:embed templates/gateway-sidecar-setup.sh.tmpl
var gatewaySidecarSetupTemplate string

// BootstrapConfig holds the manager and database settings workers need at boot.
type BootstrapConfig struct {
	ManagerURL   string
	DatabaseURL  string
	CookieSecure bool
}

func (b BootstrapConfig) validateManager() error {
	u, err := url.Parse(b.ManagerURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("MANAGER_URL must be an absolute http(s) URL")
	}
	if strings.ContainsAny(b.ManagerURL, "'\n\r") {
		return fmt.Errorf("MANAGER_URL contains unsupported characters")
	}
	return nil
}

// Validate checks the fields needed to serve service bootstrap scripts.
func (b BootstrapConfig) Validate() error {
	return b.validateService()
}

func (b BootstrapConfig) validateService() error {
	if err := b.validateManager(); err != nil {
		return err
	}
	if b.DatabaseURL == "" || strings.ContainsAny(b.DatabaseURL, "\n\r") {
		return fmt.Errorf("DATABASE_URL is required and must be one line")
	}
	return nil
}

func (b BootstrapConfig) artifactURL(pool string) string {
	return strings.TrimRight(b.ManagerURL, "/") + "/artifacts/" + url.PathEscape(pool)
}

func (b BootstrapConfig) bootstrapURL(pool string) string {
	return strings.TrimRight(b.ManagerURL, "/") + "/bootstrap/" + url.PathEscape(pool) + ".sh"
}

// WorkerStartupScript is placed in a new VM's startup-script metadata. It
// installs curl if needed, then fetches the binary installer from the manager.
func (b BootstrapConfig) WorkerStartupScript(pool string) (string, error) {
	if err := b.validateManager(); err != nil {
		return "", err
	}
	if _, err := b.portFor(pool); err != nil {
		return "", err
	}
	return strings.ReplaceAll(workerStartupTemplate, "{{BOOTSTRAP_URL}}", b.bootstrapURL(pool)), nil
}

// ServiceBootstrapScript serves /bootstrap/<pool>.sh. It installs the service
// binary, a systemd unit, and an environment file on the worker.
func (b BootstrapConfig) ServiceBootstrapScript(pool string, port int) (string, error) {
	portFromPool, err := b.portFor(pool)
	if err != nil {
		return "", err
	}
	if port <= 0 || port != portFromPool {
		return "", fmt.Errorf("unexpected port %d for pool %s", port, pool)
	}
	if err := b.validateService(); err != nil {
		return "", err
	}

	envLines := []string{
		envLine("HOST", "0.0.0.0"),
		envLine("PORT", strconv.Itoa(port)),
	}
	switch pool {
	case "gateway":
		internal := "http://127.0.0.1:10000"
		envLines = append(envLines,
			envLine("AUTH_URL", internal),
			envLine("LINKS_URL", internal),
			envLine("SIDECAR_ADMIN_URL", "http://127.0.0.1:9902/ready"),
		)
	case "auth":
		envLines = append(envLines,
			envLine("DATABASE_URL", b.DatabaseURL),
			envLine("COOKIE_SECURE", strconv.FormatBool(b.CookieSecure)),
		)
	case "links":
		envLines = append(envLines, envLine("DATABASE_URL", linksDatabaseURL(b.DatabaseURL)))
	}

	sidecarSetup := ""
	if pool == "gateway" {
		sidecarSetup, err = b.gatewaySidecarSetup()
		if err != nil {
			return "", err
		}
	}

	script := strings.NewReplacer(
		"{{POOL}}", pool,
		"{{ARTIFACT_URL}}", b.artifactURL(pool),
		"{{ENV_LINES}}", strings.Join(envLines, "\n"),
		"{{PORT}}", strconv.Itoa(port),
		"{{SIDECAR_SETUP}}", sidecarSetup,
	).Replace(serviceBootstrapTemplate)
	return script, nil
}

// linksDatabaseURL gives each links worker a larger pgx pool than pgx's
// default of four connections, so redirect throughput is not connection-bound.
func linksDatabaseURL(dsn string) string {
	u, err := url.Parse(dsn)
	if err != nil {
		return dsn
	}
	query := u.Query()
	query.Set("pool_max_conns", "16")
	u.RawQuery = query.Encode()
	return u.String()
}

// xdsHost is the manager's private host for a gateway sidecar's xDS cluster.
func (b BootstrapConfig) xdsHost() (string, error) {
	u, err := url.Parse(b.ManagerURL)
	if err != nil || u.Hostname() == "" {
		return "", fmt.Errorf("MANAGER_URL must include a host for xDS")
	}
	host := u.Hostname()
	if strings.ContainsAny(host, " '\"`\n\r{}") {
		return "", fmt.Errorf("MANAGER_URL host contains unsupported characters")
	}
	if net.ParseIP(host) == nil {
		return "", fmt.Errorf("MANAGER_URL host must be an IP address for the gateway sidecar's static xDS cluster")
	}
	return host, nil
}

func (b BootstrapConfig) gatewaySidecarSetup() (string, error) {
	host, err := b.xdsHost()
	if err != nil {
		return "", err
	}
	config := strings.ReplaceAll(gatewaySidecarTemplate, "__XDS_HOST__", host)
	return strings.ReplaceAll(gatewaySidecarSetupTemplate, "{{SIDECAR_CONFIG}}", strings.TrimRight(config, "\n")), nil
}

func (b BootstrapConfig) portFor(pool string) (int, error) {
	switch pool {
	case "gateway":
		return 8080, nil
	case "auth":
		return 8081, nil
	case "links":
		return 8082, nil
	}
	return 0, fmt.Errorf("unknown pool %q", pool)
}

// envLine formats one systemd EnvironmentFile line. Values are always quoted
// and backslashes/quotes are escaped; line breaks are rejected by validation.
func envLine(key, value string) string {
	value = strings.ReplaceAll(value, "\\", "\\\\")
	value = strings.ReplaceAll(value, "\"", "\\\"")
	return key + "=\"" + value + "\""
}
