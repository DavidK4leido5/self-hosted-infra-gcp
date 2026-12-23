# Shortener

A URL shortener built as a self-hosted infrastructure showcase. On GCP, every
service runs in its own VM pool behind a self-hosted Envoy load balancer. A
custom controller watches the pools, autoscales them on host CPU at 60%, replaces
unhealthy VMs, and pushes endpoints to Envoy over xDS. There is no GCP managed
load balancer and no Kubernetes.

## GCP architecture

Terraform creates a VPC, a dedicated load balancer VM, a manager VM, and the IAM
and network plumbing. The controller on the manager creates and deletes the
worker VMs.

    client
      |
      | HTTPS 443 / HTTP 80 redirect
      v
    shortener-lb (Envoy, static external IP, e2-micro)
      |  public route -> gateway pool
      |  10.42.0.x:8080
      v
    gateway pool (controller-managed VMs, one gateway per VM)
      |
      | HTTP :10000 to the LB private IP
      v
    shortener-lb internal listener
      |-- /api/auth/, /internal/sessions/validate -> auth pool :8081
      |-- /api/links, GET /{code}                 -> links pool :8082

    shortener-manager (e2-medium)
      |-- controller: GCE VM lifecycle, health, CPU autoscaler
      |-- xDS/ADS server :18000, HTTP bootstrap/artifacts/SD :8080
      |-- Prometheus, Grafana, Alertmanager, alert-sink

    workers (no public IP) -- Cloud NAT --> Neon PostgreSQL (external)

- **gateway, auth, links pools**: each service has its own pool. Every worker VM
  runs exactly one service binary under systemd. Workers have no Docker and no
  public IP. Pools are labelled `shortener-managed=true` and
  `shortener-pool=<pool>` and tagged `shortener-worker`.
- **LB VM** (`shortener-lb`): Envoy terminates TLS with a Let's Encrypt
  certificate for `<lb-ip>.sslip.io`, redirects HTTP to HTTPS, sends public
  traffic only to the gateway pool, and exposes the private port 10000 listener
  used by gateway workers. Envoy admin is on 9901.
- **Manager VM** (`shortener-manager`): runs the controller as a systemd service
  and Prometheus, Grafana, Alertmanager, and alert-sink in Docker Compose. Its
  service account has `compute.instanceAdmin.v1`, `iam.serviceAccountUser`,
  and `compute.viewer`. The controller uses the manager's metadata token; no
  service-account JSON keys are stored.
- **Firewalls**: only the LB VM receives public 80/443. Worker ports 8080-8082
  accept traffic only from the LB and manager tags. The LB internal listener
  10000 accepts worker traffic. Manager 18000 accepts LB xDS; manager 8080 accepts
  workers (bootstrap/artifacts) and the LB (if needed). LB admin 9901 accepts the
  manager only. SSH is allowed to the LB and manager from the current admin IP.
- **Neon PostgreSQL** stays external and persists across deployments.

Pool sizes, ports, machine types, and policy live in
[`infra/gcp/pools.json`](infra/gcp/pools.json). The defaults are gateway 1-4,
auth 1-3, and links 1-4 `e2-small` workers. A minimum deployment is one LB, one
manager, and three workers.

See [infra/gcp/README.md](infra/gcp/README.md) for the detailed topology, IAM,
firewalls, and lifecycle. Test history is in
[docs/testing/TEST-LOG.md](docs/testing/TEST-LOG.md).

## Autoscaling and self-healing

Each service exposes whole-VM CPU utilization as
`shortener_host_cpu_utilization_percent{service="<pool>"}` from `/proc/stat`.
Prometheus discovers workers through the controller's
`/prometheus/targets?pool=<pool>` HTTP service discovery endpoint and scrapes
each VM's `/metrics`. The controller queries the pool average from Prometheus
every 10s:

- Scale up when average CPU is at or above **60%** for 3 consecutive samples,
  subject to the 30s cooldown and the pool maximum. The controller waits until
  every worker in the current desired capacity is ready before counting another
  scale-up, so a slow-booting VM does not cause a burst of extra workers.
- Scale down when average CPU is at or below **30%** for 6 consecutive samples,
  subject to the cooldown and the pool minimum.
- Scale-in removes the worker from xDS first, waits `drain_seconds` (10s), then
  deletes the VM. The controller keeps track of the desired count and creates
  replacements for missing workers.

Self-healing is independent of CPU. Every 2s the controller probes each
worker's `/readyz` and lists the labelled GCE instances. A failed probe removes
the endpoint from Envoy immediately. A worker that is unavailable beyond the
boot grace (300s) plus unhealthy grace (30s) is replaced. Envoy also runs its
own `/readyz` health checks (1s timeout, 2s interval, 2 failures to remove, 2
successes to restore). Scale-down and self-healing actions appear in the
controller journal.

