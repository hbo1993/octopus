# Octopus local development. Synthetic data only.
API_DIR := apps/api
WEB_DIR := apps/web
UV := uv --directory $(API_DIR)

.PHONY: help setup up down reset-db migrate api web dev test lint format typecheck openapi check e2e ci

help:
	@echo "Targets: setup up down reset-db migrate api web dev test lint format typecheck openapi check e2e ci"

setup: ## Install API deps (and web deps if present); create .env from example
	@test -f .env || cp .env.example .env
	$(UV) sync
	@if [ -f $(WEB_DIR)/package.json ]; then pnpm --dir $(WEB_DIR) install; else echo "apps/web not present; skipping web setup"; fi

up: ## Start postgres and mock OIDC
	docker compose up -d --wait

down: ## Stop local infrastructure (keeps data volume)
	docker compose down

reset-db: ## Destroy the local database volume (dev data only)
	docker compose down -v

migrate: ## Apply migrations to the dev database (as octopus_migrator -> SET ROLE octopus_owner)
	$(UV) run alembic upgrade head

api: ## Run the API with reload on :8000
	$(UV) run uvicorn octopus.main:create_app --factory --reload --host 127.0.0.1 --port 8000

web: ## Run the web dev server on :5173
	pnpm --dir $(WEB_DIR) dev

dev: ## Run API and web together (web optional)
	@if [ -f $(WEB_DIR)/package.json ]; then \
		trap 'kill 0' INT TERM EXIT; \
		$(MAKE) api & \
		pnpm --dir $(WEB_DIR) dev & \
		wait; \
	else \
		echo "apps/web not present; running API only"; \
		$(MAKE) api; \
	fi

test: ## Run API tests against the octopus_test database (migrated fresh per run)
	$(UV) run pytest

lint: ## Ruff lint + format check
	$(UV) run ruff check .
	$(UV) run ruff format --check .

format:
	$(UV) run ruff format .
	$(UV) run ruff check --fix .

typecheck: ## Pyright strict
	$(UV) run pyright

openapi: ## Write apps/api/openapi.json
	$(UV) run python scripts/export_openapi.py

check: lint typecheck test

e2e: ## Browser tests (requires `make up migrate` and `make dev` running)
	pnpm --dir $(WEB_DIR) exec playwright test

ci: ## Portable CI: lint, types, tests, build for API and web
	./scripts/ci.sh
