# ADR-0024: Deploy to Azure Container Apps from CI on main

- **Status:** Accepted by the product owner (2026-12-17)
- **Related:** ADR-0001, ADR-0016, ADR-0023; setup in `docs/DEPLOYMENT.md`

## Context
Octopus ran only on developers' machines. The product owner has an Azure resource group and wants
every change merged to `main` deployed there automatically. The repository had no CI workflow,
no container images and no production sign-in.

## Decision
- **Hosting:** Azure Container Apps. `octopus-web` (nginx) is the only public endpoint: it serves
  the built app with a strict Content Security Policy and forwards `/api` and `/auth` to
  `octopus-api`, which has internal ingress only. The browser sees one origin, as with the Vite
  dev proxy, so cookies and CSRF work unchanged.
- **Database:** Azure Database for PostgreSQL Flexible Server 17. The administrator login is used
  only by the migrate job; `apps/api/scripts/bootstrap_db.py` recreates the local role model
  (`octopus_owner`, `octopus_migrator`, `octopus_app` without BYPASSRLS) without a superuser.
- **Infrastructure as code:** Bicep in `infra/azure/`: `registry.bicep` (registry and the apps'
  pull identity) and `main.bicep` (everything else).
- **Release order:** build and push images, update infrastructure with the apps on their current
  images, run migrations in a Container Apps job, then switch the apps to the new images. A failed
  migration leaves the previous release running.
- **CI login to Azure:** GitHub OIDC federated credential bound to the `production` environment
  (deployments from `main` only); no Azure secret is stored in GitHub.
- **Sign-in:** Microsoft Entra ID. Entra sends no `email_verified` claim, so the API also accepts
  Entra's optional `xms_edov` claim (the tenant has verified the e-mail's domain) as proof that
  the address is verified, only from the configured issuer and never when `email_verified` is
  explicitly false. Both are strict booleans; anything else is refused as before. Entra sends
  `email` only for accounts with a mailbox, so for an account without one the API uses its
  `upn` (sign-in name) instead: only from the configured Entra tenant, never for guests
  (`#EXT#`), and only when it has the form of an address. Entra requires a UPN's domain to be
  one the tenant has verified.
- **Secrets:** GitHub environment secrets passed as secure Bicep parameters into Container Apps
  secrets. The API holds only the app-role database URL, the session and sign-in secrets and the
  Anthropic key; the migrator and administrator credentials exist only in the migrate job.
- **Deploy identity:** Contributor on the resource group, plus permission to grant AcrPull to
  service principals only (a role assignment condition). Deployments are off until the
  repository variable `OCTOPUS_DEPLOY` is `true`.
- **Workspace creators:** `OCTOPUS_WORKSPACE_CREATORS` takes exact addresses and whole domains
  (`*@unit8.co`, matching that exact domain only); a bare `*` is still refused in production.
- **Octopus AI:** on when an Anthropic API key is set, with Claude Sonnet (`claude-sonnet-5-5`) as
  the default model, changeable through a GitHub variable.

## Consequences
- Every push to `main` that passes CI is live minutes later; pull requests run CI only.
- The database accepts connections from any Azure-hosted service (with TLS and strong passwords)
  until private networking is added; see the backlog.
- Workspace content reaches Anthropic when Octopus AI or Claude import is used (ADR-0023).
- Migrations only move forward; rolling back code that needs an older schema needs a new migration.
