# Test Log

Every test attempt is recorded here, including failures. A failed test stays in
this file. A retest gets a new ID and references the original test.

## T-001: links health endpoint over HTTP

- Date: 2026-12-22
- Stage: smoke
- Commit: 6845fba
- Environment: local, Git Bash on Windows
- Command: `curl -sS -i http://127.0.0.1:8082/healthz`
- Pass condition: HTTP 200, `Content-Type: application/json`, and body `{"status":"ok"}`.
- Result: PASS
- Evidence: [runs/T-001-curl-healthz.txt](runs/T-001-curl-healthz.txt)

## T-002: links health endpoint unit test

- Date: 2026-12-22
- Stage: unit
- Commit: 6845fba
- Environment: local, Git Bash on Windows
- Command: `go test -v ./...`
- Pass condition: `TestHealthz` passes; HTTP status 200 and JSON with `"status": "ok"`.
- Result: PASS
- Evidence: [runs/T-002-go-test.txt](runs/T-002-go-test.txt)

## T-003: create a link and follow its redirect against Postgres

- Date: 2026-12-22
- Stage: integration
- Commit: 2c25b96
- Environment: local, Git Bash on Windows, Docker PostgreSQL 17
- Commands:
  - `curl -sS -i -X POST http://127.0.0.1:8082/api/links -H 'Content-Type: application/json' -d '{"url":"https://example.com/"}'`
  - `curl -sS -i http://127.0.0.1:8082/<code>`
- Pass condition: `POST` returns 201 with a code; `GET /<code>` returns 302 with `Location: https://example.com/`; the row is present in `links`.
- Result: PASS
- Evidence: [runs/T-003-create-link.txt](runs/T-003-create-link.txt), [runs/T-003-redirect.txt](runs/T-003-redirect.txt), [runs/T-003-db-row.txt](runs/T-003-db-row.txt)

## T-004: links unit tests

- Date: 2026-12-22
- Stage: unit
- Commit: 2c25b96
- Environment: local, Git Bash on Windows
- Command: `go test -v ./...`
- Pass condition: `TestHealthz`, `TestCreateLink`, `TestCreateLinkRejectsInvalidURL`, `TestRedirect`, and `TestRedirectNotFound` pass.
- Result: PASS
- Evidence: [runs/T-004-go-test.txt](runs/T-004-go-test.txt)

## S-001: missing go.sum entry for puddle

- Date: 2026-12-22
- Stage: setup
- Command: `go run ./cmd/links`
- Error: `missing go.sum entry for module providing package github.com/jackc/puddle/v2`
- Cause: `pgxpool` imports `puddle/v2`; `go.sum` did not yet contain its checksum.
- Fix: `go get github.com/jackc/pgx/v5/pgxpool@v5.13.0`, then `go mod tidy`.
- Result: fixed; the server started normally on retry.

## T-005: auth login, session validation, and logout

- Date: 2026-12-22
- Stage: integration
- Commit: 6e1078a
- Environment: local, Git Bash on Windows, Docker PostgreSQL 17
- Commands: login, me, internal validate, logout, and me-after-logout against `http://127.0.0.1:8081`; the session cookie was kept in a cookie jar outside the repository.
- Pass condition: wrong password returns 401; valid login returns 200 and sets a session cookie; `GET /api/auth/me` and `GET /internal/sessions/validate` return 200 for that session; logout returns 204; a later `GET /api/auth/me` returns 401.
- Result: PASS
- Evidence: [runs/T-005-invalid-login.txt](runs/T-005-invalid-login.txt), [runs/T-005-login.txt](runs/T-005-login.txt), [runs/T-005-me.txt](runs/T-005-me.txt), [runs/T-005-validate.txt](runs/T-005-validate.txt), [runs/T-005-logout.txt](runs/T-005-logout.txt), [runs/T-005-me-after-logout.txt](runs/T-005-me-after-logout.txt)

## T-006: auth password hashing unit test

- Date: 2026-12-22
- Stage: unit
- Commit: 6e1078a
- Environment: local, Git Bash on Windows
- Command: `go test -v ./...`
- Pass condition: `TestHashAndVerifyPassword` passes, and the existing links tests still pass.
- Result: PASS
- Evidence: [runs/T-006-go-test.txt](runs/T-006-go-test.txt)

