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


## T-015: k6 baseline redirect load, first attempt

- Date: 2026-12-22
- Stage: load
- Commit: 4298411
- Environment: local, Docker Compose behind Envoy, k6 2.4.0
- Command: `k6 run -e CODE=he43pqz2 -e MODE=constant -e RATE=10 -e DURATION=20s loadtest/redirect.js`
- Pass condition: 0% failed HTTP requests, p95 latency below 500ms, and both checks succeed (status 302 and expected Location).
- Result: FAIL
- Failure: the test link `he43pqz2` targeted `https://example.com/observability`, while the script expected `https://example.com/`. The "location is expected" check failed for all 201 requests. HTTP thresholds passed (0% failures, p95 13.13ms).
- Fix: rerun with a link whose target matches the expected URL, and made the expected target configurable with TARGET_URL.
- Retest: T-016.
- Evidence: [runs/T-015-k6-baseline.txt](runs/T-015-k6-baseline.txt)

## T-016: k6 baseline redirect load retest

- Date: 2026-12-22
- Stage: load
- Commit: 4298411
- Environment: local, Docker Compose behind Envoy, k6 2.4.0
- Command: `k6 run -e CODE=nugiq57e -e MODE=constant -e RATE=10 -e DURATION=20s loadtest/redirect.js`
- Pass condition: 0% failed HTTP requests, p95 latency below 500ms, and both checks succeed.
- Result: PASS
- Observed: 201 HTTP requests, 10.04 requests/second, 100% checks, 0% failures, p95 13.82ms.
- Evidence: [runs/T-016-k6-baseline-retest.txt](runs/T-016-k6-baseline-retest.txt)

## T-017: autoscaler and lifecycle unit tests

- Date: 2026-12-22
- Stage: unit
- Commit: e7fae38
- Environment: local, Git Bash on Windows
- Command: `go test -v ./...`
- Pass condition: all existing tests pass; `TestDesiredReplicas` passes; `TestReadyzReflectsDraining` passes.
- Result: PASS
- Evidence: [runs/T-017-go-test.txt](runs/T-017-go-test.txt)

## T-018: autoscaling drill, first attempt

- Date: 2026-12-22
- Stage: load
- Commit: 4298411
- Environment: local, Docker Compose, Prometheus, k6 ramp 5 to 120 requests/second
- Command: `./bin/autoscaler.exe -interval 5s -cooldown 15s -target-rps 20 -min-replicas 1 -max-replicas 4 -run-for 3m` with the ramp scenario from loadtest/redirect.js.
- Pass condition: replicas scale up under load and back down after it, with no failed HTTP requests (k6 threshold `http_req_failed rate<0.01`).
- Result: FAIL
- Observed: k6 failed 942 of 8489 requests (11.09%); both checks succeeded 88.90%; p95 latency 192.31ms; 35 iterations dropped. The autoscaler scaled gateway and links, but requested rates jumped 1 -> 2 -> 4 and back to 1 in both services.
- Failure: when scaling one service, the autoscaler rebuilt the Compose command using Prometheus-observed replica counts for both services. Prometheus discovery lagged Compose, so a stale count for the other service was passed back to Compose and reverted its recent scale-up (for example links 2 -> 1). Those unnecessary scale-downs produced 503 bursts. Scale-down also sent SIGTERM to replicas before Envoy had removed them.
- Fix: track the authoritative replica count in memory, initialize it from Compose at startup, and add a readiness drain before process shutdown.
- Retest: T-019 and T-020.
- Evidence: [runs/T-018-autoscaler.log](runs/T-018-autoscaler.log), [runs/T-018-k6-autoscale.txt](runs/T-018-k6-autoscale.txt), [runs/T-018-envoy-membership-timeline.txt](runs/T-018-envoy-membership-timeline.txt), [runs/T-018-compose-ps.txt](runs/T-018-compose-ps.txt), [runs/T-018-envoy-stats-final.txt](runs/T-018-envoy-stats-final.txt)

## T-019: autoscaling drill, second attempt

- Date: 2026-12-22
- Stage: load
- Commit: 4298411 plus the local in-memory replica-state patch
- Environment: local, Docker Compose, Prometheus, k6 ramp 5 to 120 requests/second
- Command: same autoscaler and k6 variables as T-018.
- Pass condition: same as T-018.
- Result: FAIL
- Observed: k6 failed 436 of 8513 requests (5.12%); both checks succeeded 94.87%; p95 latency 112.33ms; 11 iterations dropped. The run started from stale Prometheus replica observations (4 gateway / 3 links while Compose had 1 each), so the autoscaler spent the start of the ramp scaling down. Scale-down still dropped requests because readiness drain had not been added yet.
- Failure: autoscaler initialization relied on lagging Prometheus target counts; scale-down had no drain period.
- Fix: initialize replica counts from `docker compose ps`, add `/readyz` with a 7s drain before graceful HTTP shutdown, use /readyz for Envoy health checks, and raise the container stop grace period.
- Retest: T-020.
- Evidence: [runs/T-019-autoscaler.log](runs/T-019-autoscaler.log), [runs/T-019-k6-autoscale.txt](runs/T-019-k6-autoscale.txt), [runs/T-019-envoy-membership-timeline.txt](runs/T-019-envoy-membership-timeline.txt), [runs/T-019-compose-ps.txt](runs/T-019-compose-ps.txt), [runs/T-019-envoy-stats-final.txt](runs/T-019-envoy-stats-final.txt)

## T-020: autoscaling drill retest

- Date: 2026-12-22
- Stage: load
- Commit: e7fae38
- Environment: local, Docker Compose, Prometheus, k6 ramp 5 to 120 requests/second
- Command: same autoscaler and k6 variables as T-018 and T-019.
- Pass condition: replicas scale up under load and back to one after it; 0% failed HTTP requests; both checks succeed; final Envoy membership is one replica per service.
- Result: PASS
- Observed: 8524 requests, 100% checks, 0% failures, p95 32.84ms, 0 dropped iterations. Gateway and links scaled 1 -> 2 at 15:09:18, 2 -> 4 at 15:09:40, 4 -> 3 at 15:10:49, 3 -> 2 at 15:11:13, and 2 -> 1 at 15:11:37. Final Envoy membership was one healthy gateway and one healthy links replica.
- Evidence: [runs/T-020-autoscaler.log](runs/T-020-autoscaler.log), [runs/T-020-k6-autoscale.txt](runs/T-020-k6-autoscale.txt), [runs/T-020-envoy-membership-timeline.txt](runs/T-020-envoy-membership-timeline.txt), [runs/T-020-compose-ps.txt](runs/T-020-compose-ps.txt), [runs/T-020-envoy-stats-final.txt](runs/T-020-envoy-stats-final.txt)


## T-021: self-healing drill, first attempt

