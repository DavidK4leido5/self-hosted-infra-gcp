#!/usr/bin/env bash
# Tear down every billable GCP resource for this deployment. Run from Git Bash:
#   bash infra/gcp/down.sh
# Keeps the free Neon database, local credentials, SSH keys, and Terraform state.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

die() { printf 'error: %s\n' "$*" >&2; exit 1; }

command -v terraform >/dev/null || die "terraform not found"
command -v gcloud >/dev/null || die "gcloud not found"
[ -f "$HERE/terraform.tfstate" ] || echo "warning: $HERE/terraform.tfstate not found; destroy may not find resources" >&2

cd "$HERE"
export TF_VAR_access_token="$(gcloud auth print-access-token)"
if [ ! -d .terraform ]; then
  terraform init -input=false -no-color >/dev/null
fi

echo "Destroying GCP VMs, disks, network, firewall rules, and the static IP..."
terraform destroy -auto-approve -input=false -no-color | tail -n 20

echo
echo "GCP compute resources are destroyed. The managed Neon database, local credentials,"
echo "SSH keys, and infra/gcp/terraform.tfstate are kept for the next up.sh run."
echo
echo "Run up.sh when you want the stack again."