## T-007: gateway routing and authentication enforcement

- Date: 2026-12-22
- Stage: integration
- Commit: c25fa7b
- Environment: local, Git Bash on Windows, three Go services, Docker PostgreSQL 17
- Commands: unauthenticated create, login, current user, authenticated create, redirect, blocked internal route, logout, and create-after-logout through `http://127.0.0.1:8080`; the session cookie was kept in a cookie jar outside the repository.
- Pass condition: unauthenticated create with a spoofed `X-User-ID` returns 401; login returns 200; `GET /api/auth/me` returns 200; authenticated create returns 201; `GET /{code}` returns 302; `GET /internal/sessions/validate` returns 404 through the gateway; logout returns 204; create after logout returns 401.
- Result: PASS
- Evidence: [runs/T-007-unauth-create.txt](runs/T-007-unauth-create.txt), [runs/T-007-login.txt](runs/T-007-login.txt), [runs/T-007-me.txt](runs/T-007-me.txt), [runs/T-007-create-link.txt](runs/T-007-create-link.txt), [runs/T-007-redirect.txt](runs/T-007-redirect.txt), [runs/T-007-internal-blocked.txt](runs/T-007-internal-blocked.txt), [runs/T-007-logout.txt](runs/T-007-logout.txt), [runs/T-007-create-after-logout.txt](runs/T-007-create-after-logout.txt)

## T-008: gateway unit tests

- Date: 2026-12-22
- Stage: unit
- Commit: c25fa7b
- Environment: local, Git Bash on Windows
- Command: `go test -v ./...`
- Pass condition: all gateway tests pass, and the existing auth and links tests pass.
- Result: PASS
- Evidence: [runs/T-008-go-test.txt](runs/T-008-go-test.txt)


## T-009: containerized stack behind Envoy

- Date: 2026-12-22
- Stage: integration
- Commit: 23bd0e6
- Environment: local, Docker Desktop Linux containers, Git Bash on Windows
- Commands: `docker compose up -d --build`; health, login, create, and redirect through `http://127.0.0.1:8080`; Envoy admin `/ready`.
- Pass condition: all services start; `GET /healthz` returns 200; login returns 200; authenticated create returns 201; `GET /{code}` returns 302; Envoy `/ready` returns `LIVE`.
- Result: PASS
- Evidence: [runs/T-009-compose-ps.txt](runs/T-009-compose-ps.txt), [runs/T-009-envoy-ready.txt](runs/T-009-envoy-ready.txt), [runs/T-009-healthz.txt](runs/T-009-healthz.txt), [runs/T-009-login.txt](runs/T-009-login.txt), [runs/T-009-create-link.txt](runs/T-009-create-link.txt), [runs/T-009-redirect.txt](runs/T-009-redirect.txt)

## T-010: Envoy discovers scaled replicas

- Date: 2026-12-22
- Stage: integration
- Commit: 23bd0e6
- Environment: local, Docker Compose, Envoy 1.39
- Commands: `docker compose up -d --scale gateway=2 --scale links=2`; Envoy `/stats`; scale back to one each.
- Pass condition: two gateway containers and two links containers are running; Envoy reports `membership_healthy: 2` and `membership_total: 2` for both clusters; public `/healthz` still returns 200.
- Result: PASS
- Evidence: [runs/T-010-compose-ps.txt](runs/T-010-compose-ps.txt), [runs/T-010-envoy-stats.txt](runs/T-010-envoy-stats.txt), [runs/T-010-healthz.txt](runs/T-010-healthz.txt)


## T-011: observability integration, first attempt

- Date: 2026-12-22
- Stage: integration
- Commit: 660c3b2
- Environment: local, Docker Compose, Prometheus 3.17, Grafana 12.4, Envoy 1.39
- Commands: generated login/create/redirect traffic through Envoy; queried Prometheus targets and service metrics; loaded the provisioned Grafana dashboard; requested `GET /metrics` through the public Envoy listener.
- Pass condition: Prometheus discovers all four targets; service metrics are present after traffic; the Grafana dashboard is provisioned; `/metrics` is not reachable through the public Envoy listener (404).
- Result: FAIL
- Failure: `GET http://127.0.0.1:8080/metrics` returned HTTP 200 and exposed gateway metrics. The blocking `direct_response` route had been added to `envoy/envoy.yaml`, but the running Envoy had not been restarted after the config change, so it still used the old route table.
- Evidence: [runs/T-011-public-metrics-leak.txt](runs/T-011-public-metrics-leak.txt)
- Fix: restart Envoy after config edits; documented in README.
- Retest: T-014.

