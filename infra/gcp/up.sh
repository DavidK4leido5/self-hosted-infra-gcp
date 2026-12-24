#!/usr/bin/env bash
# Bring the GCP deployment up from a torn-down state. Run from Git Bash:
#   bash infra/gcp/up.sh
# This creates billable GCP resources (managed NLB, two ingress VMs, manager
# VM, NAT, and controller-managed worker VMs) and leaves them running.
# Run down.sh when done.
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

for required in infra/gcp/ingress/envoy.yaml infra/gcp/pools.json compose.manager.yaml observability/prometheus/prometheus.gcp.yml infra/gcp/shortener-controller.service; do
  [ -f "$ROOT/$required" ] || die "missing $required; the ingress/NLB architecture is incomplete"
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

tf_out() { terraform output -raw "$1" | tr -d '\r\n'; }

ANYCAST_IP="$(tf_out anycast_ip)"
LB_DOMAIN="$(tf_out lb_domain)"
MANAGER_IP="$(tf_out manager_ip)"
MANAGER_PRIVATE_IP="$(tf_out manager_private_ip)"
INGRESS_1_NAME="$(tf_out ingress_1_name)"
INGRESS_1_IP="$(tf_out ingress_1_private_ip)"
INGRESS_2_NAME="$(tf_out ingress_2_name)"
INGRESS_2_IP="$(tf_out ingress_2_private_ip)"
PROJECT_ID="$(tf_out project_id)"
REGION="$(tf_out region)"
ZONE="$(tf_out zone)"
NETWORK_NAME="$(tf_out network_name)"
SUBNETWORK_NAME="$(tf_out subnetwork_name)"
WORKER_IMAGE="$(tf_out worker_image)"
WORKER_SERVICE_ACCOUNT="$(tf_out worker_sa_email)"
WORKER_TAG="$(tf_out worker_tag)"
CERT_DIR="/etc/letsencrypt/live/$LB_DOMAIN"

# OpenSSH -J does not pass -i to the jump host, so build the jump explicitly
# with the same key and options used for direct manager SSH.
ingress_ssh() {
  local ip="$1"
  shift
  local proxy="ssh" quoted_arg quoted_jump
  for opt in "${SSH_OPTS[@]}"; do
    printf -v quoted_arg '%q' "$opt"
    proxy+=" $quoted_arg"
  done
  printf -v quoted_jump '%q' "dev@$MANAGER_IP"
  ssh "${SSH_OPTS[@]}" -o "ProxyCommand=${proxy} -W %h:%p ${quoted_jump}" "dev@$ip" "$@"
}

step "Public NLB https://${LB_DOMAIN} (${ANYCAST_IP}); manager ${MANAGER_IP} (${MANAGER_PRIVATE_IP}); ingress ${INGRESS_1_NAME}=${INGRESS_1_IP}, ${INGRESS_2_NAME}=${INGRESS_2_IP}"

wait_ready() {
  local label="$1" ip="$2" via_jump="$3" tries=0
  printf 'Waiting for SSH and Docker bootstrap on %s (%s)' "$label" "$ip"
  while (( tries < 180 )); do
    if [ "$via_jump" = "1" ]; then
      if ingress_ssh "$ip" 'test -f /var/lib/shortener-bootstrap-done && docker --version >/dev/null 2>&1' >/dev/null 2>&1; then
        printf ' ready\n'
        return 0
      fi
    else
      if ssh "${SSH_OPTS[@]}" "dev@$ip" 'test -f /var/lib/shortener-bootstrap-done && docker --version >/dev/null 2>&1' >/dev/null 2>&1; then
        printf ' ready\n'
        return 0
      fi
    fi
    printf '.'
    sleep 4
    tries=$((tries + 1))
  done
  printf '\n'
  die "timed out waiting for SSH/bootstrap on ${label} (${ip})"
}
wait_ready manager "$MANAGER_IP" 0
wait_ready "$INGRESS_1_NAME" "$INGRESS_1_IP" 1
wait_ready "$INGRESS_2_NAME" "$INGRESS_2_IP" 1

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

step "Render Prometheus config for both ingress Envoy admin endpoints"
sed -e "s|__INGRESS_1_PRIVATE_IP__|${INGRESS_1_IP}|g" -e "s|__INGRESS_2_PRIVATE_IP__|${INGRESS_2_IP}|g" "$ROOT/observability/prometheus/prometheus.gcp.yml" > "$TMP/prometheus.gcp.yml"
if grep -Eq '__INGRESS_[12]_PRIVATE_IP__|__MANAGER_IP__|__DOMAIN__|__LB_PRIVATE_IP__' "$TMP/prometheus.gcp.yml"; then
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
    printf 'DATABASE_URL="%s"\n' "$ESCAPED_DSN"
    printf 'COOKIE_SECURE=true\n'
    printf 'POOLS_CONFIG=/opt/shortener/infra/gcp/pools.json\n'
    printf 'ARTIFACTS_DIR=/opt/shortener/artifacts\n'
    printf 'PROMETHEUS_URL=http://127.0.0.1:9090\n'
    printf 'XDS_LISTEN=0.0.0.0:18000\n'
    printf 'HTTP_LISTEN=0.0.0.0:8080\n'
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

