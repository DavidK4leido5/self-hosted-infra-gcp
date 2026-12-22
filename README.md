# Shortener

A URL shortener built as a step-by-step, self-hosted infrastructure showcase.
The final system will run on GCP VMs with Terraform, Docker, Go, Envoy, and
Aiven PostgreSQL, without Kubernetes.

## Services

- `gateway`: public entry point, routing, and authentication enforcement.
- `auth`: users, login, and sessions.
- `links`: creates and redirects short links.
- `envoy`: local edge load balancer. It sends public traffic to gateway and
  internal traffic from gateway to auth and links.

## Run the local stack

Requirements: Docker Desktop, Git Bash, and Go 1.22 or newer for the admin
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

- `GET /healthz`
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

## Host development

The services can still run directly with Go in separate terminals. Load `.env`
first, then run `go run ./cmd/auth`, `go run ./cmd/links`, and
`go run ./cmd/gateway`. The gateway then uses
`AUTH_URL=http://127.0.0.1:8081` and `LINKS_URL=http://127.0.0.1:8082`.