- Date: 2026-12-22
- Stage: resilience
- Commit: 3460998
- Environment: local, Docker Compose, two gateway and two links replicas, k6 constant 50 requests/second for 30s
- Commands: `docker compose up -d --no-recreate --scale gateway=2 --scale links=2 gateway links`; `docker kill gateway-2` at about 6s; `docker kill links-2` about 11s later; k6 redirect loop.
- Pass condition: 0% failed requests, thresholds pass, and both killed replicas are automatically replaced.
- Result: FAIL
- Observed: 1500 requests, 276 failed (18.39%), both checks succeeded 81.59%, p95 933.12ms. Docker reports the killed containers as Exited (137) with RestartCount 0; they were not restarted. Final Envoy membership was one gateway and one links replica.
- Failure: Docker Compose does not automatically restart a container that was killed with `docker kill`; no controller was reconciling missing replicas, and Envoy had no retry policy for transient connection failures.
- Fix: add GET-only Envoy retries with a previous-host predicate, then add replica reconciliation to the autoscaler.
- Retest: T-022 through T-024.
- Evidence: [runs/T-021-k6-selfheal.txt](runs/T-021-k6-selfheal.txt), [runs/T-021-membership-timeline.txt](runs/T-021-membership-timeline.txt), [runs/T-021-restarts-before.txt](runs/T-021-restarts-before.txt), [runs/T-021-restarts-after.txt](runs/T-021-restarts-after.txt), [runs/T-021-cluster-after.txt](runs/T-021-cluster-after.txt), [runs/T-021-compose-ps.txt](runs/T-021-compose-ps.txt)

## T-022: self-healing drill, second attempt

- Date: 2026-12-22
- Stage: resilience
- Commit: 3460998 plus uncommitted retry and reconciliation changes
- Environment: local, Docker Compose, autoscaler with min=max=2, k6 constant 30 requests/second for 50s
- Commands: scaled to two gateway and two links; started autoscaler; killed gateway-2 at about 6s and links-2 at about 24s.
- Pass condition: 0% failed requests, p95 below 500ms, both replicas recreated by the autoscaler.
- Result: FAIL
- Observed: 1501 requests, 134 failed (8.92%), p95 1.03s. Gateway kill was handled by public Envoy retries, but the links kill produced 503s from the gateway while internal Envoy retries overflowed. The links replica was eventually recreated. 61 gateway and 72 links upstream connection failures were recorded.
- Failure: retries did not exclude the failed host; the retry circuit/limit overflowed; the autoscaler only noticed links disappearance through lagging Prometheus data.
- Fix: previous-host retry predicate, higher retry limit, 0.25s connect timeout, and Compose running-count reconciliation.
- Retest: T-023 and T-024.
- Evidence: [runs/T-022-k6-selfheal.txt](runs/T-022-k6-selfheal.txt), [runs/T-022-autoscaler.log](runs/T-022-autoscaler.log), [runs/T-022-membership-timeline.txt](runs/T-022-membership-timeline.txt), [runs/T-022-state-after-kill-gateway.txt](runs/T-022-state-after-kill-gateway.txt), [runs/T-022-state-after-kill-links.txt](runs/T-022-state-after-kill-links.txt), [runs/T-022-cluster-final.txt](runs/T-022-cluster-final.txt)

## T-023: self-healing drill, third attempt

- Date: 2026-12-22
- Stage: resilience
- Commit: 3460998 plus uncommitted previous-host retry predicate and reconciliation changes
- Environment: local, Docker Compose, autoscaler with min=max=2, k6 constant 30 requests/second for 50s
- Commands: same kill sequence as T-022.
- Pass condition: 0% failed requests, p95 below 500ms, both replicas recreated quickly.
- Result: FAIL
- Observed: 1501 requests, 2 failed (0.13%), both checks succeeded 99.86%, p95 1.01s. Both replicas were recreated, but links-2 was still exited 18s after the kill; the autoscaler waited for Prometheus's observed replica count before reconciling. The latency threshold failed because retries waited for the old 1s connect timeout.
- Failure: health-check and Prometheus discovery lag kept dead capacity in rotation too long; 0.25s connect timeout and a larger retry allowance were not in place yet.
- Fix: lower connect timeout to 0.25s, raise Envoy retry limit, and reconcile from `docker compose ps` running counts on every tick.
- Retest: T-024.
- Evidence: [runs/T-023-k6-selfheal.txt](runs/T-023-k6-selfheal.txt), [runs/T-023-autoscaler.log](runs/T-023-autoscaler.log), [runs/T-023-membership-timeline.txt](runs/T-023-membership-timeline.txt), [runs/T-023-state-after-kill-gateway.txt](runs/T-023-state-after-kill-gateway.txt), [runs/T-023-state-after-kill-links.txt](runs/T-023-state-after-kill-links.txt)

## T-024: self-healing drill retest

- Date: 2026-12-22
- Stage: resilience
- Commit: b969c07
- Environment: local, Docker Compose, autoscaler with min=max=2, k6 constant 30 requests/second for 50s
- Commands: same kill sequence as T-022 through T-023.
- Pass condition: 0% failed requests, p95 below 500ms, both checks pass, both replicas recreated during the run, final membership two healthy replicas per service.
- Result: PASS
- Observed: 1501 requests, 0 failed, 100% checks, p95 282.68ms, max 417.87ms. gateway-2 was killed at 15:26:16 and recreated by 15:26:22. links-2 was killed at 15:26:37 and recreated by 15:26:44. The autoscaler logged "reconcile applied" for each. Final Envoy membership was two healthy gateway and two healthy links replicas.
- Evidence: [runs/T-024-k6-selfheal.txt](runs/T-024-k6-selfheal.txt), [runs/T-024-autoscaler.log](runs/T-024-autoscaler.log), [runs/T-024-membership-timeline.txt](runs/T-024-membership-timeline.txt), [runs/T-024-state-after-kill-gateway.txt](runs/T-024-state-after-kill-gateway.txt), [runs/T-024-state-after-kill-links.txt](runs/T-024-state-after-kill-links.txt), [runs/T-024-cluster-final.txt](runs/T-024-cluster-final.txt)

## T-025: auth outage fails closed

- Date: 2026-12-22
- Stage: fail-safe
- Commit: b969c07
- Environment: local, Docker Compose, two gateway and two links replicas
- Commands: login and save the cookie; `docker compose stop auth`; attempt link creation without a cookie and with the saved cookie; follow a public redirect; check the links row count before and after; `docker compose start auth`; retry creation with the same cookie.
- Pass condition: unauthenticated create returns 401; create with a valid session while auth is down returns 503 and does not insert a row; public redirect still returns 302; after auth returns, the same cookie works and creates a link.
- Result: PASS
- Observed: no-cookie create returned 401; cookie create returned 503 "authentication unavailable"; redirect returned 302; links count stayed 4; after auth restart the same cookie created code ut3ivf43 with 201 and links count became 5. Envoy's auth membership count still showed healthy 1 two seconds after stop because the health check had not aged out yet; the request path already failed closed.
- Evidence: [runs/T-025-login.txt](runs/T-025-login.txt), [runs/T-025-create-without-cookie.txt](runs/T-025-create-without-cookie.txt), [runs/T-025-create-with-cookie.txt](runs/T-025-create-with-cookie.txt), [runs/T-025-redirect.txt](runs/T-025-redirect.txt), [runs/T-025-link-count.txt](runs/T-025-link-count.txt), [runs/T-025-recovery.txt](runs/T-025-recovery.txt), [runs/T-025-envoy-auth-down.txt](runs/T-025-envoy-auth-down.txt)