step "Wait for controller readiness (pools and gateway sidecars are bootstrapping)"
CTRL_OK=0
for _ in $(seq 1 180); do
  if ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" 'curl -fsS --max-time 3 http://127.0.0.1:8080/healthz >/dev/null 2>&1 && curl -fsS --max-time 3 http://127.0.0.1:8080/readyz >/dev/null 2>&1'; then
    CTRL_OK=1
    break
  fi
  sleep 5
done
if (( CTRL_OK == 0 )); then
  ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" 'sudo systemctl status shortener-controller --no-pager -l | tail -n 30; echo "--- controller journal ---"; sudo journalctl -u shortener-controller -n 80 --no-pager' || true
  ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" 'curl -sS --max-time 3 http://127.0.0.1:8080/status || true' || true
  die "controller did not become ready within 15 minutes"
fi
printf 'controller ready (healthz and readyz ok)\n'

step "Wait for DNS for ${LB_DOMAIN}"
dns_matches() {
  if command -v getent >/dev/null 2>&1; then
    getent hosts "$LB_DOMAIN" 2>/dev/null | grep -q "$ANYCAST_IP"
  else
    nslookup "$LB_DOMAIN" 2>/dev/null | grep -q "$ANYCAST_IP"
  fi
}
DNS_OK=0
for _ in $(seq 1 60); do
  if dns_matches; then DNS_OK=1; break; fi
  sleep 2
done
(( DNS_OK == 1 )) || die "DNS for $LB_DOMAIN did not resolve to $ANYCAST_IP"

step "Stop any existing ingress Envoy on both ingress VMs"
for ip in "$INGRESS_1_IP" "$INGRESS_2_IP"; do
  ingress_ssh "$ip" 'sudo docker rm -f shortener-ingress >/dev/null 2>&1 || true' >/dev/null 2>&1 || die "could not reach ingress via manager jump at $ip"
done

CERT_REUSE=0
if ingress_ssh "$INGRESS_1_IP" "sudo test -f '$CERT_DIR/fullchain.pem' && sudo test -f '$CERT_DIR/privkey.pem' && sudo openssl x509 -checkend 604800 -noout -in '$CERT_DIR/fullchain.pem' >/dev/null 2>&1" >/dev/null 2>&1; then
  CERT_REUSE=1
  printf 'Reusing valid certificate for %s on %s\n' "$LB_DOMAIN" "$INGRESS_1_NAME"
fi

if (( CERT_REUSE == 0 )); then
  step "Pull certbot image and start temporary port 80 preflight on ${INGRESS_1_NAME}"
  ingress_ssh "$INGRESS_1_IP" 'sudo docker pull certbot/certbot >/dev/null' >/dev/null 2>&1 || die "could not pull certbot image on $INGRESS_1_NAME"
  PREFLIGHT=0
  if ingress_ssh "$INGRESS_1_IP" 'sudo docker pull busybox:1.36 >/dev/null 2>&1 && sudo docker run -d --rm --name shortener-cert-preflight --network host busybox:1.36 httpd -f -p 80 -h /tmp >/dev/null' >/dev/null 2>&1; then
    PREFLIGHT=1
  else
    ingress_ssh "$INGRESS_1_IP" 'sudo docker rm -f shortener-cert-preflight >/dev/null 2>&1 || true' >/dev/null 2>&1 || true
    printf 'warning: could not start certificate preflight listener; relying on certbot retries\n' >&2
  fi
  if (( PREFLIGHT == 1 )); then
    step "Wait for NLB port 80 to route to ${INGRESS_1_NAME}"
    PRE_OK=0
    for _ in $(seq 1 60); do
      if curl -sS -o /dev/null --max-time 3 "http://$LB_DOMAIN/" 2>/dev/null; then PRE_OK=1; break; fi
      sleep 2
    done
    if (( PRE_OK == 0 )); then
      ingress_ssh "$INGRESS_1_IP" 'sudo docker rm -f shortener-cert-preflight >/dev/null 2>&1 || true' >/dev/null 2>&1 || true
      die "NLB did not route port 80 to $INGRESS_1_NAME within 2 minutes"
    fi
    printf 'NLB port 80 health check routing ok\n'
  fi

  step "Issue the Let's Encrypt certificate on ${INGRESS_1_NAME}"
  if ! ingress_ssh "$INGRESS_1_IP" "bash -s -- '$LB_DOMAIN' '$CERTBOT_EMAIL'" <<'REMOTE'
