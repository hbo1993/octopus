# ADR-0012: Authentication (OIDC SSO) and authorization (policy table + RLS)

- **Status:** Accepted (product owner, 2026-12-08)
- **Related:** SECURITY.md §3–5, ADR-0001

## Decision
- **OIDC Authorization Code + PKCE** with the organization IdP (Entra ID or Google Workspace — open decision U5); MFA at the IdP; server-side sessions (opaque httpOnly cookie, SameSite=Lax, CSRF token).
- Organization-level permissions (workspace creation, organization reviewer) from IdP groups.
- **Authorization in-app:** membership check per request (shared visibility) + declarative **command × role policy table** enforced in the command bus for every caller (UI, Change Set apply, AI, import).
- **PostgreSQL RLS** forced on all tenant tables as an independent isolation layer; `octopus_app` without `BYPASSRLS`; `set_config('app.workspace_id', $1, true)` and `app.user_id` per transaction (bound parameters); policies split per command (WITH CHECK on writes); views `security_invoker`.

## Alternatives
- **Hosted auth (Auth0, Clerk):** extra processor of identity data; the organization IdP suffices.
- **External policy engines (OPA, Cedar, OpenFGA):** valuable for fine-grained ACLs, which the product explicitly excludes; a table suffices.

## Consequences
+ Simple, testable, two independent isolation layers. − RLS adds care with pooling (transaction-local settings only), background jobs (IDs-only job table, `SECURITY DEFINER` dequeue, per-job context) and `LISTEN` (dedicated connection, per-workspace channels).