## T-026: database outage and recovery

- Date: 2026-12-22
- Stage: fail-safe
- Commit: b969c07
- Environment: local, Docker Compose
- Commands: baseline redirect; `docker compose stop db`; redirect; login; gateway health; `docker compose start db`; wait for healthy; redirect and login again.
- Pass condition: requests that need the database fail with a 5xx while it is down without crashing the services; liveness stays 200; redirects and login recover after Postgres returns without restarting app containers.
- Result: PASS
- Observed: redirect returned 504 after Envoy's GET retry budget (about 13s); login returned 500 "could not log in"; gateway health returned 200. After Postgres restarted and became healthy, redirect returned 302 and login returned 200. The slow 504 is a known gap: per-request database deadlines should make it fail faster.
- Evidence: [runs/T-026-baseline.txt](runs/T-026-baseline.txt), [runs/T-026-redirect-db-down.txt](runs/T-026-redirect-db-down.txt), [runs/T-026-login-db-down.txt](runs/T-026-login-db-down.txt), [runs/T-026-healthz-db-down.txt](runs/T-026-healthz-db-down.txt), [runs/T-026-recovery.txt](runs/T-026-recovery.txt)

## T-027: final local unit test run

- Date: 2026-12-22
- Stage: unit
- Commit: b969c07
- Environment: local, Git Bash on Windows
- Command: `go test -v ./...`
- Pass condition: all packages pass after the failover, reconciliation, lifecycle, and metrics changes.
- Result: PASS
- Evidence: [runs/T-027-go-test.txt](runs/T-027-go-test.txt)


## T-028: GCP HTTPS smoke test, first attempt

- Date: 2026-12-22
- Stage: cloud smoke
- Commit: d2e77b1 (deployed application code at 070af8e)
- Environment: GCP asia-southeast1-b, edge VM Envoy with Let's Encrypt RSA cert, app VM Docker Compose, Neon PostgreSQL
- Domain: https://34.142.155.78.sslip.io
- Commands: HTTPS health; HTTP health; login; create link; follow redirect.
- Pass condition: valid TLS, HTTP-to-HTTPS redirect, login 200, create 201, redirect 302.
- Result: FAIL
- Observed: HTTPS health returned 200 with ssl_verify_result=0; HTTP returned 301 to HTTPS. Login returned 401 and link create returned 401 because the generated request body contained literal '+email+' and '+pw+' text from a scripting mistake. No application or deployment defect was found.
- Fix: generate the login JSON into a temporary file and send it with curl --data-binary @file.
- Retest: T-029.
- Evidence: [runs/T-028-healthz.txt](runs/T-028-healthz.txt), [runs/T-028-http-redirect.txt](runs/T-028-http-redirect.txt), [runs/T-028-login.txt](runs/T-028-login.txt), [runs/T-028-create-link.txt](runs/T-028-create-link.txt), [runs/T-028-redirect.txt](runs/T-028-redirect.txt)

## T-029: GCP HTTPS smoke test retest

- Date: 2026-12-22
- Stage: cloud smoke
- Commit: d2e77b1 (deployed application code at 070af8e)
- Environment: same as T-028
- Commands: same as T-028 with a correctly generated login payload.
- Pass condition: valid TLS, HTTP-to-HTTPS redirect, login 200, create 201, redirect 302.
- Result: PASS
- Observed: ssl_verify_result=0 and health 200 over HTTPS; HTTP 301 to https://34.142.155.78.sslip.io/healthz; admin login 200; create returned code xbwdsu3n with HTTP 201; HTTPS redirect returned 302 to https://example.com/. The admin password was generated for this deployment and is not stored in the repository.
- Evidence: [runs/T-029-healthz.txt](runs/T-029-healthz.txt), [runs/T-029-http-redirect.txt](runs/T-029-http-redirect.txt), [runs/T-029-login.txt](runs/T-029-login.txt), [runs/T-029-create-link.txt](runs/T-029-create-link.txt), [runs/T-029-redirect.txt](runs/T-029-redirect.txt)

## T-030: GCP HTTPS baseline load

- Date: 2026-12-22
- Stage: cloud load
- Commit: d2e77b1 (deployed application code at 070af8e)
- Environment: local k6 against the GCP HTTPS edge, single edge/app VM, autoscaler running with target 20 RPS and min 1 replica
- Command: `k6 run -e CODE=xbwdsu3n -e BASE_URL=https://34.142.155.78.sslip.io -e MODE=constant -e RATE=10 -e DURATION=20s loadtest/redirect.js`
- Pass condition: 0% failed requests, p95 below 500ms, both checks succeed.
- Result: PASS
- Observed: 201 requests, 10.02 requests/second, 0% failures, 100% checks, p95 81.69ms. Latency includes TLS termination at the edge, edge-to-app Envoy hop, and neondb round trips.
- Evidence: [runs/T-030-k6-gcp-baseline.txt](runs/T-030-k6-gcp-baseline.txt)

## T-031: GCP autoscaling ramp

- Date: 2026-12-22
- Stage: cloud load
- Commit: d2e77b1 (deployed application code at 070af8e)
- Environment: GCP edge and app VMs, app VM autoscaler systemd service, k6 from local
- Commands: `k6 run -e CODE=xbwdsu3n -e BASE_URL=https://34.142.155.78.sslip.io -e MODE=ramp -e RAMP_TO=120 -e RAMP_UP=30s -e HOLD=45s -e RAMP_DOWN=20s loadtest/redirect.js` with the systemd autoscaler using target 20 RPS per replica, min 1, max 4.
- Pass condition: 0% failed requests, p95 below 500ms, 100% checks, autoscaler scales replicas up and back down, final state one replica per service.
- Result: PASS
- Observed: 8524 requests, 0% failures, 100% checks, p95 75.58ms. Autoscaler log (UTC): gateway 1 -> 2 at 08:07:10, links 1 -> 3 at 08:07:18, gateway 2 -> 4 at 08:07:31, links 3 -> 4 at 08:07:38, then gateway/links 4 -> 3 at 08:08:53, 3 -> 2 at 08:09:25, and 2 -> 1 at 08:09:56. Final compose and Envoy membership show one gateway and one links replica.
- Evidence: [runs/T-031-k6-gcp-autoscale.txt](runs/T-031-k6-gcp-autoscale.txt), [runs/T-031-gcp-autoscaler.log](runs/T-031-gcp-autoscaler.log), [runs/T-031-gcp-final-state.txt](runs/T-031-gcp-final-state.txt)