set -euo pipefail
DOMAIN="$1"
EMAIL="$2"
LIVE="/etc/letsencrypt/live/$DOMAIN"
sudo docker rm -f shortener-cert-preflight >/dev/null 2>&1 || true
cert_ok=0
for attempt in 1 2 3 4; do
  echo "Requesting Let's Encrypt certificate for $DOMAIN (attempt $attempt)"
  if sudo docker run --rm --network host -v /etc/letsencrypt:/etc/letsencrypt -v /var/lib/letsencrypt:/var/lib/letsencrypt certbot/certbot certonly --standalone --non-interactive --agree-tos --email "$EMAIL" --cert-name "$DOMAIN" -d "$DOMAIN" --key-type rsa --rsa-key-size 2048; then
    cert_ok=1
    break
  fi
  echo "certbot attempt $attempt failed; retrying in 10s" >&2
  sleep 10
done
[ "$cert_ok" = 1 ] || { echo "certbot failed after retries" >&2; exit 1; }
sudo test -f "$LIVE/fullchain.pem"
sudo test -f "$LIVE/privkey.pem"
echo "certificate ready for $DOMAIN"
REMOTE
  then
    die "certbot did not issue a certificate for $LB_DOMAIN on $INGRESS_1_NAME"
  fi
fi

ingress_ssh "$INGRESS_1_IP" "sudo test -f '$CERT_DIR/fullchain.pem' && sudo test -f '$CERT_DIR/privkey.pem'" >/dev/null 2>&1 || die "certificate files are missing on $INGRESS_1_NAME"

step "Copy certificate from ${INGRESS_1_NAME} to ${INGRESS_2_NAME} via manager jump"
ingress_ssh "$INGRESS_1_IP" "sudo tar -C '$CERT_DIR' -chf - fullchain.pem privkey.pem" > "$TMP/ingress-certs.tar"
[ -s "$TMP/ingress-certs.tar" ] || die "certificate archive from $INGRESS_1_NAME is empty"
ingress_ssh "$INGRESS_2_IP" "sudo mkdir -p '$CERT_DIR' && sudo chmod 0700 '$CERT_DIR' && sudo rm -f '$CERT_DIR/fullchain.pem' '$CERT_DIR/privkey.pem' && sudo tar -C '$CERT_DIR' -xf - && sudo chmod 0600 '$CERT_DIR/fullchain.pem' '$CERT_DIR/privkey.pem'" < "$TMP/ingress-certs.tar"

step "Pull Envoy image on both ingress VMs"
for ip in "$INGRESS_1_IP" "$INGRESS_2_IP"; do
  ingress_ssh "$ip" 'sudo docker pull envoyproxy/envoy:v1.39.6 >/dev/null' >/dev/null 2>&1 || die "could not pull Envoy image on $ip"
done

step "Render, validate, and start Envoy on both ingress VMs"
sed -e "s|__MANAGER_IP__|${MANAGER_PRIVATE_IP}|g" -e "s|__DOMAIN__|${LB_DOMAIN}|g" "$HERE/ingress/envoy.yaml" > "$TMP/ingress-envoy.yaml"
if grep -Eq '__MANAGER_IP__|__DOMAIN__|__LB_PRIVATE_IP__' "$TMP/ingress-envoy.yaml"; then
  die "ingress Envoy template still contains an unresolved placeholder"
fi
for ip in "$INGRESS_1_IP" "$INGRESS_2_IP"; do
  ingress_ssh "$ip" 'cat > /tmp/shortener-ingress-envoy.yaml' < "$TMP/ingress-envoy.yaml"
  ingress_ssh "$ip" 'bash -s' <<'REMOTE'
set -euo pipefail
sudo mkdir -p /opt/shortener-ingress
sudo install -m 0644 /tmp/shortener-ingress-envoy.yaml /opt/shortener-ingress/envoy.yaml
rm -f /tmp/shortener-ingress-envoy.yaml
if ! sudo docker run --rm --user 0:0 -e ENVOY_UID=0 -v /opt/shortener-ingress:/cfg:ro -v /etc/letsencrypt:/etc/letsencrypt:ro envoyproxy/envoy:v1.39.6 --mode validate -c /cfg/envoy.yaml > /tmp/shortener-envoy-validate.log 2>&1; then
  tail -n 20 /tmp/shortener-envoy-validate.log
  exit 1
fi
sudo docker rm -f shortener-ingress >/dev/null 2>&1 || true
sudo docker run -d --name shortener-ingress --restart unless-stopped --network host --user 0:0 -e ENVOY_UID=0 \
  -v /opt/shortener-ingress/envoy.yaml:/etc/envoy/envoy.yaml:ro \
  -v /etc/letsencrypt:/etc/letsencrypt:ro \
  envoyproxy/envoy:v1.39.6 -c /etc/envoy/envoy.yaml --log-level info >/dev/null
