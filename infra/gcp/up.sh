#!/usr/bin/env bash
# Bring the GCP deployment up from a torn-down state. Run from Git Bash:
#   bash infra/gcp/up.sh
# This creates billable GCP resources and leaves them running. Run down.sh when done.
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
command -v terraform >/dev/null || die "terraform not found"
command -v gcloud >/dev/null || die "gcloud not found"
command -v nslookup >/dev/null || command -v getent >/dev/null || die "nslookup or getent is required for DNS checks"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

PUBLIC_IP="$(curl -4 -fsS --max-time 15 https://api.ipify.org || true)"
[ -n "$PUBLIC_IP" ] || die "could not determine your public IP for the SSH firewall rule"
DSN="$(tr -d '\r\n' < "$DSN_FILE")"

cd "$HERE"
export TF_VAR_access_token="$(gcloud auth print-access-token)"

terraform init -input=false -no-color >/dev/null
step "Terraform apply (SSH allowed from ${PUBLIC_IP}/32)"
terraform apply -auto-approve -input=false -no-color -var "ssh_source_ranges=[\"${PUBLIC_IP}/32\"]" | tail -n 22

EDGE_IP="$(terraform output -raw edge_ip)"
DOMAIN="$(terraform output -raw edge_domain)"
APP_IP="$(terraform output -raw app_external_ip)"
APP_PRIVATE_IP="$(terraform output -raw app_private_ip)"
step "Edge https://${DOMAIN} (${EDGE_IP}); app ${APP_IP} (${APP_PRIVATE_IP})"

wait_ready() {
  local ip="$1" tries=0
  printf 'Waiting for SSH and Docker bootstrap on %s' "$ip"
  while (( tries < 100 )); do
    if ssh "${SSH_OPTS[@]}" "dev@${ip}" 'test -f /var/lib/shortener-bootstrap-done && docker --version >/dev/null 2>&1' >/dev/null 2>&1; then
      printf ' ready\n'
      return 0
    fi
    printf '.'
    sleep 4
    tries=$((tries + 1))
  done
  printf '\n'
  die "timed out waiting for SSH/bootstrap on $ip"
}
wait_ready "$EDGE_IP"
wait_ready "$APP_IP"

step "Upload application source and environment"
git -C "$ROOT" archive --format=tar.gz -o "$TMP/shortener-src.tar.gz" HEAD
umask 077
{
  printf 'POSTGRES_USER=shortener\n'
  printf 'POSTGRES_PASSWORD=shortener-local-password\n'
  printf 'POSTGRES_DB=shortener\n'
  printf 'DATABASE_URL=%s\n' "$DSN"
  printf 'COMPOSE_DATABASE_URL=%s\n' "$DSN"
  printf 'COOKIE_SECURE=true\n'
  printf 'EDGE_BIND=0.0.0.0\n'
} > "$TMP/shortener-gcp.env"

scp "${SSH_OPTS[@]}" "$TMP/shortener-src.tar.gz" "dev@${APP_IP}:/tmp/shortener-src.tar.gz" >/dev/null
scp "${SSH_OPTS[@]}" "$TMP/shortener-gcp.env" "dev@${APP_IP}:/tmp/shortener-gcp.env" >/dev/null
ssh "${SSH_OPTS[@]}" "dev@${APP_IP}" 'sudo mkdir -p /opt/shortener && sudo tar -xzf /tmp/shortener-src.tar.gz -C /opt/shortener && sudo mv /tmp/shortener-gcp.env /opt/shortener/.env && sudo chown -R dev:dev /opt/shortener'

step "Build and start app stack on app VM"
ssh "${SSH_OPTS[@]}" "dev@${APP_IP}" 'bash -s' <<'REMOTE'
set -euo pipefail
sudo pkill -f 'docker compose up -d --build' >/dev/null 2>&1 || true
sleep 1
cd /opt/shortener
sudo rm -f /tmp/shortener-up.exit
nohup sudo bash -c 'docker compose up -d --build > /tmp/shortener-up.log 2>&1; echo $? > /tmp/shortener-up.exit' >/dev/null 2>&1 < /dev/null &
echo "build started in background"
REMOTE

printf 'Building app images on the app VM (first build takes several minutes)'
BUILD_OK=0
BUILD_RC=""
for _ in $(seq 1 300); do
  RC="$(ssh "${SSH_OPTS[@]}" "dev@${APP_IP}" 'cat /tmp/shortener-up.exit 2>/dev/null || true' 2>/dev/null || true)"
  if [ -n "$RC" ]; then
    BUILD_OK=1
    BUILD_RC="$RC"
    break
  fi
  printf '.'
  sleep 5
done
(( BUILD_OK == 1 )) || die "compose build did not finish in 25 minutes"
if [ "$BUILD_RC" = "0" ]; then
  printf ' done\n'
else
  printf ' compose exited %s; checking the running stack\n' "$BUILD_RC"
  ssh "${SSH_OPTS[@]}" "dev@${APP_IP}" 'tail -n 10 /tmp/shortener-up.log' || true
fi

step "Build and start autoscaler service"
ssh "${SSH_OPTS[@]}" "dev@${APP_IP}" 'cd /opt/shortener && sudo mkdir -p bin && sudo docker run --rm -v /opt/shortener:/src -w /src -v /opt/shortener/bin:/out golang:1.27.5 sh -c "CGO_ENABLED=0 go build -o /out/autoscaler ./cmd/autoscaler" && sudo chmod 755 bin/autoscaler && sudo cp infra/gcp/shortener-autoscaler.service /etc/systemd/system/shortener-autoscaler.service && sudo systemctl daemon-reload && sudo systemctl enable shortener-autoscaler >/dev/null && sudo systemctl restart shortener-autoscaler'