## T-032: GCP up.sh, first runs

- Date: 2026-12-22
- Stage: cloud lifecycle
- Commits: 3431f7f, 36124db, 09b6c5b, 6270713
- Environment: GCP asia-southeast1-b, Terraform, Git Bash on Windows
- Goal: bring a torn-down deployment back with one script.
- Result: FAIL, fixed before retest
- Observed:
  1. The first run reached the app build, then the test harness killed the foreground command at 600s while the Go build was still running. The remote compose build kept running and the retry started a duplicate build that exited 1. Fixed by detaching the compose build on the VM and polling for its exit marker (36124db).
  2. The next run still raced the leftover build. Fixed by clearing any earlier compose build before starting the detached build (09b6c5b).
  3. Compose then built and started every container but returned exit 1. up.sh treated that as fatal before building the autoscaler or issuing TLS. The stack was healthy. Fixed by continuing to check app health and Envoy backend membership when compose returns nonzero (6270713).
- Retest: T-033.
- Evidence: [runs/T-032-up.txt](runs/T-032-up.txt) (contains all retries and the final successful run)

## T-033: GCP up.sh retest and live smoke

- Date: 2026-12-22
- Stage: cloud lifecycle
- Commit: 6270713
- Environment: same as T-032; Terraform reported no changes because the VMs from the first attempt were still up.
- Result: PASS
- Observed: compose exited 1 again but all containers were running; up.sh accepted the stack only after app health and auth, gateway, and links Envoy membership were all healthy. Autoscaler systemd service was installed and started. Let's Encrypt issued a certificate for 34.87.11.58.sslip.io. Edge Envoy validated and started. Public smoke: health 200, login 200, link create 201 (code 5n4w7273), redirect 302 to https://example.com/.
- Evidence: [runs/T-032-up.txt](runs/T-032-up.txt), [runs/T-033-live-smoke.txt](runs/T-033-live-smoke.txt)

## T-034: GCP down.sh teardown

- Date: 2026-12-22
- Stage: cloud lifecycle
- Commit: 6270713
- Command: `bash infra/gcp/down.sh`
- Pass condition: Terraform destroy completes; no instances, addresses, or disks remain; public endpoint unreachable; local state and Neon database kept.
- Result: PASS
- Observed: 8 resources destroyed. gcloud compute instances list, addresses list, and disks list returned empty. https://34.87.11.58.sslip.io/healthz returned HTTP 000. Terraform state, local credentials, SSH keys, and the Neon database were kept.
- Evidence: [runs/T-034-down.txt](runs/T-034-down.txt)


## T-035: GCP up.sh cold start from fully destroyed state

- Date: 2026-12-22
- Stage: cloud lifecycle
- Commit: 6270713
- Environment: GCP asia-southeast1-b, Git Bash on Windows, fully destroyed after T-034
- Command: `bash infra/gcp/up.sh`
- Pass condition: Terraform creates all resources, app stack and autoscaler start, certificate is issued for the new edge IP, public HTTPS health and the login/create/redirect flow pass.
- Result: PASS
- Observed: Terraform created 8 resources. The script waited for Docker bootstrap on both VMs, built and started the stack, installed the autoscaler systemd service, and verified app health and all three Envoy backends. Let's Encrypt issued a certificate for the new edge IP, 34.142.155.78, and edge Envoy validated and started. Public smoke: health 200, login 200, link create 201 (code 7j4hm4en), redirect 302 to https://example.com/. The cold start took about 15 minutes, mostly the first Docker image build on the e2-medium VM.
- Evidence: [runs/T-035-up-cold.txt](runs/T-035-up-cold.txt), [runs/T-035-live-smoke.txt](runs/T-035-live-smoke.txt)

## T-036: GCP final down.sh teardown

- Date: 2026-12-22
- Stage: cloud lifecycle
- Commit: 6270713
- Command: `bash infra/gcp/down.sh`
- Pass condition: Terraform destroy completes; no GCP billable compute resources remain; public endpoint unreachable.
- Result: PASS
- Observed: 8 resources destroyed. gcloud compute instances list, addresses list, and disks list returned empty. The public URL returned HTTP 000. Terraform state, local credentials, SSH keys, and the Neon database were kept. The deployment is left torn down.
- Evidence: [runs/T-036-down.txt](runs/T-036-down.txt), [runs/T-036-resources-after.txt](runs/T-036-resources-after.txt)


## T-037: Per-pool controller, xDS, and local integration checks

- Date: 2026-12-23
- Stage: controller unit/integration and local Envoy/xDS validation
- Commits: 33223e7, 9223125, 4c3c636
- Commands: `go test ./...`, `go vet ./...`, `terraform -chdir=infra/gcp validate`, `terraform fmt -check -recursive infra/gcp`, `bash -n infra/gcp/{up,down,startup}.sh`, `promtool check config`, Envoy v1.39.6 `--mode validate` with the rendered LB config, and a Docker-network integration run with Envoy 1.39.6 and a test xDS server using the new `internal/xds` package.
- Pass condition: all Go tests pass; configs validate; Envoy accepts static listeners plus ADS/EDS clusters; endpoint changes take effect without an Envoy reload; the LB config enforces TLS, redirect, public /metrics 404, and internal auth/links routing.
- Result: PASS
- Observed:
  - Go tests pass for every package. New tests cover autoscaling hysteresis, cooldown, the ready-capacity guard, worker/service bootstrap scripts, GCE create payload, fake-provider reconcile and self-heal, xDS snapshots, host CPU parsing/collector math, and the controller HTTP API. `go vet ./...` reports no findings.
  - Envoy validation accepted the rendered three-listener/four-cluster config. In the local xDS run, two gateway backends round-robined; removing one endpoint from the snapshot made Envoy drop it immediately once `ignore_health_on_host_removal: true` was set. Before that setting, the removed host stayed as `pending_dynamic_removal` and kept receiving traffic.
  - The real rendered LB config served HTTPS /probe, returned 404 for /metrics, routed private :10000 /api/auth/me to auth and /abc to links, and sent HTTP :80 to a 301 redirect. Promtool reported 1 rule file and 4 rules valid. Terraform validate and shell syntax checks pass.
- Evidence: [runs/T-037-local-integration.txt](runs/T-037-local-integration.txt)

## T-038: GCP cold start, live traffic, metrics, and self-heal

