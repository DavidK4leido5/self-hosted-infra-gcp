#!/usr/bin/env bash
# Showcase scene 1: gateway autoscale only (clean 1 -> 2 -> 1).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
bash loadtest/run.sh reset
exec bash loadtest/run.sh gateway