## T-012: metrics middleware unit tests

- Date: 2026-12-22
- Stage: unit
- Commit: 660c3b2
- Environment: local, Git Bash on Windows
- Command: `go test -v ./...`
- Pass condition: `TestMiddlewareRecordsRequests` and `TestMiddlewareSkipsHealthCheck` pass; the existing auth, gateway, and links tests still pass.
- Result: PASS
- Evidence: [runs/T-012-go-test.txt](runs/T-012-go-test.txt)

## T-013: alert firing and resolution during a links outage

- Date: 2026-12-22
- Stage: integration
- Commit: 660c3b2
- Environment: local, Docker Compose, Prometheus 3.17, Alertmanager 0.35.1, local webhook sink
- Commands: `docker compose stop links`; sent 30 requests to a known valid code through Envoy; waited for alerts; `docker compose start links`; sent 40 requests after recovery; waited for resolution.
- Pass condition: failing requests return 5xx; Envoy reports zero healthy links endpoints; alerts fire and are delivered to the webhook; after recovery requests return 302; all active alerts clear and resolved notifications are delivered.
- Result: PASS
- Observed: 30 x HTTP 503, then 40 x HTTP 302; Envoy `cluster.links.membership_healthy: 0`; GatewayHighErrorRate, TargetDown, and HighRequestLatency fired. HighRequestLatency also fired because the failing requests included 1s upstream timeouts. After recovery all three Prometheus alert rules were inactive and Alertmanager had no active alerts.
- Evidence: [runs/T-013-errors.txt](runs/T-013-errors.txt), [runs/T-013-recovery.txt](runs/T-013-recovery.txt), [runs/T-013-envoy-links-down.txt](runs/T-013-envoy-links-down.txt), [runs/T-013-alertmanager-summary.txt](runs/T-013-alertmanager-summary.txt), [runs/T-013-alertmanager-firing.json](runs/T-013-alertmanager-firing.json), [runs/T-013-alertmanager-resolved.json](runs/T-013-alertmanager-resolved.json), [runs/T-013-alert-sink-summary.txt](runs/T-013-alert-sink-summary.txt), [runs/T-013-alert-sink.log](runs/T-013-alert-sink.log), [runs/T-013-prometheus-rules-firing.json](runs/T-013-prometheus-rules-firing.json), [runs/T-013-prometheus-rules-resolved.json](runs/T-013-prometheus-rules-resolved.json)

## T-014: observability integration retest after metrics exposure fix

- Date: 2026-12-22
- Stage: integration
- Commit: 660c3b2
- Environment: local, Docker Compose, Prometheus 3.17, Grafana 12.4, Envoy 1.39
- Commands: restarted Envoy with the fixed config; generated login/create/redirect traffic; queried Prometheus targets, `up`, and service metrics; loaded the provisioned Grafana dashboard; requested `GET /metrics` through the public Envoy listener.
- Pass condition: four targets are up (gateway, auth, links, envoy); service request metrics are present after traffic; Grafana has the provisioned "Shortener overview" dashboard with six panels; public `GET /metrics` returns 404 while internal scraping continues to work.
- Result: PASS
- Evidence: [runs/T-014-prometheus-targets.txt](runs/T-014-prometheus-targets.txt), [runs/T-014-prometheus-up.txt](runs/T-014-prometheus-up.txt), [runs/T-014-prometheus-metrics.txt](runs/T-014-prometheus-metrics.txt), [runs/T-014-prometheus-ready.txt](runs/T-014-prometheus-ready.txt), [runs/T-014-grafana.txt](runs/T-014-grafana.txt), [runs/T-014-traffic.txt](runs/T-014-traffic.txt), [runs/T-014-public-metrics-blocked.txt](runs/T-014-public-metrics-blocked.txt)