- Date: 2026-12-23
- Stage: cloud lifecycle plus live verification
- Commits: 33223e7, 9223125, 4c3c636
- Environment: GCP asia-southeast1-b, Git Bash on Windows, DMZ-free self-hosted Envoy LB VM, manager VM, controller-created gateway/auth/links worker VMs, Neon PostgreSQL external.
- Commands: `bash infra/gcp/up.sh`, public curl/Node fetch smoke, SSH reads of controller `/status`, LB admin stats, Prometheus targets/query, Grafana search, public port-block probes, and `gcloud compute instances delete` on a links worker.
- Pass condition: up.sh completes from a previous partial state; all three pools become ready and appear in Envoy; public smoke works through TLS; Prometheus scrapes every pool and Envoy; self-heal replaces a deleted worker; public ports other than LB 80/443 are unreachable.
- Result: PASS
- Observed:
  - First up attempt: Terraform created 20 resources, manager/LB bootstrapped, binaries built, and the controller started. Worker create failed with Compute Engine HTTP 400: `resource.disks[0].initializeParams.diskType: 'pd-standard'. The URL is malformed.` Fixed in 9223125 by omitting the optional `diskType` (the default applies) and adding a 10s create-failure backoff plus a payload regression test. The controller was stopped and the run cancelled.
  - Retry: Terraform applied 0 changes; controller logs show pools initialized at desired=1 and workers `shortener-gateway-1d4fe8`, `shortener-auth-26213d`, `shortener-links-649636` created at 13:34:52-54 UTC, all ready by 13:35:40. Let's Encrypt issued a certificate for `136.85.103.35.sslip.io`; LB Envoy validated and started; EDS membership and public `/healthz` passed. up.sh exited 0.
  - Live state: controller `ready=true`, `xds_ok=true`, target CPU 60. Envoy `membership_healthy` was 1 for gateway, auth, and links. Prometheus had four active up targets (gateway/auth/links workers plus Envoy) and 3 host CPU series. Grafana returned the provisioned `Shortener overview` dashboard.
  - Live smoke: `GET /healthz` 200 `{"status":"ok"}`; public `/metrics` 404; unauthenticated `POST /api/links` 401; admin login 200 with a session cookie; `GET /api/auth/me` 200; `POST /api/links` 201 with code `citgmd7m`; `GET /citgmd7m` 302 to `https://example.com/`; `GET /` 404.
  - Self-heal: deleting the only links worker (`shortener-links-649636`) was followed by creation of `shortener-links-042099` in the same controller pass. It reached PROVISIONING/STAGING/RUNNING and passed `/readyz` about 52s later; redirects returned 503 during the one-worker gap and 302 afterward. Envoy membership returned to 1 and xDS republished version 6. This gap is expected with `min=1`; HA needs `min>=2`.
  - Public `136.85.103.35:10000`, `136.85.103.35:9901`, and manager `35.240.199.27:8080` all timed out from the internet. Only the LB and manager had external IPs; workers had private IPs only.
  - Autoscaling note: a public k6 ramp to 800 rps was attempted for a live 60%-CPU scale check. Worker CPU reached only about 22% before HTTP connections timed out and the run was aborted; no 60% scale event was observed live. The policy, loop, and CPU telemetry are covered by unit/fake-provider tests and the live Prometheus CPU series. A longer or higher-throughput load source should be used for a production sizing exercise.
- Evidence: [runs/T-038-gcp-up.txt](runs/T-038-gcp-up.txt), [runs/T-038-live-smoke.txt](runs/T-038-live-smoke.txt), [runs/T-038-live-observability.txt](runs/T-038-live-observability.txt), [runs/T-038-live-selfheal.txt](runs/T-038-live-selfheal.txt)

## T-039: GCP teardown and zero-resource check

- Date: 2026-12-23
- Stage: cloud lifecycle teardown
- Commit: 4c3c636
- Command: `bash infra/gcp/down.sh`
- Pass condition: controller stopped, labelled workers deleted, Terraform destroy completes, and no billable GCP compute resources remain.
- Result: PASS after a Windows CRLF fix
- Observed:
  - First run stopped the controller but failed while deleting the second worker: gcloud output on Windows ended names with CR, so `gcloud compute instances delete` received a name with a control character. Fixed in 4c3c636 by stripping CR from instance names and list output.
  - Retry deleted the remaining gateway and links workers, then Terraform destroyed 20 resources (LB VM, manager VM, static IP, VPC, subnet, router, NAT, firewalls, service accounts, IAM bindings). Exit 0.
  - Post-check: instance, address, disk, router, and custom service-account lists empty; networks and firewall rules contain only the default project entries; `terraform state list` empty; public `/healthz` timed out. Terraform state, local credentials, SSH key, and Neon data remain.
- Evidence: [runs/T-039-down.txt](runs/T-039-down.txt), [runs/T-039-resources-after.txt](runs/T-039-resources-after.txt)


## T-040: Dashboard Pages deployment for the pool story

- Date: 2026-12-23
- Stage: dashboard build and GitHub Pages deployment
- Commit: c68819c
- Workflow: Deploy dashboard to GitHub Pages, run 51348873510
- Commands: `npm.cmd run build` locally; Playwright against the built preview and the live Pages URL; `gh run watch 51348873510 --exit-status`.
- Pass condition: build and deploy succeed; the live page shows the pool/controller architecture with no console errors or legacy fleet copy.
- Result: PASS
- Observed:
  - Local build (tsc + Vite) passed; `git diff --check -- dashboard` clean. Local Playwright at 1440x900 showed the three service pools, dedicated LB and manager architecture, host CPU against the 60% target, and pool scale-up events. At ~50s the mock had 4 running workers of 11, Gateway and Links scaling, 7 events eventually, with no console issues. The route and screenshots were reviewed.
  - GitHub Actions build and deploy jobs succeeded for c68819c. Live `https://davidk4leido5.github.io/self-hosted-infra-gcp/` returned HTTP 200 and rendered "Service pools", "Edge LB VM", "Manager VM", "Neon Postgres", "Mock data", and "target 60%" with no old single-fleet/cache copy and no console errors. The live 1440px screenshot was inspected.
- Evidence: https://github.com/DavidK4leido5/self-hosted-infra-gcp/actions/runs/51348873510

## T-041: Anycast ingress, gateway sidecar, and local integration checks

- Date: 2026-12-24
- Stage: controller/xDS unit tests and local Envoy integration
- Commit: c5014fb
- Commands: `go test ./...`, `go vet ./...`, `gofmt -l cmd internal`, `terraform fmt -check -recursive infra/gcp`, `terraform validate`, `bash -n infra/gcp/{up,down,startup}.sh`, `docker compose -f compose.manager.yaml config --quiet`, `promtool check config`, Envoy v1.39.6 `--mode validate` for the rendered ingress and gateway-sidecar configs, `npm.cmd run build` in `dashboard/`, and a local Docker integration with the multi-view xDS server.
- Pass condition: all static checks pass; Envoy accepts both new configs; ingress sees gateway endpoints only; gateway sidecar sees auth/links only; xDS updates rebalance traffic without reloads; gateway readiness depends on its sidecar; installed dashboard builds.
- Result: PASS
- Observed:
  - Go tests cover xDS view isolation and independent snapshots, gateway-sidecar bootstrap (localhost auth/links URLs, Docker setup, xDS host), worker pool tags, and gateway readiness dependency. Terraform, shell, Compose, Prometheus (1 rule file, 4 rules), and Envoy validation pass. Dashboard build passes; the owner's Playwright check at 1440px found the anycast topology, fixed ingress strip, e2-standard-2 workers, sidecar logs, self-heal, responsive views, and all states with no console errors.
  - Local Docker run with the actual ingress config, sidecar config, echo backends, and a local gateway: HTTPS /healthz round-robined two gateways and moved all traffic to the remaining gateway after an xDS update; /metrics was 404; HTTP :80 returned 301. Ingress config dump had only gateway and xds_cluster. Sidecar routed auth to auth-a, then alternated auth-a/auth-b after auth-b was added; links went from links-a to links-b only after links-a was removed; sidecar config dump had only auth, links, and xds_cluster.
  - Gateway /readyz was 200 with its sidecar, 503 {"status":"not_ready"} after stopping the sidecar, and 200 again after restart. Requests through the gateway and sidecar reached auth and links.
