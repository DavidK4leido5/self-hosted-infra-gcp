#!/usr/bin/env bash
# Showcase scene 2: delete one worker and watch controller self-heal.
# Default pool is links; pass `gateway` to run the gateway variant.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
bash loadtest/run.sh reset
exec bash loadtest/run.sh selfheal "${1:-links}"
