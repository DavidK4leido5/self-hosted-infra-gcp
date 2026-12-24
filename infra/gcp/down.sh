#!/usr/bin/env bash
# Tear down every billable GCP resource for this deployment. Run from Git Bash:
#   bash infra/gcp/down.sh
# Stops the manager controller, deletes controller-created worker VMs, then
# destroys the Terraform-managed NLB, ingress/manager VMs, and network resources.
# Keeps the managed Neon database, local credentials, SSH keys, Terraform state.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SSH_KEY="${SHORTENER_SSH_KEY:-$HOME/.ssh/shortener_gcp}"
DEFAULT_ZONE="asia-southeast1-b"
SSH_OPTS=(-i "$SSH_KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=30)

die() { printf 'error: %s\n' "$*" >&2; exit 1; }

command -v terraform >/dev/null || die "terraform not found"
command -v gcloud >/dev/null || die "gcloud not found"
[ -f "$HERE/terraform.tfstate" ] || echo "warning: $HERE/terraform.tfstate not found; destroy may not find resources" >&2

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

cd "$HERE"
export TF_VAR_access_token="$(gcloud auth print-access-token)"
if [ ! -d .terraform ]; then
  terraform init -input=false -no-color >/dev/null
fi

ZONE="$(terraform output -raw zone 2>/dev/null | tr -d '\r' || true)"
ZONE="${ZONE:-$DEFAULT_ZONE}"
MANAGER_IP="$(terraform output -raw manager_ip 2>/dev/null | tr -d '\r' || true)"

# Stop the controller first so it cannot recreate workers while we tear down.
if [ -n "$MANAGER_IP" ] && [ -f "$SSH_KEY" ]; then
  echo "Stopping the controller on manager $MANAGER_IP..."
  if ! ssh "${SSH_OPTS[@]}" "dev@$MANAGER_IP" 'sudo systemctl stop shortener-controller >/dev/null 2>&1' >/dev/null 2>&1; then
    echo "warning: could not stop shortener-controller over SSH; stopping the manager VM to prevent worker recreation" >&2
    if ! gcloud compute instances stop shortener-manager --zone="$ZONE" --quiet >/dev/null 2>&1; then
      echo "warning: could not stop the manager VM; the controller may recreate workers during teardown" >&2
    fi
  fi
else
  echo "No manager IP or SSH key available; skipping controller stop."
fi

# Controller-created workers carry shortener-managed=true. Also catch the
# shortener-<pool>-<suffix> name pattern in case labels are missing.
WORKERS="$TMP/workers.txt"
: > "$WORKERS"
if ! gcloud compute instances list --zones="$ZONE" --filter='labels.shortener-managed=true' --format='value(name)' 2>/dev/null | tr -d '\r' > "$WORKERS"; then
  echo "warning: could not list labelled worker VMs" >&2
  : > "$WORKERS"
fi
gcloud compute instances list --zones="$ZONE" --format='value(name)' 2>/dev/null | tr -d '\r' | awk '$1 ~ /^shortener-(gateway|auth|links)-/ {print $1}' >> "$WORKERS" || true
sort -u -o "$WORKERS" "$WORKERS"

WORKER_COUNT=0
while IFS= read -r name; do
  name="$(printf '%s' "$name" | tr -d '\r')"
  [ -n "$name" ] || continue
  WORKER_COUNT=$((WORKER_COUNT + 1))
  echo "Deleting controller-created worker $name (zone $ZONE)..."
  gcloud compute instances delete "$name" --zone="$ZONE" --quiet >/dev/null
done < "$WORKERS"
if (( WORKER_COUNT == 0 )); then
  echo "No controller-created worker VMs found in $ZONE."
else
  echo "Deleted $WORKER_COUNT controller-created worker VM(s)."
fi

echo "Destroying Terraform-managed NLB, ingress VMs, manager VM, VPC, subnet, router, NAT, firewall rules, and anycast IP..."
terraform destroy -auto-approve -input=false -no-color | tail -n 20

echo
echo "GCP compute resources are destroyed. The managed Neon database, local credentials,"
echo "SSH keys, and infra/gcp/terraform.tfstate are kept for the next up.sh run."
echo
echo "Run up.sh when you want the stack again."
