# Shortener

A URL shortener built as a step-by-step, self-hosted infrastructure showcase.
The final system will run on GCP VMs with Terraform, Docker, Go, Envoy, and
Aiven PostgreSQL, without Kubernetes.

## Services

- `gateway`: public entry point, request routing, and authentication enforcement.
- `auth`: users, login, and sessions.
- `links`: link creation, listing, and redirects.

Only `links` exists so far. The other services are added as the build progresses.

## Run locally

The links service currently has one endpoint: `GET /healthz`.

    go run ./cmd/links

It listens on `127.0.0.1:8082` by default. Set `HOST` and `PORT` to change the
address, for example:

    HOST=0.0.0.0 PORT=9000 go run ./cmd/links

Done