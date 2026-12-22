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