# Octopus

Configurable, graph-first engagement intelligence workspace for consulting teams. See `docs/PRODUCT_SPEC.md`, `docs/ARCHITECTURE.md` and `docs/ROADMAP.md`.

> **Synthetic data only.** Local development uses a mock identity provider and synthetic users. Do not load real client data.

## Prerequisites

- Docker with Compose (e.g. Colima on macOS: `brew install colima docker docker-compose && colima start`)
- [uv](https://docs.astral.sh/uv/) (installs Python 3.13 automatically)
- Node 22+ and pnpm

## Run locally

One command does everything (starts Docker/Colima, installs dependencies, starts Postgres and the mock login server, migrates, runs API and web, opens the browser):

```bash
./start_octopus.sh            # add --no-open to skip opening the browser
```

Or step by step:

```bash
colima start            # if using Colima
make setup              # .env from .env.example, API + web dependencies
make up                 # PostgreSQL 17 (:5432) + mock OIDC (:8080)
make migrate            # apply database migrations
make dev                # API on :8000 and web on :5173 (or: make api / make web)
```

Open **http://localhost:5173**. You are redirected to the mock identity provider: type any username (e.g. `alice`) and click **Sign-in**. The email becomes `<username>@synthetic.test`.

Stop with `Ctrl-C` and `make down`. `make reset-db` deletes the local database volume.

## Tests

| Command | What runs |
|---|---|
| `make test` | API tests (pytest, against a fresh `octopus_test` database; needs `make up`) |
| `make lint` / `make typecheck` | Ruff, Pyright (strict) |
| `pnpm --dir apps/web test` | Web unit tests (Vitest) |
| `make e2e` | Playwright browser tests (needs `make dev` running; first run: `pnpm --dir apps/web exec playwright install chromium`) |
| `make ci` | Portable CI: lint, types, tests, OpenAPI drift and build for API and web (`OCTOPUS_CI_E2E=1` adds e2e) |

After changing API schemas: `make openapi && pnpm --dir apps/web gen:api`.

## Layout

```
apps/api      FastAPI modular monolith (Python 3.13, SQLAlchemy 2, Alembic)
apps/web      React 19 + Vite + TanStack Router/Query + Tailwind v4
infra/        Postgres roles init, mock OIDC config
docs/         Spec, architecture, ADRs, plans
scripts/ci.sh Portable CI
```