step "Wait for app health"
APP_OK=0
for _ in $(seq 1 60); do
  if ssh "${SSH_OPTS[@]}" "dev@${APP_IP}" 'curl -fsS --max-time 3 http://127.0.0.1:8080/healthz' >/dev/null 2>&1; then
    APP_OK=1
    break
  fi
  sleep 2
done
(( APP_OK == 1 )) || die "app health did not become ready over the SSH tunnel"
printf 'app health ok\n'

step "Wait for Envoy backend membership"
MEM_OK=0
for _ in $(seq 1 30); do
  MEMBERS="$(ssh "${SSH_OPTS[@]}" "dev@${APP_IP}" 'curl -fsS --max-time 3 http://127.0.0.1:9901/stats | grep membership_healthy' 2>/dev/null || true)"
  if printf '%s\n' "$MEMBERS" | grep -Eq 'cluster\.auth\.membership_healthy: [1-9]' &&
     printf '%s\n' "$MEMBERS" | grep -Eq 'cluster\.gateway\.membership_healthy: [1-9]' &&
     printf '%s\n' "$MEMBERS" | grep -Eq 'cluster\.links\.membership_healthy: [1-9]'; then
    MEM_OK=1
    break
  fi
  sleep 2
done
(( MEM_OK == 1 )) || die "Envoy backends did not become healthy"
printf 'backend membership ok\n'

step "Wait for DNS for ${DOMAIN}"
dns_matches() {
  if command -v getent >/dev/null 2>&1; then
    getent hosts "$DOMAIN" 2>/dev/null | grep -q "$EDGE_IP"
  else
    nslookup "$DOMAIN" 2>/dev/null | grep -q "$EDGE_IP"
  fi
}
DNS_OK=0
for _ in $(seq 1 45); do
  if dns_matches; then DNS_OK=1; break; fi
  sleep 2
done
(( DNS_OK == 1 )) || die "DNS for $DOMAIN did not resolve to $EDGE_IP"

step "Issue or reuse the Let's Encrypt certificate on the edge VM"
ssh "${SSH_OPTS[@]}" "dev@${EDGE_IP}" "bash -s -- '$DOMAIN' '$CERTBOT_EMAIL'" <<'REMOTE'
set -euo pipefail
DOMAIN="$1"
EMAIL="$2"
if ! sudo test -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem"; then
  echo "Requesting Let's Encrypt certificate for $DOMAIN"
  sudo docker rm -f shortener-edge >/dev/null 2>&1 || true
  sudo docker run --rm -p 80:80 -v /etc/letsencrypt:/etc/letsencrypt -v /var/lib/letsencrypt:/var/lib/letsencrypt certbot/certbot certonly --standalone --non-interactive --agree-tos --email "$EMAIL" --cert-name "$DOMAIN" -d "$DOMAIN" --key-type rsa --rsa-key-size 2048
fi
if ! sudo test -f "/etc/letsencrypt/live/$DOMAIN/privkey-rsa.pem"; then
  sudo docker run --rm --entrypoint sh -v /etc/letsencrypt:/etc/letsencrypt certbot/certbot -c "openssl pkey -in /etc/letsencrypt/live/$DOMAIN/privkey.pem -traditional -out /etc/letsencrypt/live/$DOMAIN/privkey-rsa.pem"
fi
REMOTE

step "Render, validate, and start edge Envoy"
sed -e "s|__APP_IP__|${APP_PRIVATE_IP}|g" -e "s|__DOMAIN__|${DOMAIN}|g" "$HERE/edge/envoy.yaml" > "$TMP/envoy.yaml"
scp "${SSH_OPTS[@]}" "$TMP/envoy.yaml" "dev@${EDGE_IP}:/tmp/shortener-edge-envoy.yaml" >/dev/null
ssh "${SSH_OPTS[@]}" "dev@${EDGE_IP}" 'bash -s' <<'REMOTE'
set -euo pipefail
sudo mkdir -p /opt/shortener-edge
sudo mv /tmp/shortener-edge-envoy.yaml /opt/shortener-edge/envoy.yaml
if ! sudo docker run --rm --user 0:0 -e ENVOY_UID=0 -v /opt/shortener-edge:/cfg:ro -v /etc/letsencrypt:/etc/letsencrypt:ro envoyproxy/envoy:v1.39.6 --mode validate -c /cfg/envoy.yaml > /tmp/shortener-envoy-validate.log 2>&1; then
  tail -n 12 /tmp/shortener-envoy-validate.log
  exit 1
fi
sudo docker rm -f shortener-edge >/dev/null 2>&1 || true
sudo docker run -d --name shortener-edge --restart unless-stopped --user 0:0 -e ENVOY_UID=0 -p 80:80 -p 443:443 -p 127.0.0.1:9901:9901 -v /opt/shortener-edge/envoy.yaml:/etc/envoy/envoy.yaml:ro -v /etc/letsencrypt:/etc/letsencrypt:ro envoyproxy/envoy:v1.39.6 -c /etc/envoy/envoy.yaml --log-level info >/dev/null
sleep 2
sudo docker ps --filter name=shortener-edge --format '{{.Names}} {{.Status}}'
REMOTE

step "Wait for public HTTPS health"
HTTPS_OK=0
for _ in $(seq 1 45); do
  if curl -fsS --max-time 5 "https://$DOMAIN/healthz" >/dev/null 2>&1; then HTTPS_OK=1; break; fi
  sleep 2
done
(( HTTPS_OK == 1 )) || die "public HTTPS health did not become ready"

printf '\nGCP is up. Public URL: https://%s\n' "$DOMAIN"
printf 'Admin login and password: %s\n' "$CONFIG_DIR/admin.txt"
printf 'Tear down when done: bash infra/gcp/down.sh\n'
