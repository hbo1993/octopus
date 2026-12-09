#!/usr/bin/env bash
# Portable CI for Octopus. Runs locally or on any CI runner with uv, pnpm and Docker.
# Requires the local Postgres (`make up`) for API tests. Synthetic data only.
# Set OCTOPUS_CI_E2E=1 to also run Playwright (needs API + web servers running).
set -euo pipefail
cd "$(dirname "$0")/.."

step() { printf '\n==> %s\n' "$*"; }

step "API: lint";       uv --directory apps/api run ruff check .
step "API: format";     uv --directory apps/api run ruff format --check .
step "API: types";      uv --directory apps/api run pyright
step "API: tests";      uv --directory apps/api run pytest -q
step "API: OpenAPI drift"
uv --directory apps/api run python scripts/export_openapi.py
git diff --exit-code -- apps/api/openapi.json || { echo "openapi.json is stale: run 'make openapi' and 'pnpm --dir apps/web gen:api'"; exit 1; }

step "Web: install";    pnpm --dir apps/web install --frozen-lockfile
step "Web: lint";       pnpm --dir apps/web lint
step "Web: types";      pnpm --dir apps/web typecheck
step "Web: unit tests"; pnpm --dir apps/web test
step "Web: build";      pnpm --dir apps/web build
step "Web: production build guard"; pnpm --dir apps/web test:build

if [[ "${OCTOPUS_CI_E2E:-0}" == "1" ]]; then
  step "Web: e2e";      pnpm --dir apps/web exec playwright test
fi

step "CI passed"
