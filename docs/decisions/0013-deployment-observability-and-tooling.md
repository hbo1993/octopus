# ADR-0013: Deployment, observability and engineering tooling

- **Status:** Accepted (product owner, 2026-12-08)
- **Related:** ARCHITECTURE.md §9, §12–§14, SECURITY.md §9

## Decision
- **Current scope (PO decision 2026-12-08):** local Docker Compose only; mock OIDC; local git; portable CI scripts; OpenTelemetry interfaces with local exporters. No external infrastructure or paid resources without approval. Everything below applies once hosting is agreed.
- **One container image** (roles `api`, `worker`); static frontend served by the API or a CDN in the same region; **managed PostgreSQL**; managed container platform in an approved EU/CH region of the organization's cloud (open decision U4). Terraform for infrastructure. No Kubernetes until needed.
- Environments: `dev` (synthetic, auto-deploy), `staging` (synthetic, tagged), `production` (only after real-data approvals; manual gate).
- **Observability:** structured JSON logs and **OpenTelemetry** traces/metrics to an approved backend (open decision U6); **no record content, prompts or completions** in telemetry; AI usage metrics (tokens, model, latency, cost) per workspace.
- **Tooling:** `uv`, `ruff`, `pyright` strict, `pytest` (+ Testcontainers PostgreSQL); `pnpm`, `eslint`, `tsc` strict, `vitest`, Playwright + axe; `just` task runner; gitleaks, pip-audit, pnpm audit, image scanning; OpenAPI diff gate.
- **CI/CD** defined as portable scripts invoked by the organization's CI (open decision U5); AI evals nightly with a cost cap.

## Alternatives
- Kubernetes from day one (ops cost); SaaS APM with payload capture (data leakage risk); separate frontend hosting outside region (unnecessary).

## Consequences
+ Low operational load, region control. − Platform-specific Terraform modules once the cloud is chosen.