## GCP lifecycle

GCP is kept torn down when not in use so trial credits are not burned by idle VMs.
Run these from Git Bash:

    bash infra/gcp/up.sh    # cold start includes building binaries and booting workers
    # use the https://<lb-ip>.sslip.io URL printed by the script
    bash infra/gcp/down.sh

`up.sh` applies Terraform (LB VM, manager VM, VPC, NAT, IAM), uploads the
committed repository at `HEAD`, builds the service and controller binaries on
the manager, starts the observability stack and controller, then obtains a
certificate and starts the LB Envoy. The controller creates the initial workers.
The script waits for all pools and public HTTPS health before printing the URL.

`down.sh` stops the controller, deletes controller-created worker VMs (by label
and name pattern), then runs `terraform destroy` for the LB VM, manager VM,
static IP, network, NAT, firewalls, and service accounts. The managed Neon
database, local credentials, SSH key, and Terraform state persist. The static IP
is released on down, so the URL changes on the next up.

Scripts use the DSN in `~/.config/shortener-gcp/db-url.txt` and the admin
password in `~/.config/shortener-gcp/admin.txt`. `up.sh` deploys git `HEAD`;
commit changes before deploying. See the infra README for prerequisites and the
SSH tunnel command for Grafana, Prometheus, Alertmanager, and Envoy admin.

## Services

- `gateway`: public entry point, routing, and authentication enforcement. It
  calls auth and links through the LB internal listener.
- `auth`: users, login, sessions, and internal session validation.
- `links`: creates and redirects short links.
- `controller`: GCE VM provider, pool reconciliation, CPU autoscaling,
  self-healing, xDS/ADS endpoint publishing, worker bootstrap/artifact server,
  Prometheus HTTP service discovery, and `/status`.
- `shortener-lb` Envoy VM: public TLS termination, HTTP redirect, private
  internal routing, dynamic EDS clusters for all three pools.

Known limits: one LB VM is a single point of failure, and one manager VM runs
the control plane and observability. A production HA design needs at least two
LB VMs with a failover address and a leader-elected controller; GCP VPCs do not
provide a built-in VRRP VIP. See the infra README for the full list.

## Local development stack

The Docker Compose stack is a local development harness for the application and
observability, not the production topology. It runs the services on one host
with a static local Envoy configuration, Docker DNS, and the local Postgres
container. It does not run the GCP controller or VM autoscaler.

Requirements: Docker Desktop, Git Bash, and Go 1.27 or newer for the admin
command and tests.

    cp .env.example .env
    docker compose up -d --build

Apply each migration once per database:

    docker compose exec -T db psql -v ON_ERROR_STOP=1 -U shortener -d shortener < migrations/0001_create_links.sql
    docker compose exec -T db psql -v ON_ERROR_STOP=1 -U shortener -d shortener < migrations/0002_create_auth.sql

Create the local admin user once:

    set -a
    source .env
    set +a
    ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD=local-admin-password go run ./cmd/adduser

Open http://127.0.0.1:8080 or use curl through the local Envoy listener.

Gateway routes:

