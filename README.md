# Shortener

A URL shortener built as a step-by-step, self-hosted infrastructure showcase.
The current deployment runs on two GCP VMs with Terraform, Docker, Go, Envoy,
and managed PostgreSQL (Neon in the current deployment), without Kubernetes.

## GCP lifecycle

GCP is kept torn down when not in use so trial credits are not burned by idle VMs.
Run these from Git Bash:

    bash infra/gcp/up.sh    # cold start took about 15 minutes in validation
    # use the https://<ip>.sslip.io URL printed by the script
    bash infra/gcp/down.sh

`up.sh` creates the VMs and static IP with Terraform, builds and starts the
Compose stack and autoscaler, obtains a Let's Encrypt certificate for the new
domain, and prints the URL. `down.sh` destroys the VMs, disks, VPC, firewall
rules, and static IP. The managed Neon database and local credentials persist
between runs, and so does `infra/gcp/terraform.tfstate`.

The static IP is released on down, so the URL changes on the next up. The
scripts use the DSN in `~/.config/shortener-gcp/db-url.txt` and the admin
password in `~/.config/shortener-gcp/admin.txt`.

See [infra/gcp/README.md](infra/gcp/README.md) for details and known limits. The
test history is in [docs/testing/TEST-LOG.md](docs/testing/TEST-LOG.md).

## Services

- `gateway`: public entry point, routing, and authentication enforcement.
- `auth`: users, login, and sessions.
- `links`: creates and redirects short links.
- `envoy`: local edge load balancer. It sends public traffic to gateway and
  internal traffic from gateway to auth and links.

## Run the local stack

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

Open http://127.0.0.1:8080 or use curl through the Envoy edge.

Gateway routes:

- `GET /healthz` (liveness)
- `GET /readyz` (readiness; Envoy health checks use this)
- `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- `POST /api/links` (requires a valid session cookie)
- `GET /{code}` (public redirect)

Envoy admin is at http://127.0.0.1:9901.

Scale gateway and links replicas with Compose:

    docker compose up -d --scale gateway=2 --scale links=2

Stop the stack without deleting data:

    docker compose down

`docker compose down -v` also deletes the local database volume.

## Observability

`docker compose up -d` also starts Prometheus, Alertmanager, Grafana, and a local
webhook sink for alert notifications.

- Prometheus: http://127.0.0.1:9090
- Grafana: http://127.0.0.1:3000 (local login: `admin` / `local-grafana-password`)
  with the provisioned "Shortener overview" dashboard.
- Alertmanager: http://127.0.0.1:9093
- Envoy admin: http://127.0.0.1:9901
- Alert webhook sink: `docker compose logs -f alert-sink`

Each service exposes Prometheus metrics on `/metrics` inside the Compose
network. Envoy blocks `/metrics` on the public listener. Prometheus discovers
gateway, auth, and links replicas through Docker DNS and scrapes Envoy through
its admin `/stats/prometheus` endpoint.

Alert rules live in `observability/prometheus/alerts.yml`. The local thresholds
are short so alert drills finish quickly; production thresholds will be tuned
separately. Alertmanager sends firing and resolved notifications to the local
webhook sink.

Reload Prometheus after editing rules:

    curl -X POST http://127.0.0.1:9090/-/reload

Reload Envoy after editing its config:

    docker compose restart envoy

## Load tests

`loadtest/redirect.js` drives public redirects through Envoy with k6. Pass a
valid link code, and set `TARGET_URL` if the link does not target
`https://example.com/`:

    k6 run -e CODE=<code> -e MODE=constant -e RATE=10 -e DURATION=20s loadtest/redirect.js
    k6 run -e CODE=<code> -e MODE=ramp -e RAMP_TO=120 -e RAMP_UP=30s -e HOLD=45s -e RAMP_DOWN=20s loadtest/redirect.js

The ramp scenario starts at 5 requests/second, climbs to 120 requests/second,
holds, and ramps back to 5. It is the load source for the autoscaling drill.

## Autoscaler

`cmd/autoscaler` reads the gateway and links request rates from Prometheus and
changes their replica counts through Compose. Build and run it from the project
root:

    go build -o bin/autoscaler.exe ./cmd/autoscaler
    ./bin/autoscaler.exe -interval 5s -cooldown 15s -target-rps 20 -min-replicas 1 -max-replicas 4

The local policy targets 20 requests/second per replica. It scales up when the
current replicas would need more than that, and scales down only when the
per-replica rate is below half the target and the cooldown has elapsed. It adds
at most two replicas or removes at most one per adjustment. At startup it reads
the actual replica counts from `docker compose ps` so manual scale changes do
not become stale Prometheus observations. The target is deliberately low so
the drill is visible on one laptop; it is not a production capacity number.

It also reconciles replicas: when the running container count for gateway or
links drops below the tracked replica count, the autoscaler calls Compose to
recreate the missing replica. This is what replaced a manually killed
container in the self-healing drill. Docker's restart policy does not restart
a container that was explicitly killed, so the controller does this work.

Stop the autoscaler before scaling replicas manually. Use `-run-for 3m` to stop
it automatically after a drill.

## Fleet dashboard

`dashboard/` is a frontend-only control room for demonstrating the autoscaler.
It runs on a scripted three-minute mock story by default, labelled **Mock
data**, and can also poll a snapshot API. It has no backend component and is
deployed to GitHub Pages by `.github/workflows/dashboard-pages.yml`.

    cd dashboard
    npm install
    npm run dev

Press `F` for presentation mode and `Esc` to leave. See
[dashboard/README.md](dashboard/README.md) for the snapshot contract, state
previews, keyboard controls, and Pages setup.

## Graceful shutdown

On SIGTERM or SIGINT, gateway, auth, and links switch `/readyz` to 503, wait 7
seconds for Envoy health checks to remove them from their clusters, then stop
the HTTP server gracefully. Compose allows 20 seconds before killing a
container. This is what makes scaling down without dropped requests possible.

## Failure behavior

- Gateway validates the session on every protected request and fails closed
  with 503 when auth is unavailable. Public redirects do not require auth.
- Envoy health checks call /readyz every 2s. A host is removed after two
  failures and readded after two successes.
- Envoy retries GET requests on 5xx, reset, and connection failure, at most
  twice, preferring a different host than the one that just failed. POST
  requests such as login and link creation are never retried.
- Envoy's connect timeout is 0.25s, so a dead local replica fails over quickly.
- The service and container timeouts remain short: the gateway has a 2s auth
  client timeout and a 5s upstream response-header timeout; link creation
  limits URL length to 2048 bytes and accepts only http or https targets.
- The local metrics endpoint is blocked at public Envoy; /metrics is reachable
  only inside the Compose network and is scraped directly by Prometheus.

## Host development

The services can still run directly with Go in separate terminals. Load `.env`
first, then run `go run ./cmd/auth`, `go run ./cmd/links`, and
`go run ./cmd/gateway`. The gateway then uses
`AUTH_URL=http://127.0.0.1:8081` and `LINKS_URL=http://127.0.0.1:8082`.
