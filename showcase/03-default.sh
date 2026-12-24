#!/usr/bin/env bash
# Showcase scene 3: default full-stack load (redirects + logins, all three services).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
bash loadtest/run.sh reset
exec bash loadtest/run.sh default
