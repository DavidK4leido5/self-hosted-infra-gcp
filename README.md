# Shortener

A URL shortener built as a step-by-step, self-hosted infrastructure showcase.
The final system will run on GCP VMs with Terraform, Docker, Go, Envoy, and
Aiven PostgreSQL, without Kubernetes.

## Services

- `gateway`: public entry point, request routing, and authentication enforcement.
- `auth`: users, login, and sessions.
- `links`: link creation, listing, and redirects.

Only `links` exists so far. It stores links in PostgreSQL. The links API is not
authenticated yet and is for local development only.

## Run locally

Requirements: Go 1.22 or newer, Docker, and Git Bash.

1. Create your local environment file:

        cp .env.example .env

2. Start PostgreSQL:

        docker compose up -d db

3. Apply the database migration (only needed once per database):

        docker compose exec -T db psql -v ON_ERROR_STOP=1 -U shortener -d shortener < migrations/0001_create_links.sql

4. Load the environment and start the service:

        set -a
        source .env
        set +a
        go run ./cmd/links

The service listens on `http://127.0.0.1:8082`.

- `GET /healthz` returns `{"status":"ok"}`.
- `POST /api/links` with JSON `{"url":"https://example.com/"}` creates a link.
- `GET /{code}` redirects to the stored URL.

Stop the server with Ctrl+C. Stop PostgreSQL with `docker compose down`.
`docker compose down -v` also deletes the local database volume.