sleep 2
sudo docker ps --filter name=shortener-ingress --format '{{.Names}} {{.Status}}'
REMOTE
done

step "Wait for NLB public HTTPS health at https://${LB_DOMAIN}/healthz"
HTTPS_OK=0
for _ in $(seq 1 120); do
  if curl -fsS --max-time 5 "https://$LB_DOMAIN/healthz" >/dev/null 2>&1; then HTTPS_OK=1; break; fi
  sleep 2
done
(( HTTPS_OK == 1 )) || die "public HTTPS health did not become ready"

step "Re-check controller readiness after ingress starts"
CTRL2_OK=0
for _ in $(seq 1 30); do
  if ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" 'curl -fsS --max-time 3 http://127.0.0.1:8080/healthz >/dev/null 2>&1 && curl -fsS --max-time 3 http://127.0.0.1:8080/readyz >/dev/null 2>&1'; then
    CTRL2_OK=1
    break
  fi
  sleep 2
done
(( CTRL2_OK == 1 )) || die "controller readiness check failed after ingress start"
printf 'controller readiness ok\n'

# The anycast IP is released on down, so a fresh up gets a new host. Refresh the
# Pages API_URL when gh is available; otherwise the dashboard points at the old host.
if [ "${SKIP_DASHBOARD_UPDATE:-0}" != "1" ] && command -v gh >/dev/null 2>&1; then
  PAGES_REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || true)"
  if [ -n "$PAGES_REPO" ] && gh variable set API_URL --repo "$PAGES_REPO" --body "https://${LB_DOMAIN}/dashboard/snapshot" >/dev/null 2>&1; then
    printf 'Dashboard API_URL set to https://%s/dashboard/snapshot\n' "$LB_DOMAIN"
    if gh workflow run dashboard-pages.yml --repo "$PAGES_REPO" --ref "$(git -C "$ROOT" symbolic-ref --short -q HEAD || printf main)" >/dev/null 2>&1; then
      printf 'Dashboard Pages rebuild triggered.\n'
    else
      printf 'warning: API_URL updated, but the Pages rebuild could not be triggered; run the dashboard-pages workflow manually.\n' >&2
    fi
  else
    printf 'warning: could not update the GitHub Pages API_URL; set it to https://%s/dashboard/snapshot and rerun dashboard-pages.yml.\n' "$LB_DOMAIN" >&2
  fi
else
  printf 'note: skipped GitHub Pages API_URL update; set it to https://%s/dashboard/snapshot and rerun dashboard-pages.yml.\n' "$LB_DOMAIN" >&2
fi

printf '\nGCP is up. Public URL: https://%s\n' "$LB_DOMAIN"
printf 'NLB anycast IP: %s (TCP 80/443 -> %s, %s)\n' "$ANYCAST_IP" "$INGRESS_1_NAME" "$INGRESS_2_NAME"
printf 'Manager SSH: ssh -i "%s" dev@%s\n' "$SSH_KEY" "$MANAGER_IP"
printf 'Ingress SSH (through manager; ProxyCommand passes the key to the jump host):\n'
printf '  ssh -i "%s" -o "ProxyCommand=ssh -i %s -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -W %%h:%%p dev@%s" dev@%s\n' "$SSH_KEY" "$SSH_KEY" "$MANAGER_IP" "$INGRESS_1_IP"
printf '  ssh -i "%s" -o "ProxyCommand=ssh -i %s -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -W %%h:%%p dev@%s" dev@%s\n' "$SSH_KEY" "$SSH_KEY" "$MANAGER_IP" "$INGRESS_2_IP"
printf 'Admin login and password: %s\n' "$CONFIG_DIR/admin.txt"
printf '\nOptional SSH tunnel for manager dashboards and ingress Envoy admin:\n'
printf '  ssh -i "%s" -N -L 3000:127.0.0.1:3000 -L 9090:127.0.0.1:9090 -L 9093:127.0.0.1:9093 -L 9901:%s:9901 -L 9902:%s:9901 dev@%s\n' "$SSH_KEY" "$INGRESS_1_IP" "$INGRESS_2_IP" "$MANAGER_IP"
printf '  Grafana: http://127.0.0.1:3000 (admin / local-grafana-password)\n'
printf '  Prometheus: http://127.0.0.1:9090   Alertmanager: http://127.0.0.1:9093\n'
printf '  Ingress Envoy admin: http://127.0.0.1:9901 (ingress-1) and http://127.0.0.1:9902 (ingress-2)\n'
printf 'Tear down when done: bash infra/gcp/down.sh\n'
