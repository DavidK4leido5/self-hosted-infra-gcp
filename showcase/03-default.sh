#!/usr/bin/env bash
# Showcase scene 3: default gateway+links load, capped at two workers per pool.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
bash loadtest/run.sh reset
exec bash loadtest/run.sh default
