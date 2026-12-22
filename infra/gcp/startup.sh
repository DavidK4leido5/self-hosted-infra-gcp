#!/usr/bin/env bash
set -euo pipefail

if [ -f /var/lib/shortener-bootstrap-done ]; then
  exit 0
fi

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io docker-compose-v2 ca-certificates curl
systemctl enable --now docker
usermod -aG docker dev 2>/dev/null || true
touch /var/lib/shortener-bootstrap-done
