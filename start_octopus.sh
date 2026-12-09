#!/usr/bin/env bash
# Start Octopus locally: Docker (Colima), Postgres + mock OIDC, dependencies,
# migrations, API (:8000) and web (:5173). Synthetic data only.
# Usage: ./start_octopus.sh [--no-open]
set -euo pipefail
cd "$(dirname "$0")"

OPEN_BROWSER=1
[[ "${1:-}" == "--no-open" ]] && OPEN_BROWSER=0

APP_URL="http://localhost:5173"
step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
die()  { printf '\033[31mError:\033[0m %s\n' "$*" >&2; exit 1; }
port_in_use() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

step "Checking prerequisites"
for cmd in docker uv pnpm; do
  command -v "$cmd" >/dev/null || die "'$cmd' is not installed (see README.md › Prerequisites)."
done

if ! docker info >/dev/null 2>&1; then
  if command -v colima >/dev/null; then
    step "Starting Colima (Docker)"
    colima start
  else
    die "Docker is not running. Start Docker Desktop or install Colima (brew install colima)."
  fi
fi

[[ -f .env ]] || { step "Creating .env from .env.example"; cp .env.example .env; }

step "Installing dependencies"
uv --directory apps/api sync --quiet
pnpm --dir apps/web install --frozen-lockfile --silent

step "Starting PostgreSQL and mock OIDC"
docker compose up -d --wait

step "Applying database migrations"
uv --directory apps/api run alembic upgrade head

API_RUNNING=0; WEB_RUNNING=0
port_in_use 8000 && API_RUNNING=1
port_in_use 5173 && WEB_RUNNING=1

PIDS=()
cleanup() {
  ((${#PIDS[@]})) && kill "${PIDS[@]}" 2>/dev/null || true
  printf '\nOctopus stopped. Database and mock OIDC keep running (stop them with: make down).\n'
}
trap cleanup EXIT INT TERM

if ((API_RUNNING)); then
  echo "API already running on :8000 — reusing it."
else
  step "Starting API on :8000"
  uv --directory apps/api run uvicorn octopus.main:create_app --factory --reload \
    --host 127.0.0.1 --port 8000 &
  PIDS+=($!)
fi

if ((WEB_RUNNING)); then
  echo "Web already running on :5173 — reusing it."
else
  step "Starting web on :5173"
  pnpm --dir apps/web dev &
  PIDS+=($!)
fi

step "Waiting for Octopus to be ready"
for _ in $(seq 1 60); do
  curl -sf "$APP_URL/api/v1/health" >/dev/null 2>&1 && break
  sleep 1
done
curl -sf "$APP_URL/api/v1/health" >/dev/null 2>&1 || die "Octopus did not become healthy within 60 s (see output above)."

cat <<EOF

  Octopus is running:  $APP_URL
  Sign in: type any username (e.g. alice) on the mock login page and click "Sign-in".
  Synthetic data only. Press Ctrl-C to stop the API and web servers.

EOF

((OPEN_BROWSER)) && command -v open >/dev/null && open "$APP_URL"

if ((${#PIDS[@]})); then
  wait
else
  echo "Both servers were already running elsewhere; nothing to keep in the foreground."
  trap - EXIT
fi