- `GET /healthz` (liveness)
- `GET /readyz` (readiness; Envoy health checks use this)
- `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- `POST /api/links` (requires a valid session cookie)
- `GET /{code}` (public redirect)

Envoy admin is at http://127.0.0.1:9901. Scale local containers with Compose as
needed:

    docker compose up -d --scale gateway=2 --scale links=2

Stop the stack without deleting data:

    docker compose down

`docker compose down -v` also deletes the local database volume.

## Observability

Both the manager stack and the local Compose stack run Prometheus, Alertmanager,
Grafana, and a local webhook sink for alert notifications.

- Prometheus: http://127.0.0.1:9090 (on GCP, through the SSH tunnel)
- Grafana: http://127.0.0.1:3000 (login: `admin` / `local-grafana-password`)
  with the provisioned "Shortener overview" dashboard
- Alertmanager: http://127.0.0.1:9093
- Envoy admin: http://127.0.0.1:9901 (on GCP, forwarded to the LB private IP)
- Alert webhook sink: `docker compose -f compose.manager.yaml logs -f alert-sink`
  on the manager, or `docker compose logs -f alert-sink` locally

Each service exposes Prometheus metrics on `/metrics`. The public LB returns 404
for `/metrics`; Prometheus scrapes workers directly over the private network on
GCP or through Docker DNS locally. On GCP the dashboard also shows host CPU by
pool against the 60% scale-up target. The provisioned dashboard file is
`observability/grafana/dashboards/shortener.json`.

Alert rules live in `observability/prometheus/alerts.yml` and include
`TargetDown` for worker pools and Envoy, `GatewayHighErrorRate`,
`HighRequestLatency`, and `PoolCPUHigh`. The local thresholds are short so
alert drills finish quickly. Alertmanager sends firing and resolved
notifications to the local webhook sink.

On GCP, Prometheus targets are dynamic: the controller's HTTP service discovery
returns the current VMs for each pool, and Prometheus refreshes every 5 seconds.
The LB Envoy stats job scrapes the manager-only admin listener.

Reload Prometheus after editing rules:

    curl -X POST http://127.0.0.1:9090/-/reload

Reload Envoy after editing the local config:

    docker compose restart envoy

## Load tests

`loadtest/redirect.js` drives public redirects through Envoy with k6. Pass a
valid link code, and set `TARGET_URL` if the link does not target
`https://example.com/`:

    k6 run -e BASE_URL=https://<lb-ip>.sslip.io -e CODE=<code> -e MODE=constant -e RATE=10 -e DURATION=20s loadtest/redirect.js
    k6 run -e BASE_URL=https://<lb-ip>.sslip.io -e CODE=<code> -e MODE=ramp -e RAMP_TO=120 -e RAMP_UP=30s -e HOLD=45s -e RAMP_DOWN=20s loadtest/redirect.js

For the local stack, use `-e BASE_URL=http://127.0.0.1:8080`. The ramp scenario
starts at 5 requests/second, climbs to 120 requests/second, holds, and ramps
back to 5. During the ramp, watch the controller add gateway and links workers
when pool CPU reaches 60%, and remove them after CPU falls below 30%. Create a
link that 302s to `https://example.com/` before running the load test, and
warm the redirect path first.

## Fleet dashboard

`dashboard/` is a frontend-only control room for presenting the architecture
and autoscaling story. The deployed build is at
https://davidk4leido5.github.io/self-hosted-infra-gcp/. It shows the gateway, auth, and links pools, the
dedicated Envoy LB, the manager, and Neon; tracks host CPU against the 60%
target; and replays scale-up, scale-down, and self-heal events with logs and
metrics. It runs on a scripted three-minute mock by default, labelled
**Mock data**, and can also poll a snapshot API. It has no backend component and
is deployed to GitHub Pages by `.github/workflows/dashboard-pages.yml`.

    cd dashboard
    npm install
    npm run dev

See [dashboard/README.md](dashboard/README.md) for the current mock story,
snapshot contract, state previews, keyboard controls, and Pages setup.

## Graceful shutdown

The service processes already implement graceful shutdown: on SIGTERM or SIGINT,
gateway, auth, and links switch `/readyz` to 503, wait 7 seconds for Envoy
health checks to remove them, then stop the HTTP server. On GCP, systemd allows
30 seconds before killing a service, and the controller removes a scale-in
worker from xDS and waits 10 seconds before deleting the VM. The LB sends no new
requests to a removed endpoint, and GET retries prefer another healthy host.
POST requests are never retried.

## Failure behavior

- Gateway validates the session on every protected request and fails closed with
  503 when auth is unavailable. Public redirects do not require auth.
- Envoy health checks call `/readyz` every 2s. A host is removed after two
  failures and re-added after two successes. The LB has
  `ignore_health_on_host_removal: true` so an endpoint the controller removes
  from xDS is dropped immediately instead of waiting to fail health checks.
- Envoy retries GET requests on 5xx, reset, and connection failure, at most
  twice, preferring a different host than the one that just failed. POST
  requests such as login and link creation are never retried.
- Envoy's connect timeout is 0.25s, so a dead worker fails over quickly. The
  gateway keeps a 2s auth client timeout and a 5s upstream response-header
  timeout; link creation limits URL length to 2048 bytes and accepts only http
  or https targets.
- The controller treats a failed `/readyz` probe as an immediate endpoint
  removal, then waits for the boot and unhealthy grace periods before replacing
  the VM. A crashed service is normally restarted first by systemd.
- The worker metrics endpoint is reachable only over the private network and
  scraped by the manager's Prometheus. The public LB returns 404 for `/metrics`.

## Host development

The services can still run directly with Go in separate terminals. Load `.env`
first, then run `go run ./cmd/auth`, `go run ./cmd/links`, and
`go run ./cmd/gateway`. The gateway then uses
`AUTH_URL=http://127.0.0.1:8081` and `LINKS_URL=http://127.0.0.1:8082`.

Run the test suite from the repository root:

    go test ./...
