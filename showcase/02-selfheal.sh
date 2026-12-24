#!/usr/bin/env bash
# Showcase scene 2: delete the links worker and watch controller self-heal.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
bash loadtest/run.sh reset
exec bash loadtest/run.sh selfheal