- Evidence: [runs/T-041-local-integration.txt](runs/T-041-local-integration.txt)

## T-042: GCP anycast cold start and live verification

- Date: 2026-12-24
- Stage: cloud lifecycle plus live traffic and ingress failover
- Commit: c5014fb
- Environment: GCP asia-southeast1, GCP external passthrough NLB anycast IP 34.87.87.229, two private ingress Envoy VMs in zones b/c, manager e2-medium, gateway/auth/links e2-standard-2 workers, Neon external.
- Commands: `bash infra/gcp/up.sh`, public curl smoke, gcloud forwarding-rules/backend-services/instances queries, manager SSH queries to controller /status, Prometheus targets, ingress Envoy admin, and a stop/start of shortener-ingress-1.
- Pass condition: up.sh succeeds; NLB owns one IP with TCP 80/443 forwarding rules; both ingress VMs are healthy; the minimum six VMs are up; public HTTPS smoke works through anycast; gateway localhost sidecar carries auth/links traffic; ingress sees only gateway; failover keeps public traffic working; metrics and blocking checks pass.
- Result: PASS
- Observed:
  - up.sh exited 0 after about 10 minutes and Terraform added 29 resources. The six VMs were one manager and two ingress VMs on e2-medium (ingress across asia-southeast1-b/c, private only), plus three e2-standard-2 workers in asia-southeast1-b.
  - NLB: `shortener-nlb-http` (TCP 80) and `shortener-nlb-https` (TCP 443) shared IP 34.87.87.229; the EXTERNAL TCP backend service used two zonal unmanaged groups and a regional TCP:80 health check. Both ingress VMs were HEALTHY for both rules.
  - Public smoke at https://34.87.87.229.sslip.io with a valid Let's Encrypt cert: /healthz 200; /metrics 404; HTTP :80 -> 301; unauthenticated POST /api/links 401; admin login 200; /api/auth/me 200; POST /api/links 201 (code d4auohzk); GET /d4auohzk 302 to https://example.com/.
  - Controller status ready=true, xds_ok=true, and gateway/auth/links each desired=1 ready=1. Manager-to-gateway /readyz returned 200. The gateway serial log showed AUTH_URL/LINKS_URL at 127.0.0.1:10000 and sidecar_ready_check=true. Both ingress admins reported cluster.gateway.membership_healthy 1 only (plus xds_cluster); they had no auth/links clusters. Prometheus showed all five targets up (three workers plus both ingress Envoy admins).
  - Failover: after stopping shortener-ingress-1, the backend service reported only ingress-2 healthy for both forwarding rules; six consecutive public HTTPS health probes returned 200; ingress-2 still had healthy gateway membership. After starting ingress-1, both ingress VMs were HEALTHY for both rules again after about 30s and public health stayed 200.
  - Blocked ports: anycast :10000 and :9901, and manager :8080 all timed out. Ingress SSH was reachable only through the manager jump.
- Evidence: [runs/T-042-anycast-live-verification.txt](runs/T-042-anycast-live-verification.txt)

## T-043: GCP anycast teardown and zero-resource check

- Date: 2026-12-24
- Stage: cloud lifecycle teardown
- Commit: c5014fb
- Command: `bash infra/gcp/down.sh`
- Pass condition: controller stopped, workers deleted, Terraform destroy completes, and no billable GCP compute resources remain.
- Result: PASS
- Observed: down.sh exited 0. It stopped the controller, deleted the 3 controller-created workers, and Terraform destroyed 29 resources (NLB forwarding rules, backend service, health check, anycast address, ingress VMs and instance groups, manager VM, VPC, subnet, router, NAT, firewalls, service accounts/IAM). Instances, disks, addresses, routers, forwarding rules, and backend services are empty; networks/firewalls contain only project defaults; only the default compute service account remains; `terraform state list` is empty; the public URL timed out. Terraform state, local credentials, SSH key, and Neon data remain.
- Evidence: [runs/T-043-anycast-down.txt](runs/T-043-anycast-down.txt)

## T-044: Dashboard Pages deployment for the anycast architecture

- Date: 2026-12-24
- Stage: dashboard Pages deployment
- Commit: cb38967
- Workflow: Deploy dashboard to GitHub Pages, run 51477180425 (push to main)
- Commands: `gh run watch 51477180425 --exit-status`; Playwright Chromium against the live Pages URL at 1440x900.
- Pass condition: workflow build and deploy succeed; live page shows the anycast NLB, fixed ingress pair, gateway sidecars, e2-standard-2 workers, and no legacy Edge LB/e2-small copy or console errors.
- Result: PASS
- Observed: build job 22s and deploy job 9s both succeeded (only a Node 20 deprecation annotation on third-party actions). Live URL returned HTTP 200. Playwright confirmed Anycast NLB, Ingress Envoy pool, gateway sidecar, and e2-standard-2 text; no "Edge LB VM" or "e2-small"; zero console or page errors. The page showed 3 of 11 workers, 3 fixed infra VMs, target 60% CPU, and the anycast ingress title.
- Evidence: https://github.com/DavidK4leido5/self-hosted-infra-gcp/actions/runs/51477180425 ; https://davidk4leido5.github.io/self-hosted-infra-gcp/

## T-045: Live snapshot API and inter-service HTTP dashboard

- Date: 2026-12-24
- Stage: live dashboard and snapshot verification
- Commit: 26886cf
- Commands: `bash infra/gcp/up.sh`; curl `GET`/`OPTIONS` on `https://136.85.103.35.sslip.io/dashboard/snapshot` with Origin `https://davidk4leido5.github.io`; `gh variable set API_URL` / `DATA_SOURCE=api`; `gh workflow run dashboard-pages.yml` (run 51482275235); Playwright Chromium against the live Pages URL.
- Pass condition: the public snapshot is reachable through the ingress, CORS-enabled, and read-only; the Pages build uses the live API source; the dashboard shows the HTTP edge graph with all three edges populated and no console errors.
- Result: PASS
- Observed: up.sh exited 0 (30 Terraform resources). Snapshot returned 200 with `access-control-allow-origin: *`, `cache-control: no-store`, JSON with pools, vms, 151-point history, events, logs and three ordered httpEdges; OPTIONS returned 204. After smoke traffic the latest edges were ingress-gateway 0.15 rps / 4.9 ms, gateway-auth 0.03 rps / 424.6 ms, gateway-links 0.10 rps / 13.0 ms. Repository variables are API_URL=https://136.85.103.35.sslip.io/dashboard/snapshot and DATA_SOURCE=api. Workflow 51482275235 succeeded; Playwright showed API source, Live connection, no Mock data, all three HTTP edge cards, and zero console/page errors.
- Evidence: [runs/T-045-live-dashboard.txt](runs/T-045-live-dashboard.txt); https://github.com/DavidK4leido5/self-hosted-infra-gcp/actions/runs/51482275235

