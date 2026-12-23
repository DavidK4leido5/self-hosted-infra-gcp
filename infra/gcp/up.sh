#!/usr/bin/env bash
# Bring the GCP deployment up from a torn-down state. Run from Git Bash:
#   bash infra/gcp/up.sh
# This creates billable GCP resources (LB VM, manager VM, NAT, and controller-
# managed worker VMs) and leaves them running. Run down.sh when done.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
CONFIG_DIR="${SHORTENER_CONFIG_DIR:-$HOME/.config/shortener-gcp}"
DSN_FILE="$CONFIG_DIR/db-url.txt"
SSH_KEY="${SHORTENER_SSH_KEY:-$HOME/.ssh/shortener_gcp}"
CERTBOT_EMAIL="${CERTBOT_EMAIL:-test.dev.072400@gmail.com}"

SSH_OPTS=(-i "$SSH_KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=30)

step() { printf '\n== %s ==\n' "$*"; }
die() { printf '\nerror: %s\nIf GCP resources were already created, run bash infra/gcp/down.sh.\n' "$*" >&2; exit 1; }

[ -f "$DSN_FILE" ] || die "missing $DSN_FILE (managed PostgreSQL DSN)"
[ -f "$SSH_KEY" ] || die "missing SSH key $SSH_KEY"
for command in terraform gcloud git ssh scp curl; do
  command -v "$command" >/dev/null || die "$command not found"
done
command -v nslookup >/dev/null || command -v getent >/dev/null || die "nslookup or getent is required for DNS checks"

for required in infra/gcp/lb/envoy.yaml infra/gcp/pools.json compose.manager.yaml observability/prometheus/prometheus.gcp.yml infra/gcp/shortener-controller.service; do
  [ -f "$ROOT/$required" ] || die "missing $required; the new LB/controller architecture is incomplete"
done
[ -d "$ROOT/cmd/controller" ] || die "missing cmd/controller; the controller is not in this checkout"
if [ -n "$(git -C "$ROOT" status --porcelain 2>/dev/null || true)" ]; then
  printf 'warning: working tree has uncommitted changes; up.sh deploys git HEAD only. Commit them first.\n' >&2
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

PUBLIC_IP="$(curl -4 -fsS --max-time 15 https://api.ipify.org || true)"
[ -n "$PUBLIC_IP" ] || die "could not determine your public IP for the SSH firewall rule"
DSN="$(tr -d '\r\n' < "$DSN_FILE")"
[ -n "$DSN" ] || die "database DSN file is empty"

cd "$HERE"
export TF_VAR_access_token="$(gcloud auth print-access-token)"

terraform init -input=false -no-color >/dev/null
step "Terraform apply (SSH allowed from ${PUBLIC_IP}/32)"
terraform apply -auto-approve -input=false -no-color -var "ssh_source_ranges=[\"${PUBLIC_IP}/32\"]" | tail -n 24

LB_IP="$(terraform output -raw lb_ip)"
LB_DOMAIN="$(terraform output -raw lb_domain)"
LB_PRIVATE_IP="$(terraform output -raw lb_private_ip)"
MANAGER_IP="$(terraform output -raw manager_ip)"
MANAGER_PRIVATE_IP="$(terraform output -raw manager_private_ip)"
PROJECT_ID="$(terraform output -raw project_id)"
REGION="$(terraform output -raw region)"
ZONE="$(terraform output -raw zone)"
NETWORK_NAME="$(terraform output -raw network_name)"
SUBNETWORK_NAME="$(terraform output -raw subnetwork_name)"
WORKER_IMAGE="$(terraform output -raw worker_image)"
WORKER_SERVICE_ACCOUNT="$(terraform output -raw worker_sa_email)"
WORKER_TAG="$(terraform output -raw worker_tag)"

step "LB https://${LB_DOMAIN} (${LB_IP}); manager ${MANAGER_IP} (${MANAGER_PRIVATE_IP}); LB private ${LB_PRIVATE_IP}"

wait_ready() {
  local label="$1" ip="$2" tries=0
  printf 'Waiting for SSH and Docker bootstrap on %s (%s)' "$label" "$ip"
  while (( tries < 150 )); do
    if ssh "${SSH_OPTS[@]}" "dev@${ip}" 'test -f /var/lib/shortener-bootstrap-done && docker --version >/dev/null 2>&1' >/dev/null 2>&1; then
      printf ' ready\n'
      return 0
    fi
    printf '.'
    sleep 4
    tries=$((tries + 1))
  done
  printf '\n'
  die "timed out waiting for SSH/bootstrap on ${label} (${ip})"
}
wait_ready manager "$MANAGER_IP"
wait_ready lb "$LB_IP"

step "Upload application source to manager"
git -C "$ROOT" archive --format=tar.gz -o "$TMP/shortener-src.tar.gz" HEAD
scp "${SSH_OPTS[@]}" "$TMP/shortener-src.tar.gz" "dev@$MANAGER_IP:/tmp/shortener-src.tar.gz" >/dev/null
ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" 'bash -s' <<'REMOTE'
set -euo pipefail
sudo mkdir -p /opt/shortener
sudo tar -xzf /tmp/shortener-src.tar.gz -C /opt/shortener
sudo chown -R dev:dev /opt/shortener
rm -f /tmp/shortener-src.tar.gz
REMOTE

step "Build gateway, auth, links, and controller binaries on manager"
ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" 'bash -s' <<'REMOTE'
set -euo pipefail
cd /opt/shortener
sudo mkdir -p bin artifacts
sudo docker run --rm \
  -v /opt/shortener:/src -w /src \
  -v /opt/shortener/bin:/out \
  -e CGO_ENABLED=0 \
  golang:1.27.5 sh -c 'set -eu; for svc in gateway auth links controller; do echo "building $svc"; go build -trimpath -ldflags="-s -w" -o "/out/$svc" "./cmd/$svc"; done'
for svc in gateway auth links; do
  sudo install -m 0755 "/opt/shortener/bin/$svc" "/opt/shortener/artifacts/$svc"
done
sudo chmod 0755 /opt/shortener/bin/controller
sudo ls -l /opt/shortener/bin/controller /opt/shortener/artifacts/gateway /opt/shortener/artifacts/auth /opt/shortener/artifacts/links
REMOTE

step "Render Prometheus config for the LB admin address"
sed -e "s|__LB_PRIVATE_IP__|${LB_PRIVATE_IP}|g" "$ROOT/observability/prometheus/prometheus.gcp.yml" > "$TMP/prometheus.gcp.yml"
if grep -Eq '__LB_PRIVATE_IP__|__MANAGER_IP__' "$TMP/prometheus.gcp.yml"; then
  die "Prometheus template still contains an unresolved placeholder"
fi
scp "${SSH_OPTS[@]}" "$TMP/prometheus.gcp.yml" "dev@$MANAGER_IP:/tmp/prometheus.gcp.yml" >/dev/null
ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" 'sudo install -m 0644 /tmp/prometheus.gcp.yml /opt/shortener/observability/prometheus/prometheus.gcp.rendered.yml && rm -f /tmp/prometheus.gcp.yml'

step "Build alert-sink and start manager observability stack"
ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" 'bash -s' <<'REMOTE'
set -euo pipefail
cd /opt/shortener
sudo docker compose -f compose.manager.yaml up -d --build --remove-orphans
sudo docker compose -f compose.manager.yaml ps
REMOTE

step "Wait for manager observability health"
OBS_OK=0
for _ in $(seq 1 40); do
  if ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" 'curl -fsS --max-time 3 http://127.0.0.1:9090/-/healthy >/dev/null 2>&1 && curl -fsS --max-time 3 http://127.0.0.1:3000/api/health >/dev/null 2>&1 && curl -fsS --max-time 3 http://127.0.0.1:9093/-/healthy >/dev/null 2>&1'; then
    OBS_OK=1
    break
  fi
  sleep 2
done
if (( OBS_OK == 0 )); then
  ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" 'cd /opt/shortener && sudo docker compose -f compose.manager.yaml ps -a && sudo docker compose -f compose.manager.yaml logs --tail=20 prometheus alertmanager grafana' || true
  die "manager observability services did not become healthy"
fi
printf 'manager observability health ok\n'

step "Install controller environment and systemd unit"
ESCAPED_DSN="$(printf '%s' "$DSN" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"
(
  umask 077
  {
    printf 'PROJECT_ID=%s\n' "$PROJECT_ID"
    printf 'ZONE=%s\n' "$ZONE"
    printf 'REGION=%s\n' "$REGION"
    printf 'NETWORK_NAME=%s\n' "$NETWORK_NAME"
    printf 'SUBNETWORK_NAME=%s\n' "$SUBNETWORK_NAME"
    printf 'WORKER_IMAGE=%s\n' "$WORKER_IMAGE"
    printf 'WORKER_SERVICE_ACCOUNT=%s\n' "$WORKER_SERVICE_ACCOUNT"
    printf 'WORKER_TAG=%s\n' "$WORKER_TAG"
    printf 'MANAGER_URL=http://%s:8080\n' "$MANAGER_PRIVATE_IP"
    printf 'LB_PRIVATE_IP=%s\n' "$LB_PRIVATE_IP"
    printf 'DATABASE_URL="%s"\n' "$ESCAPED_DSN"
    printf 'COOKIE_SECURE=true\n'
    printf 'POOLS_CONFIG=/opt/shortener/infra/gcp/pools.json\n'
    printf 'ARTIFACTS_DIR=/opt/shortener/artifacts\n'
    printf 'PROMETHEUS_URL=http://127.0.0.1:9090\n'
    printf 'XDS_LISTEN=0.0.0.0:18000\n'
    printf 'HTTP_LISTEN=0.0.0.0:8080\n'
    printf 'XDS_NODE_ID=shortener-lb\n'
  } > "$TMP/controller.env"
)
scp "${SSH_OPTS[@]}" "$TMP/controller.env" "dev@$MANAGER_IP:/tmp/shortener-controller.env" >/dev/null
scp "${SSH_OPTS[@]}" "$HERE/shortener-controller.service" "dev@$MANAGER_IP:/tmp/shortener-controller.service" >/dev/null
ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" 'bash -s' <<'REMOTE'
set -euo pipefail
sudo install -d -m 0700 /etc/shortener
sudo install -m 0600 /tmp/shortener-controller.env /etc/shortener/controller.env
sudo install -m 0644 /tmp/shortener-controller.service /etc/systemd/system/shortener-controller.service
rm -f /tmp/shortener-controller.env /tmp/shortener-controller.service
sudo systemctl daemon-reload
sudo systemctl enable shortener-controller >/dev/null
sudo systemctl restart shortener-controller
REMOTE

step "Wait for controller readiness (pools are bootstrapping)"
CTRL_OK=0
for _ in $(seq 1 120); do
  if ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" 'curl -fsS --max-time 3 http://127.0.0.1:8080/healthz >/dev/null 2>&1 && curl -fsS --max-time 3 http://127.0.0.1:8080/readyz >/dev/null 2>&1'; then
    CTRL_OK=1
    break
  fi
  sleep 5
done
if (( CTRL_OK == 0 )); then
  ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" 'sudo systemctl status shortener-controller --no-pager -l | tail -n 30; echo "--- controller journal ---"; sudo journalctl -u shortener-controller -n 80 --no-pager' || true
  ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" 'curl -sS --max-time 3 http://127.0.0.1:8080/status || true' || true
  die "controller did not become ready within 10 minutes"
fi
printf 'controller ready (healthz and readyz ok)\n'

step "Wait for DNS for ${LB_DOMAIN}"
dns_matches() {
  if command -v getent >/dev/null 2>&1; then
    getent hosts "$LB_DOMAIN" 2>/dev/null | grep -q "$LB_IP"
  else
    nslookup "$LB_DOMAIN" 2>/dev/null | grep -q "$LB_IP"
  fi
}
DNS_OK=0
for _ in $(seq 1 45); do
  if dns_matches; then DNS_OK=1; break; fi
  sleep 2
done
(( DNS_OK == 1 )) || die "DNS for $LB_DOMAIN did not resolve to $LB_IP"

step "Issue or reuse the Let's Encrypt certificate on the LB VM"
ssh "${SSH_OPTS[@]}" "dev@$LB_IP" "bash -s -- '$LB_DOMAIN' '$CERTBOT_EMAIL'" <<'REMOTE'
set -euo pipefail
DOMAIN="$1"
EMAIL="$2"
if ! sudo test -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem"; then
  echo "Requesting Let's Encrypt certificate for $DOMAIN"
  sudo docker rm -f shortener-lb >/dev/null 2>&1 || true
  sudo docker run --rm -p 80:80 -v /etc/letsencrypt:/etc/letsencrypt -v /var/lib/letsencrypt:/var/lib/letsencrypt certbot/certbot certonly --standalone --non-interactive --agree-tos --email "$EMAIL" --cert-name "$DOMAIN" -d "$DOMAIN" --key-type rsa --rsa-key-size 2048
fi
if ! sudo test -f "/etc/letsencrypt/live/$DOMAIN/privkey-rsa.pem"; then
  sudo docker run --rm --entrypoint sh -v /etc/letsencrypt:/etc/letsencrypt certbot/certbot -c "openssl pkey -in /etc/letsencrypt/live/$DOMAIN/privkey.pem -traditional -out /etc/letsencrypt/live/$DOMAIN/privkey-rsa.pem"
fi
REMOTE

step "Render, validate, and start LB Envoy"
sed -e "s|__MANAGER_IP__|${MANAGER_PRIVATE_IP}|g" -e "s|__DOMAIN__|${LB_DOMAIN}|g" "$HERE/lb/envoy.yaml" > "$TMP/envoy.yaml"
if grep -Eq '__MANAGER_IP__|__DOMAIN__|__LB_PRIVATE_IP__' "$TMP/envoy.yaml"; then
  die "LB Envoy template still contains an unresolved placeholder"
fi
scp "${SSH_OPTS[@]}" "$TMP/envoy.yaml" "dev@$LB_IP:/tmp/shortener-lb-envoy.yaml" >/dev/null
ssh "${SSH_OPTS[@]}" "dev@$LB_IP" 'bash -s' <<'REMOTE'
set -euo pipefail
sudo mkdir -p /opt/shortener-lb
sudo mv /tmp/shortener-lb-envoy.yaml /opt/shortener-lb/envoy.yaml
if ! sudo docker run --rm --user 0:0 -e ENVOY_UID=0 -v /opt/shortener-lb:/cfg:ro -v /etc/letsencrypt:/etc/letsencrypt:ro envoyproxy/envoy:v1.39.6 --mode validate -c /cfg/envoy.yaml > /tmp/shortener-envoy-validate.log 2>&1; then
  tail -n 20 /tmp/shortener-envoy-validate.log
  exit 1
fi
sudo docker rm -f shortener-lb >/dev/null 2>&1 || true
sudo docker run -d --name shortener-lb --restart unless-stopped --user 0:0 -e ENVOY_UID=0 \
  -p 80:80 -p 443:443 -p 10000:10000 -p 9901:9901 \
  -v /opt/shortener-lb/envoy.yaml:/etc/envoy/envoy.yaml:ro \
  -v /etc/letsencrypt:/etc/letsencrypt:ro \
  envoyproxy/envoy:v1.39.6 -c /etc/envoy/envoy.yaml --log-level info >/dev/null
sleep 2
sudo docker ps --filter name=shortener-lb --format '{{.Names}} {{.Status}}'
REMOTE

step "Wait for Envoy EDS membership healthy for gateway, auth, and links"
MEM_OK=0
for _ in $(seq 1 90); do
  MEMBERS="$(ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" "curl -fsS --max-time 3 http://$LB_PRIVATE_IP:9901/stats | grep membership_healthy" 2>/dev/null || true)"
  if printf '%s\n' "$MEMBERS" | grep -Eq 'cluster\.gateway\.membership_healthy: [1-9]' &&
     printf '%s\n' "$MEMBERS" | grep -Eq 'cluster\.auth\.membership_healthy: [1-9]' &&
     printf '%s\n' "$MEMBERS" | grep -Eq 'cluster\.links\.membership_healthy: [1-9]'; then
    MEM_OK=1
    break
  fi
  sleep 2
