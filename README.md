# Shortener

A URL shortener built as a step-by-step, self-hosted infrastructure showcase.
The final system will run on GCP VMs with Terraform, Docker, Go, Envoy, and
Aiven PostgreSQL, without Kubernetes.

## Services

- `gateway`: public entry point, routing, and authentication enforcement. Not built yet.
- `auth`: users, login, and sessions.
- `links`: creates and redirects short links.

`auth` and `links` exist so far. The gateway will connect them and enforce
authentication. The API is local-only until then.

## Local development

Requirements: Go 1.22 or newer, Docker, and Git Bash.

    cp .env.example .env
    docker compose up -d db

Apply each migration once per database:

    docker compose exec -T db psql -v ON_ERROR_STOP=1 -U shortener -d shortener < migrations/0001_create_links.sql
    docker compose exec -T db psql -v ON_ERROR_STOP=1 -U shortener -d shortener < migrations/0002_create_auth.sql

Load the local environment before running the services:

    set -a
    source .env
    set +a

### Links service

    go run ./cmd/links

Listens on `http://127.0.0.1:8082`.

- `GET /healthz`
- `POST /api/links` with JSON `{"url":"https://example.com/"}`
- `GET /{code}`

### Auth service

Create the local admin user once:

    ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD=local-admin-password go run ./cmd/adduser

Then start the service:

    go run ./cmd/auth

Listens on `http://127.0.0.1:8081`.

The admin password above is only for local development.

Stop the services with Ctrl+C. Stop PostgreSQL with `docker compose down`.
`docker compose down -v` also deletes the local database volume.