## T-046: k6 autoscaling test for gateway, auth, and links

- Date: 2026-12-24
- Stage: live k6 autoscaling and graph-based report
- Commit: 26886cf
- Commands: `k6 run loadtest/autoscale.js` (mixed public redirect/login; targeted redirect-only gateway and login phases), `k6 run loadtest/redirect.js` from a temporary VPC e2-medium load generator for direct links, and a manager k6 top-up; `gcloud compute operations describe` for the GCE insert error; controller `/status` and `/dashboard/snapshot`; `gcloud compute regions describe`; controller journal; `bash infra/gcp/up.sh` was already up.
- Pass condition: k6 drives one or more pools above the 60% CPU target for at least the scale-up sample window; each of gateway, auth and links completes a scale-up and scale-down; the dashboard graphs and events explain the sequence; constraints and cleanup are recorded.
- Result: PASS, with caveats: the project quota limited tests to one extra e2-standard-2 at a time, and links required a temporary test-only pgxpool setting to reach the CPU target.
- Observed:
  - Gateway: 1,500 rps public redirects, 236,638 requests, 0 failures, p95 102 ms; CPU 67.5%; Scale up Gateway 1 -> 2 at 09:46:37; new worker became healthy after 100 s and pool CPU fell to 37%; Scale down 2 -> 1 at 0.6% CPU after load. HTTP edges showed 1,499 rps / 50 ms / 0.00% on ingress-gateway and gateway-links.
  - Auth: 8 login/s plus 600 redirects/s; auth CPU 100%; Scale up Auth 1 -> 2; two workers still at 68.2% requested Auth 2 -> 3; GCE denied the insert with 403 QUOTA_EXCEEDED (CPUS_ALL_REGIONS limit 12). The run was stopped at 1m53s and the controller restarted; post-restart Scale down Auth 2 -> 1 at 0.1% CPU. Gateway->auth edge showed 9,291 ms p95 and 35.58% errors at the snapshot while ingress was 5 ms and 0.53%.
  - Links: default pool (4 connections) at 1,426.6 rps had p95 1.04 s and only 26-30% CPU, no scale. With test-only `pool_max_conns=16`, a dedicated loadgen k6 run reached 4,343.6 rps avg (412,659 requests, 0 failures, p95 82 ms) plus a 1,100 rps top-up; links CPU peaked 65.2%, Scale up Links 1 -> 2 at 10:16:52, Scale down 2 -> 1 at 0.4% afterwards. The pool setting was restored and the links worker restarted.
  - First mixed run: 2,500 redirect/s + 20 login/s target produced 1,724.6 rps avg, 0.96% failed requests, 3,391 failed login checks and 89,414 dropped iterations; gateway scaled, auth inserts were quota-blocked. Cloud Quotas preferences for 32 CPUs and 16 instances were granted only 12 and 8. This is why the successful phases were sequential.
  - Quota baseline: 9 CPU quota units and 6 instances; only one extra e2-standard-2 fits (maxima 4/3/4 need 25 CPU units and 14 instances).
  - Cleanup: temporary loadgen VM deleted; temporary firewall/metadata removed; links pool setting restored; controller restarted; no temp resources remain. Stack left UP at 6 VMs, all pools desired=1 healthy; region quotas CPUS 9/32, INSTANCES 6/8. Dashboard API_URL remains set to the current snapshot. Teardown: `bash infra/gcp/down.sh`.
- Evidence: [runs/T-046-autoscale-report.md](runs/T-046-autoscale-report.md), [runs/T-046-quota-and-cleanup.txt](runs/T-046-quota-and-cleanup.txt), [runs/T-046-graph-excerpts.txt](runs/T-046-graph-excerpts.txt), k6 logs and screenshots in `runs/T-046-*`.

## T-047: k6 self-heal test for the links pool

- Date: 2026-12-24
- Stage: live k6 self-heal, worker replacement, and dashboard event verification
- Commit: working tree (loadtest/run.sh and docs)
- Command: `bash loadtest/run.sh selfheal`
- Pass condition: at 50 redirects/s, deleting the single RUNNING links worker produces a non-302 (503) and then a 302 again; a new links worker is RUNNING; the snapshot self-heal event count rises; k6 and gcloud exit 0.
- Result: PASS
- Observed:
  - Launcher: baseline self-heal events=1; deleted shortener-links-25936c (asia-southeast1-b) 8s after k6 started; first non-302 was HTTP 503 at 10:50:54, 5s after the delete request; 302 returned at 10:52:29, 100s after the delete request (observed outage 95s); new worker shortener-links-39e2e2 was RUNNING and healthy; snapshot self-heal events 1 -> 2.
  - Snapshot self-heal event: action self-heal, service links, vmName shortener-links-25936c, replacement shortener-links-39e2e2, durationSec 43, reason "Observed worker replacement: shortener-links-25936c replaced by shortener-links-39e2e2 at desired 1 (CPU 0.0%, target 60%)". Desired links stayed 1; the dashboard running-workers chart stepped 1 -> 0 -> 1 with no scale event.
  - k6 (50 redirects/s constant, 110s, --no-thresholds): 5,501 requests / 5,501 iterations at 49.98/s; 706 got 302 and 4,795 failed (http_req_failed 87.16%); checks 1,412 of 11,002 succeeded (12.83%), 9,590 failed (87.16%); avg 95.81ms, p95 127.73ms, p99 137.89ms; k6 exit 0 because thresholds were disabled. This failure rate is expected: the only links worker is deleted on purpose, so redirects get 503 until the controller replaces it. Not zero downtime.
  - Dashboard: 5m window; Pool events row at 10:51:46 (Links, Self-heal, 43s to healthy); Ingress -> Gateway and Gateway -> Links error rates 93.90% / 93.95% with 33.1 req/s and p95 5ms at snapshot; Gateway -> Auth 0.00%; links CPU stayed below the 60% target.
  - An earlier links run replaced shortener-links-c6d7fa with shortener-links-25936c (about 69% failed requests) and produced the baseline self-heal event. Its timing included the gcloud delete wait; the launcher was changed to run the delete in the background. The final run above is the primary evidence. `selfheal gateway` is wired but was not run.
  - Final state: gateway, auth and links each desired 1 healthy; links worker shortener-links-39e2e2; stack left up at the 6-VM baseline on the same public URL; no controller changes.