done
if (( MEM_OK == 0 )); then
  ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" "curl -sS --max-time 3 http://$LB_PRIVATE_IP:9901/stats | grep -E 'cluster\\.(gateway|auth|links)\\.(membership|update)' | tail -n 24" || true
  die "Envoy did not report healthy EDS membership for all pools"
fi
printf 'Envoy EDS membership ok\n'

step "Wait for public HTTPS health at https://${LB_DOMAIN}/healthz"
HTTPS_OK=0
for _ in $(seq 1 60); do
  if curl -fsS --max-time 5 "https://$LB_DOMAIN/healthz" >/dev/null 2>&1; then HTTPS_OK=1; break; fi
  sleep 2
done
(( HTTPS_OK == 1 )) || die "public HTTPS health did not become ready"

printf '\nGCP is up. Public URL: https://%s\n' "$LB_DOMAIN"
printf 'Manager SSH: ssh -i "%s" dev@%s\n' "$SSH_KEY" "$MANAGER_IP"
printf 'Admin login and password: %s\n' "$CONFIG_DIR/admin.txt"
printf '\nOptional SSH tunnel for the manager dashboards and LB admin (run in another terminal):\n'
printf '  ssh -i "%s" -N -L 3000:127.0.0.1:3000 -L 9090:127.0.0.1:9090 -L 9093:127.0.0.1:9093 -L 9901:%s:9901 dev@%s\n' "$SSH_KEY" "$LB_PRIVATE_IP" "$MANAGER_IP"
printf '  Grafana: http://127.0.0.1:3000 (admin / local-grafana-password)\n'
printf '  Prometheus: http://127.0.0.1:9090   Alertmanager: http://127.0.0.1:9093   Envoy admin: http://127.0.0.1:9901\n'
printf 'Tear down when done: bash infra/gcp/down.sh\n'
