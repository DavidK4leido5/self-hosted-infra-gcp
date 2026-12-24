#!/usr/bin/env bash
# One-command k6 launcher for the GCP autoscaling and self-heal tests.
# Run from anywhere: bash loadtest/run.sh [default|gateway|selfheal|smoke|auth|reset|help]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# The showcase topology runs gateway and links only. Override to 3 if auth is restored.
EXPECTED_WORKERS="${EXPECTED_WORKERS:-2}"

usage() {
  cat <<'EOF'
Usage: bash loadtest/run.sh [mode] [pool]

Modes:
  default   (default) gateway+links showcase load: 1500 redirects/s for 150s,
            then 2600 redirects/s for 120s; 20s/30s ramps, 15s ramp down.
            Pools are capped at two workers.
  gateway   gateway-only autoscale test: 1500 redirects/s, 20s ramp, 140s hold.
  capacity  capped staircase to find the ceiling: 1500 warm-up for 260s, then
            3000, 3300, 3600, and 4000 redirects/s for 45s each (15s ramps).
            No thresholds; run `reset` first. Both pools must already be up.
  reset     wait for the baseline (all pools desired=1), then restart the controller
            to clear dashboard history/events. No VMs are changed.
  smoke     short redirect smoke test (30 redirects/s, 20s total).
  auth      auth-only login test (requires the full auth pool; not in the reduced topology).
  selfheal  delete one worker and verify the controller replaces it while redirect load runs.
            pool: links (default) or gateway. The target pool must have exactly one
            RUNNING worker before the test starts.
  help      show this message.

The anycast URL is discovered from the GCP forwarding rule, the link code defaults to
yavwojpk and is created through the API if needed, and the admin credentials are read
from ~/.config/shortener-gcp/admin.txt for auth mode and link creation.

Optional overrides: BASE_URL, CODE, EMAIL, PASSWORD, K6_BIN, ADMIN_FILE, ANYCAST_IP,
REGION, DEFAULT_CODE, SSH_KEY, SELFHEAL_RATE, SELFHEAL_DURATION, SELFHEAL_DELAY, SELFHEAL_TIMEOUT.
EOF
}

die() { echo "ERROR: $*" >&2; exit 1; }

find_k6() {
  if [ -n "${K6_BIN:-}" ]; then
    [ -x "$K6_BIN" ] || die "K6_BIN is not executable: $K6_BIN"
  elif [ -x "/c/Program Files/k6/k6.exe" ]; then
    K6_BIN="/c/Program Files/k6/k6.exe"
  elif command -v k6 >/dev/null 2>&1; then
    K6_BIN="$(command -v k6)"
  else
    die "k6 not found. Set K6_BIN or install k6."
  fi
}

discover_base() {
  if [ -n "${BASE_URL:-}" ]; then
    BASE_URL="${BASE_URL%/}"
    return
  fi
  local ip="${ANYCAST_IP:-}"
  if [ -z "$ip" ]; then
    ip="$(gcloud compute forwarding-rules describe shortener-nlb-https \
      --region="${REGION:-asia-southeast1}" --format='value(IPAddress)' 2>/dev/null | head -1 | tr -d '\r' || true)"
  fi
  [ -n "$ip" ] || die "Could not discover the anycast IP. Set BASE_URL or ANYCAST_IP."
  BASE_URL="https://${ip}.sslip.io"
}

http_code() {
  curl -sS --max-time 8 -o /dev/null -w '%{http_code}' "$1" 2>/dev/null || true
}

json_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

load_credentials() {
  if [ -n "${EMAIL:-}" ] && [ -n "${PASSWORD:-}" ]; then
    return
  fi
  local file="${ADMIN_FILE:-$HOME/.config/shortener-gcp/admin.txt}"
  [ -f "$file" ] || die "Admin credentials file not found: $file"
  EMAIL="$(sed -n '1p' "$file" | tr -d '\r')"
  PASSWORD="$(sed -n '2p' "$file" | tr -d '\r')"
  [ -n "$EMAIL" ] && [ -n "$PASSWORD" ] || die "Admin credentials file is incomplete: $file"
}

