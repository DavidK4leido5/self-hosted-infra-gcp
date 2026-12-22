# Shortener

A URL shortener built as a step-by-step, self-hosted infrastructure showcase.
The final system will run on GCP VMs with Terraform, Docker, Go, Envoy, and
Aiven PostgreSQL, without Kubernetes.

## Services

- `gateway`: public entry point, routing, and authentication enforcement.
- `auth`: users, login, and sessions.
- `links`: creates and redirects short links.

All three services exist now. Locally they run as separate Go processes and
talk over HTTP. Aiven is not wired in yet.

## Local development

Requirements: Go 1.22 or newer, Docker, and Git Bash.

    cp .env.example .env
    docker compose up -d db

Apply each migration once per database:

    docker compose exec -T db psql -v ON_ERROR_STOP=1 -U shortener -d shortener < migrations/0001_create_links.sql
    docker compose exec -T db psql -v ON_ERROR_STOP=1 -U shortener -d shortener < migrations/0002_create_auth.sql

Load the local environment in each terminal:

    set -a
    source .env
    set +a

Create the local admin user once:

    ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD=local-admin-password go run ./cmd/adduser

Start each service in its own terminal:

    go run ./cmd/auth      # http://127.0.0.1:8081
    go run ./cmd/links     # http://127.0.0.1:8082
    go run ./cmd/gateway   # http://127.0.0.1:8080

The gateway defaults to `AUTH_URL=http://127.0.0.1:8081` and
`LINKS_URL=http://127.0.0.1:8082`. Override those environment variables if the
services run elsewhere.

## Gateway routes

- `GET /healthz`
- `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` -> auth
- `POST /api/links` -> links, requires a valid `session` cookie
- `GET /{code}` -> links, public redirect

The links and auth services still listen only on loopback. The gateway is the
intended public entry point. The admin password above is for local development
only.

Stop services with Ctrl+C. Stop PostgreSQL with `docker compose down`.
`docker compose down -v` also deletes the local database volume.