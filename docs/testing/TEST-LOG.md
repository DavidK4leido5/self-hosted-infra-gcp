# Test Log

Every test attempt is recorded here, including failures. A failed test stays in
this file. A retest gets a new ID and references the original test.

## T-001: links health endpoint over HTTP

- Date: <DATE>
- Stage: smoke
- Commit: <COMMIT>
- Environment: local, Git Bash on Windows
- Command: `curl -sS -i http://127.0.0.1:8082/healthz`
- Pass condition: HTTP 200, `Content-Type: application/json`, and body `{"status":"ok"}`.
- Result: PASS
- Evidence: [runs/T-001-curl-healthz.txt](runs/T-001-curl-healthz.txt)

## T-002: links health endpoint unit test

- Date: <DATE>
- Stage: unit
- Commit: <COMMIT>
- Environment: local, Git Bash on Windows
- Command: `go test -v ./...`
- Pass condition: `TestHealthz` passes; HTTP status 200 and JSON with `"status": "ok"`.
- Result: PASS
- Evidence: [runs/T-002-go-test.txt](runs/T-002-go-test.txt)

## T-003: create a link and follow its redirect against Postgres

- Date: <DATE>
- Stage: integration
- Commit: <COMMIT>
- Environment: local, Git Bash on Windows, Docker PostgreSQL 17
- Commands:
  - `curl -sS -i -X POST http://127.0.0.1:8082/api/links -H 'Content-Type: application/json' -d '{"url":"https://example.com/"}'`
  - `curl -sS -i http://127.0.0.1:8082/<code>`
- Pass condition: `POST` returns 201 with a code; `GET /<code>` returns 302 with `Location: https://example.com/`; the row is present in `links`.
- Result: PASS
- Evidence: [runs/T-003-create-link.txt](runs/T-003-create-link.txt), [runs/T-003-redirect.txt](runs/T-003-redirect.txt), [runs/T-003-db-row.txt](runs/T-003-db-row.txt)

## T-004: links unit tests

- Date: <DATE>
- Stage: unit
- Commit: <COMMIT>
- Environment: local, Git Bash on Windows
- Command: `go test -v ./...`
- Pass condition: `TestHealthz`, `TestCreateLink`, `TestCreateLinkRejectsInvalidURL`, `TestRedirect`, and `TestRedirectNotFound` pass.
- Result: PASS
- Evidence: [runs/T-004-go-test.txt](runs/T-004-go-test.txt)

## S-001: missing go.sum entry for puddle

- Date: <DATE>
- Stage: setup
- Command: `go run ./cmd/links`
- Error: `missing go.sum entry for module providing package github.com/jackc/puddle/v2`
- Cause: `pgxpool` imports `puddle/v2`; `go.sum` did not yet contain its checksum.
- Fix: `go get github.com/jackc/pgx/v5/pgxpool@v5.13.0`, then `go mod tidy`.
- Result: fixed; the server started normally on retry.