- Evidence: [runs/T-047-selfheal-report.md](runs/T-047-selfheal-report.md), [runs/T-047-selfheal-links.txt](runs/T-047-selfheal-links.txt), [runs/T-047-selfheal.png](runs/T-047-selfheal.png)

## T-048: default full-stack showcase and three-scene wrappers

- Date: 2026-12-24
- Stage: live k6 full-stack showcase, run.sh default change, dashboard reset, and showcase wrappers
- Commit: working tree (loadtest/run.sh, showcase/, docs)
- Command: `bash showcase/03-default.sh` (reset, then `bash loadtest/run.sh default`)
- Pass condition: the no-arg/default mode runs 1,500 redirects/s plus 2 logins/s (20s ramp, 120s hold, 15s ramp down); k6 exits 0 with near-zero failed requests; the snapshot and dashboard capture the gateway scale-up and HTTP edges; reset clears dashboard history/events without changing VMs.
- Result: PASS, with the quota caveat: gateway took the single spare worker and scaled 1 -> 2; auth and links stayed below the 60% target at desired=1, so links autoscaling is not exercised.
- Observed:
  - Launcher: `loadtest/run.sh` default/no-arg is now the full-stack showcase, not gateway-only; `gateway`, `reset`, `selfheal [links|gateway]`, `smoke`, `auth`, and `help` are the other modes. New `showcase/01-gateway.sh`, `showcase/02-selfheal.sh`, and `showcase/03-default.sh` each call `reset` then the matching mode. Wrappers passed `bash -n`; `03-default.sh` was run end to end, while 01 and 02 were not run end to end (gateway-only k6 logic was validated in T-046, links self-heal in T-047, and reset in this run).
  - Reset: waits for snapshot healthy count 3 and gcloud `shortener-managed` count 3 counting all statuses (including draining/STOPPING), finds the manager public IP via gcloud, restarts `shortener-controller` over SSH, and waits for `events:[]` and at most 5 `httpEdges` history points. It clears dashboard history/events and changes no VMs. Post-run verification caught a race in the first version, which counted only RUNNING workers: it restarted while the scaled-in gateway was still STOPPING, so the controller initialized gateway existing=2 desired=2 and briefly created `shortener-gateway-ae9bf1` before scaling down. Fixed by counting all managed instances; a retested reset at baseline left all pools desired=1 with events=0 and history=4. This did not affect the k6 metrics.
  - k6: 206,969 requests / 206,969 iterations at 1,334.82/s; 0.00% failed (0 of 206,969); 413,646 of 413,646 checks passed (100%); avg 62.93ms, p90 72.37ms, p95 75.14ms, p99 88.58ms, max 422.54ms; 97 dropped iterations; VUs max 120; exit 0; 2m35s.
  - Snapshot peaks: gateway CPU 67.49%, auth 30.99%, links 27.85%. HTTP edges: ingress-gateway peak 1,502 rps p95 9.94ms; gateway-auth peak 2.0 rps p95 487.5ms; gateway-links peak 1,500 rps p95 9.88ms; 0.00% errors on all three edges in the saved last point.
  - Event and state: Pool event Scale up Gateway 1 -> 2 at 11:47:33, reason "Average CPU 65.8% at or above 60% target", durationSec 96. Auth and links stayed desired=1 healthy. After the run gateway was desired=2 with both workers healthy; a following reset waits for scale-down to 1. The screenshot at 11:49:56 near the end of ramp-down shows gateway 2/4, auth 1/3, links 1/4 healthy and the event row.
  - Why only gateway: quota is CPUS_ALL_REGIONS 12 and INSTANCES 8; the baseline uses 9 CPU quota units and 6 instances, so only one spare e2-standard-2 exists and gateway took it. Gateway crosses 60% at about 1,300-1,500 rps; links is only about 28% at 1,500 rps and would need about 3,300 rps; auth stayed low at 2 logins/s by design. Live links autoscaling evidence remains T-046. Unlike T-047 self-heal, this run deletes no worker and had 0% failed requests.
- Evidence: [runs/T-048-default-showcase-report.md](runs/T-048-default-showcase-report.md), [runs/T-048-default-showcase-summary.txt](runs/T-048-default-showcase-summary.txt), [runs/T-048-default-showcase.log](runs/T-048-default-showcase.log), [runs/T-048-default-showcase.png](runs/T-048-default-showcase.png), [showcase/README.md](../../showcase/README.md)

## T-049: capped two-worker default test

- Date: 2026-12-24
- Stage: gateway+links showcase, pool maxima 2, links DB pool 16 and target 20%, two-stage default load
- Command: `bash showcase/03-default.sh`
- Result: PASS. 633,509 requests, 0 failed, 100% checks, p95 76.61 ms; both pools scaled 1 -> 2 and stayed at the max of 2; gateway held 60.6-62.3% CPU at 2,600 rps without scaling further.
- Evidence: [runs/T-049-default-capped-pools-report.md](runs/T-049-default-capped-pools-report.md), [runs/T-049-default-capped-pools-k6.txt](runs/T-049-default-capped-pools-k6.txt), [runs/T-049-default-capped-pools-summary.json](runs/T-049-default-capped-pools-summary.json), [runs/T-049-default-capped-pools.png](runs/T-049-default-capped-pools.png)

## T-050: capped capacity staircase

- Date: 2026-12-24
- Command: `bash loadtest/run.sh reset && bash loadtest/run.sh capacity`
- Result: no thresholds by design. 2,600 rps is clean from T-049; the knee is between 2,600 and about 3,000 rps. At the 3,600 target the system delivered 3,611 rps with 7.06% errors and 2.04s p95. Highest delivered throughput was about 3,700 rps, not healthy.
- Evidence: [runs/T-050-capacity-staircase-report.md](runs/T-050-capacity-staircase-report.md), [runs/T-050-capacity-staircase-k6.txt](runs/T-050-capacity-staircase-k6.txt), [runs/T-050-capacity-staircase-summary.json](runs/T-050-capacity-staircase-summary.json), [runs/T-050-capacity-staircase.png](runs/T-050-capacity-staircase.png)

## T-051: gateway self-heal

- Date: 2026-12-24
- Command: `SELFHEAL_DURATION=180s SELFHEAL_TIMEOUT=300 bash loadtest/run.sh selfheal gateway` after reset
- Result: PASS. Deleted the only gateway worker at 50 rps; first 503 at 6s, 302 again at 207s (201s outage); replacement `shortener-gateway-d8388c`; self-heal event duration 168s; k6 9,001 requests, 92.73% failed, 7.26% of checks passed (expected with min=1).
- Evidence: [runs/T-051-selfheal-gateway-report.md](runs/T-051-selfheal-gateway-report.md), [runs/T-051-selfheal-gateway.txt](runs/T-051-selfheal-gateway.txt), [runs/T-051-selfheal-gateway.png](runs/T-051-selfheal-gateway.png)