# Ensure CODE is set to a link that 302s. Try the known code first, then create one
# through the admin API if needed. Never print the password.
ensure_code() {
  if [ -n "${CODE:-}" ]; then
    local status="$(http_code "$BASE_URL/$CODE")"
    [ "$status" = "302" ] || die "CODE=$CODE is not a working redirect (HTTP ${status:-000})"
    return
  fi
  local candidate="${DEFAULT_CODE:-yavwojpk}"
  if [ "$(http_code "$BASE_URL/$candidate")" = "302" ]; then
    CODE="$candidate"
    return
  fi
  echo "Link code $candidate did not return 302; creating a new link..."
  load_credentials
  local jar login login_status created code
  jar="$(mktemp "${TMPDIR:-/tmp}/run-sh-cookies.XXXXXX")"
  local e p
  e="$(json_escape "$EMAIL")"; p="$(json_escape "$PASSWORD")"
  login="$(printf '{"email":"%s","password":"%s"}' "$e" "$p")"
  login_status="$(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' -c "$jar" \
    -H 'Content-Type: application/json' --data-binary "$login" \
    "$BASE_URL/api/auth/login" 2>/dev/null || true)"
  if [ "$login_status" != "200" ]; then
    rm -f "$jar"
    die "Could not log in to create a link (HTTP ${login_status:-000})."
  fi
  created="$(curl -sS --max-time 20 -b "$jar" -H 'Content-Type: application/json' \
    --data-binary '{"url":"https://example.com/"}' "$BASE_URL/api/links" 2>/dev/null || true)"
  rm -f "$jar"
  code="$(printf '%s' "$created" | sed -n 's/.*"code":"\([^"]*\)".*/\1/p' | head -1)"
  [ -n "$code" ] || die "Could not create a link: $created"
  CODE="$code"
  echo "Created link code: $CODE"
}

snapshot_selfheal_count() {
  local raw count
  raw="$(curl -sS --max-time 10 "$BASE_URL/dashboard/snapshot" 2>/dev/null || true)"
  count="$(printf '%s' "$raw" | grep -o '"action":"self-heal"' | wc -l || true)"
  printf '%s' "${count//[[:space:]]/}"
}


wait_for_baseline() {
  local tries=0 snap healthy running
  while (( tries < 120 )); do
    snap="$(curl -sS --max-time 10 "$BASE_URL/dashboard/snapshot" 2>/dev/null || true)"
    healthy="$(printf '%s' "$snap" | grep -o '"state":"healthy"' | wc -l | tr -d ' ' || true)"
    # Count every managed worker, including draining/STOPPING ones. Waiting only
    # for RUNNING can restart the controller while a scale-in VM still exists,
    # which makes it initialize desired=2 and immediately create another worker.
    running="$(gcloud compute instances list --filter='labels.shortener-managed=true' --format='value(name)' 2>/dev/null | tr -d '\r' | sed '/^$/d' | wc -l | tr -d ' ' || true)"
    if [ "${healthy:-0}" = "$EXPECTED_WORKERS" ] && [ "${running:-0}" = "$EXPECTED_WORKERS" ]; then
      return 0
    fi
    sleep 2
    tries=$((tries + 1))
  done
  return 1
}

reset_dashboard() {
  echo "Waiting for baseline: $EXPECTED_WORKERS healthy workers and $EXPECTED_WORKERS managed workers..."
  wait_for_baseline || die "pools did not return to the 1-worker baseline. Wait for any scale-down, then retry reset."
  local manager_ip key
  manager_ip="$(gcloud compute instances list --filter='name=shortener-manager' --format='value(networkInterfaces[0].accessConfigs[0].natIP)' 2>/dev/null | tr -d '\r' | head -1 || true)"
  [ -n "$manager_ip" ] || die "Could not find the manager public IP."
  key="${SSH_KEY:-$HOME/.ssh/shortener_gcp}"
  [ -f "$key" ] || die "SSH key not found: $key (set SSH_KEY)."
  echo "Clearing the dashboard history through the controller's loopback reset endpoint..."
  # Do not restart the controller here: that drops the gateway sidecar xDS stream,
  # which can leave it routing to a deleted links endpoint.
  ssh -i "$key" -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=10 \
    "dev@$manager_ip" 'curl -fsS --max-time 10 -X POST http://127.0.0.1:8080/dashboard/reset >/dev/null' || die "Could not reset dashboard on $manager_ip"
  local tries=0 snap hcount
  while (( tries < 30 )); do
    snap="$(curl -sS --max-time 10 "$BASE_URL/dashboard/snapshot" 2>/dev/null || true)"
    hcount="$(printf '%s' "$snap" | grep -o '"httpEdges"' | wc -l | tr -d ' ' || true)"
    if printf '%s' "$snap" | grep -q '"events":\[\]' && [ "${hcount:-999}" -le 5 ]; then
      echo "Dashboard reset: history/events cleared; workers untouched."
      return 0
    fi
    sleep 1
    tries=$((tries + 1))
  done
  die "Dashboard reset endpoint did not clear the snapshot in time; retry."
}

run_default() {
  ensure_code
  echo "Default gateway+links showcase load: 1500 then 2600 redirects/s; about 5m40s; pools capped at two."
  echo "Auth is not deployed in the reduced topology; this run does not send login traffic."
  "$K6_BIN" run \
    -e BASE_URL="$BASE_URL" -e CODE="$CODE" \
    -e REDIRECT_TO=1500 -e LOGIN_TO=0 \
    -e RAMP_UP=20s -e HOLD=150s -e PEAK_TO=2600 -e PEAK_RAMP=30s -e PEAK_HOLD=120s \
    -e RAMP_DOWN=15s \
    -e PRE_VUS_REDIRECTS=400 -e MAX_VUS_REDIRECTS=2000 \
    -e PRE_VUS_LOGINS=1 -e MAX_VUS_LOGINS=1 \
    --summary-export "${SUMMARY_EXPORT:-$HOME/k6-default-summary.json}" \
    loadtest/autoscale.js
}

run_gateway() {
  ensure_code
  echo "Gateway autoscale test: 1500 redirects/s; about 3 minutes."
  echo "Watch https://davidk4leido5.github.io/self-hosted-infra-gcp/ (5m window)."
  "$K6_BIN" run \
    -e BASE_URL="$BASE_URL" -e CODE="$CODE" \
    -e REDIRECT_TO=1500 -e LOGIN_TO=0 \
    -e RAMP_UP=20s -e HOLD=140s -e RAMP_DOWN=15s \
    -e PRE_VUS_REDIRECTS=150 -e MAX_VUS_REDIRECTS=600 \
    --summary-export "${SUMMARY_EXPORT:-$HOME/k6-gateway-summary.json}" \
    loadtest/autoscale.js
}

run_capacity() {
  ensure_code
  echo "Capacity staircase: 1500 warm-up, then 3000, 3300, 3600, 4000 redirects/s; about 8m55s."
  echo "Both pools stay capped at two workers; thresholds are disabled so saturation shows in the data."
  "$K6_BIN" run --no-thresholds \
    -e BASE_URL="$BASE_URL" -e CODE="$CODE" \
    -e REDIRECT_TO=1500 -e LOGIN_TO=0 \
    -e RAMP_UP=20s -e HOLD=260s \
    -e STEPS='3000:45s,3300:45s,3600:45s,4000:45s' \
    -e RAMP_DOWN=15s \
    -e PRE_VUS_REDIRECTS=600 -e MAX_VUS_REDIRECTS=5000 \
    -e PRE_VUS_LOGINS=1 -e MAX_VUS_LOGINS=1 \
    --summary-export "${SUMMARY_EXPORT:-$HOME/k6-capacity-summary.json}" \
    loadtest/autoscale.js
}

run_smoke() {
  ensure_code
  "$K6_BIN" run \
    -e BASE_URL="$BASE_URL" -e CODE="$CODE" \
    -e REDIRECT_TO=30 -e LOGIN_TO=0 \
    -e RAMP_UP=5s -e HOLD=10s -e RAMP_DOWN=5s \
    loadtest/autoscale.js
}

run_auth() {
  load_credentials
  echo "Auth-only test: 8 logins/s; about 2m10s."
  echo "Under the current quota, stop with Ctrl+C once Auth shows 2 healthy workers."
  echo "Do not print the email or password."
  "$K6_BIN" run \
    -e BASE_URL="$BASE_URL" -e EMAIL="$EMAIL" -e PASSWORD="$PASSWORD" \
    -e REDIRECT_TO=0 -e LOGIN_TO=8 \
    -e RAMP_UP=10s -e HOLD=110s -e RAMP_DOWN=10s \
    -e PRE_VUS_LOGINS=20 -e MAX_VUS_LOGINS=80 \
    loadtest/autoscale.js
}

run_selfheal() {
  local pool="${1:-links}"
  case "$pool" in links|gateway) ;; *) die "selfheal pool must be links or gateway, got: $pool" ;; esac
  ensure_code
  local workers count worker zone
  workers="$(gcloud compute instances list \
    --filter="labels.shortener-pool=${pool} AND status=RUNNING" \
    --format='value(name)' 2>/dev/null | tr -d '\r' | sed '/^$/d' || true)"
  count="$(printf '%s\n' "$workers" | sed '/^$/d' | wc -l | tr -d ' ')"
  if [ "$count" -ne 1 ]; then
    die "selfheal test needs exactly one RUNNING $pool worker, found $count. Wait for autoscaling to settle to 1, or use curl to see the current pool."
  fi
  worker="$workers"
  zone="$(gcloud compute instances list --filter="name=${worker}" --format='value(zone.basename())' 2>/dev/null | tr -d '\r' | head -1 || true)"
  [ -n "$zone" ] || die "Could not determine zone for $worker"
  local before; before="$(snapshot_selfheal_count)"
  local duration="${SELFHEAL_DURATION:-}"
  if [ -z "$duration" ]; then
    if [ "$pool" = "gateway" ]; then duration=240s; else duration=110s; fi
  fi
  local log="$(mktemp "${TMPDIR:-/tmp}/k6-selfheal.XXXXXX.log")"
  local rate="${SELFHEAL_RATE:-50}"
  k6pid=""
  trap 'if [ -n "${k6pid:-}" ] && kill -0 "$k6pid" 2>/dev/null; then kill "$k6pid" 2>/dev/null || true; fi' EXIT
  echo "Self-heal test: pool=$pool worker=$worker zone=$zone"
  echo "Baseline self-heal events in snapshot: $before"
  echo "Starting k6 at ${rate} redirects/s for ${duration}..."
  "$K6_BIN" run --no-thresholds \
    -e BASE_URL="$BASE_URL" -e CODE="$CODE" \
    -e MODE=constant -e RATE="$rate" -e DURATION="$duration" \
    -e PRE_VUS=20 -e MAX_VUS=100 \
    loadtest/redirect.js >"$log" 2>&1 &
  k6pid=$!
  sleep "${SELFHEAL_DELAY:-8}"
  if ! kill -0 "$k6pid" 2>/dev/null; then
    echo 'k6 exited before the worker was deleted:'; tail -n 30 "$log"; die "self-heal test did not delete a worker"
  fi
  local delete_log; delete_log="$(mktemp "${TMPDIR:-/tmp}/gcloud-delete.XXXXXX.log")"
  echo "Deleting $worker ..."
  local deleted_ts; deleted_ts="$(date +%s)"
  # gcloud waits for the delete operation; run it in the background so the
  # redirect probe can observe the outage while gcloud is still waiting.
  gcloud compute instances delete "$worker" --zone="$zone" --quiet >"$delete_log" 2>&1 &
  local delete_pid=$!
  echo "Delete requested; watching for the outage and the replacement..."
  local failure_seen=0 recovered=0 first_failure_ts=0 code deadline timeout
  timeout="${SELFHEAL_TIMEOUT:-}"
  if [ -z "$timeout" ]; then
    if [ "$pool" = "gateway" ]; then timeout=360; else timeout=180; fi
  fi
  deadline=$((SECONDS + timeout))
  while (( SECONDS < deadline )); do
    code="$(http_code "$BASE_URL/$CODE")"
    if [ "$code" != "302" ]; then
      if [ "$failure_seen" -eq 0 ]; then
        failure_seen=1
        first_failure_ts="$(date +%s)"
        echo "  $(date +%T) first non-302 response: HTTP ${code:-000} ($((first_failure_ts - deleted_ts))s after delete request)"
      fi
    elif [ "$failure_seen" -eq 1 ]; then
      recovered=1
      break
    fi
    sleep 2
  done
  local recovery_ts="$(date +%s)"
  local recovery_secs=$(( recovery_ts - deleted_ts ))
  local outage_secs=0
  if [ "$first_failure_ts" -gt 0 ]; then outage_secs=$(( recovery_ts - first_failure_ts )); fi
  if [ "$recovered" -eq 1 ]; then
    echo "  $(date +%T) redirect is 302 again after ${recovery_secs}s from the delete request (observed outage ${outage_secs}s)."
  else
    echo "  $(date +%T) TIMEOUT waiting for recovery after ${recovery_secs}s."
  fi
  local delete_status=0
  if wait "$delete_pid"; then :; else delete_status=$?; fi
  if [ "$delete_status" -ne 0 ]; then
    echo "  gcloud delete exited $delete_status: $(tail -n 2 "$delete_log" | tr '\n' ' ')"
  fi
  rm -f "$delete_log"
  local k6_status=0
  if wait "$k6pid"; then :; else k6_status=$?; fi
  k6pid=""
  echo '--- k6 summary ---'
  tail -n 45 "$log"
  sleep 3
  local after new_worker
  after="$(snapshot_selfheal_count)"
  new_worker="$(gcloud compute instances list --filter="labels.shortener-pool=${pool} AND status=RUNNING" --format='value(name)' 2>/dev/null | tr -d '\r' | sed '/^$/d' | head -1 || true)"
  echo "Deleted worker: $worker"
  echo "New running worker: ${new_worker:-none}"
  echo "Self-heal events in snapshot: before=$before after=$after"
  local ok=1
  [ "$failure_seen" -eq 1 ] || { echo 'FAIL: never observed a failed redirect during deletion.'; ok=0; }
  [ "$recovered" -eq 1 ] || { echo 'FAIL: redirect did not recover before timeout.'; ok=0; }
  if [ -z "$new_worker" ] || [ "$new_worker" = "$worker" ]; then echo 'FAIL: no new running worker was created.'; ok=0; fi
  if [ "$after" -le "$before" ]; then echo 'FAIL: no new self-heal event in the snapshot.'; ok=0; fi
  if [ "$k6_status" -ne 0 ]; then echo "FAIL: k6 exited with status $k6_status."; ok=0; fi
  if [ "$delete_status" -ne 0 ]; then echo "FAIL: gcloud delete exited $delete_status."; ok=0; fi
  if [ "$ok" -eq 1 ]; then
    echo "SELFHEAL PASS: $worker -> $new_worker, recovery ${recovery_secs}s, observed outage ${outage_secs}s, new snapshot self-heal event."
    echo "k6 log: $log"
    return 0
  fi
  echo "SELFHEAL FAIL (k6 log: $log)"
  return 1
}

mode="${1:-default}"
case "$mode" in
  help|-h|--help) usage; exit 0 ;;
  default|gateway|capacity|smoke|auth|selfheal|reset) ;;
  *) usage >&2; die "unknown mode: $mode" ;;
esac
shift || true

find_k6
discover_base
echo "Base URL: $BASE_URL"

case "$mode" in
  default) run_default ;;
  gateway) run_gateway ;;
  capacity) run_capacity ;;
  smoke) run_smoke ;;
  auth) run_auth ;;
  selfheal) run_selfheal "${1:-links}" ;;
  reset) reset_dashboard ;;
esac
