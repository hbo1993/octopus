# M1.0 CP1 — Running shell & workspaces Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A locally runnable Octopus where a user signs in through a mock OIDC provider, creates and switches workspaces, manages members with roles, and sees an audit trail — with RLS isolation, the command bus and audit in place from the first persisted operation.

**Architecture:** Modular monolith (`apps/api`, FastAPI) + SPA (`apps/web`, React/Vite). PostgreSQL 17 and a mock OIDC server run in Docker Compose; API and web run on the host for fast reload (`make dev`). All writes go through the command bus; RLS is forced on tenant tables and the app connects as a non-bypass role.

**Tech Stack:** Python 3.13, uv, FastAPI, Pydantic v2, pydantic-settings, SQLAlchemy 2 async + asyncpg, Alembic, Authlib (OIDC client), httpx, pytest + pytest-asyncio; React 19, TypeScript strict, Vite, Tailwind v4 (`@tailwindcss/vite`), shadcn/ui, TanStack Router + Query, openapi-typescript + openapi-fetch, vitest, Playwright; Docker Compose with `postgres:17` and `ghcr.io/navikt/mock-oauth2-server`.

**Spec:** `docs/PRODUCT_SPEC.md` (§4, §10 W01, W02, SEC01, SEC02, SEC03, SEC07), `docs/ARCHITECTURE.md` §1a, §4, §6, `docs/DATA_MODEL.md` §2, `docs/SECURITY.md` §3–5, `docs/ROADMAP.md` (M1.0 CP1).

## Global Constraints
- Synthetic data only; no external network calls except the local mock IdP.
- DB roles: `octopus_owner` (NOLOGIN, owns objects), `octopus_migrator` (LOGIN, `SET ROLE octopus_owner` in Alembic), `octopus_app` (LOGIN, no `BYPASSRLS`). Session settings `app.workspace_id`, `app.user_id` via `set_config(name, :v, true)` with bound parameters. RLS `ENABLE` + `FORCE` on every tenant table; policies fail closed when settings are unset (`current_setting('app.workspace_id', true)`).
- All exposed IDs UUIDv4. Non-members get `404` (Problem Details `type: not_found`) for existing and non-existent workspaces alike.
- Errors: RFC 9457 Problem Details with `type` ∈ {`validation_failed`, `version_conflict`, `forbidden_action`, `not_found`, `confirmation_required`, `unauthenticated`}.
- Audit events store IDs and field keys only — never names, reasons or other values.
- Roles: `viewer` < `editor` < `admin`. Workspace creation is an org-level permission from config `OCTOPUS_WORKSPACE_CREATORS` (comma-separated emails or `*`; dev default `*`).
- Data flag ∈ {`synthetic`, `real`}; CP1 UI only offers `synthetic`; `real` → `synthetic` is never allowed.
- Cookie session: opaque ID, httpOnly, SameSite=Lax, server-side `session` table; CSRF header `X-Octopus-CSRF` (double-submit) on state-changing requests.
- No secrets committed; `.env.example` only.

## Review Focus
1. **Two browser tabs, two users** (mock IdP lets you sign in as anyone): user B must never see workspace A in lists, by URL, or in members/audit — test `test_non_member_gets_404_for_all_workspace_routes`.
2. **Removing or demoting the last admin** must be rejected with `forbidden_action` — test `test_last_admin_cannot_be_removed_or_demoted`.
3. **Handler bug without app-level filter:** a raw query as `octopus_app` under workspace B context returns zero rows of A; with no context returns zero rows — test `test_rls_blocks_cross_workspace_and_missing_context`.
4. **Self-insert into a foreign workspace** via membership INSERT is blocked by RLS WITH CHECK — test `test_membership_self_insert_into_foreign_workspace_blocked`.
5. **Expired/forged session cookie** and missing CSRF header return `401 unauthenticated` / `403` without leaking anything — test `test_invalid_session_and_missing_csrf_rejected`.

---

## File Structure
```
Makefile                       # setup, up, down, dev, api, web, test, migrate, openapi
docker-compose.yml             # postgres:17 (5432), mock-oidc (8080)
infra/postgres/init/01-roles.sql   # roles + octopus and octopus_test DBs
.env.example
apps/api/
  pyproject.toml
  alembic.ini, migrations/env.py, migrations/versions/0001_cp1_workspaces.py
  octopus/main.py              # create_app(); routers; Problem Details handlers
  octopus/platform/config.py   # Settings
  octopus/platform/db.py       # engines (app, migrator), workspace_session(ctx) context manager
  octopus/platform/errors.py   # DomainError subclasses -> Problem Details
  octopus/platform/audit.py    # append_audit(session, ctx, command, target_ids, field_keys)
  octopus/modules/identity/    # oidc.py, sessions.py, api.py (login/callback/logout/me), deps.py (current_user, csrf)
  octopus/modules/commands/    # bus.py (Command, dispatch), policy.py (POLICY table)
  octopus/modules/workspaces/  # models.py, commands.py, queries.py, api.py, schemas.py
  tests/                       # conftest.py, test_*.py, fixtures/role_matrix.yaml
  scripts/export_openapi.py
apps/web/
  (Vite + shadcn scaffold), src/api/schema.d.ts (generated), src/api/client.ts
  src/routes/…, src/features/workspaces/…, src/components/shell/…
  e2e/cp1.spec.ts, playwright.config.ts
```

## API contract (CP1)
All JSON; workspace routes under `/api/v1/workspaces/{workspace_id}`.

| Method & path | Who | Request | Response |
|---|---|---|---|
| `GET /auth/login?next=` | anyone | — | 302 to IdP (code + PKCE) |
| `GET /auth/callback` | anyone | `code,state` | upsert `user_account` by (issuer, subject); create session; 302 to `next` or `/` |
| `POST /auth/logout` | session | CSRF | 204, session deleted |
| `GET /api/v1/me` | session | — | `{id, email, display_name, can_create_workspaces, csrf_token}` |
| `GET /api/v1/workspaces` | session | — | `[{id, name, data_flag, role}]` (only memberships) |
| `POST /api/v1/workspaces` | org creator | `{name (1–120), data_flag: "synthetic"}` | 201 `{id, name, data_flag, role:"admin", version}` |
| `GET /api/v1/workspaces/{id}` | member | — | `{id, name, data_flag, role, version}` |
| `GET …/members` | member | — | `[{user_id, email, display_name, role, added_at}]` |
| `POST …/members` | admin | `{email, role, reason (1–500)}` | 201 member; user must exist (signed in once) else `validation_failed` |
| `PATCH …/members/{user_id}` | admin | `{role}` | 200 member |
| `DELETE …/members/{user_id}` | admin | — | 204 |
| `GET …/audit?cursor=` | admin | — | `{items:[{id, occurred_at, actor_id, actor_kind, command, target_ids, field_keys}], next_cursor}` |
| `GET /api/v1/health` | anyone | — | `{status:"ok"}` |

---

### Task 1: Local infrastructure and API skeleton
**Files:** `docker-compose.yml`, `infra/postgres/init/01-roles.sql`, `.env.example`, `Makefile`, `apps/api/pyproject.toml`, `apps/api/octopus/main.py`, `octopus/platform/{config,errors}.py`, `tests/test_health.py`, `.gitignore` additions.

**Interfaces — Produces:** `create_app() -> FastAPI`; `Settings` fields `database_url_app`, `database_url_migrator`, `test_database_url_app`, `test_database_url_migrator`, `oidc_discovery_url`, `oidc_client_id`, `oidc_client_secret`, `app_base_url`, `web_base_url`, `workspace_creators: list[str]`, `session_idle_hours=8`; `class DomainError(Exception)` with subclasses `NotFound`, `ForbiddenAction`, `ValidationFailed`, `VersionConflict`, `Unauthenticated`, each mapped to Problem Details.

- [x] Write `test_health_returns_ok` (GET `/api/v1/health` → 200 `{"status":"ok"}`) and `test_domain_error_renders_problem_details` (`NotFound` → 404, `content-type: application/problem+json`, body has `type`, `title`, `status`).
- [x] Run `make test` → fails (no app).
- [x] Implement compose (postgres 17 on 5432 with init script creating roles and DBs `octopus`, `octopus_test`; mock-oidc on 8080 with `JSON_CONFIG` enabling interactive login), Makefile targets, settings, app factory, error handlers.
- [x] `make up && make test` → pass. Commit `feat(api): local infra and API skeleton`.

### Task 2: Schema, roles and RLS
**Files:** `alembic.ini`, `migrations/env.py`, `migrations/versions/0001_cp1_workspaces.py`, `octopus/platform/db.py`, `tests/conftest.py`, `tests/test_rls.py`.

Tables: `user_account(id, issuer, subject, email, display_name, created_at, last_seen_at; unique(issuer,subject))` (non-tenant, no RLS); `session(id, user_id, csrf_token, created_at, last_active_at, expires_at)` (non-tenant); `workspace(id, name, data_flag, created_by, created_at, version)`; `membership(workspace_id, user_id, role, added_by, added_at, version; PK(workspace_id,user_id))`; `audit_event(id, workspace_id, occurred_at, actor_id, actor_kind, approver_id, source, command, target_ids uuid[], field_keys text[], request_id) PARTITION BY LIST (workspace_id)`; function `octopus_create_audit_partition(ws uuid)` `SECURITY DEFINER` owned by `octopus_owner`, `EXECUTE` granted to `octopus_app`. Triggers: `audit_event` rejects UPDATE/DELETE; `workspace.data_flag` rejects `real`→`synthetic`. Grants: `octopus_app` gets SELECT/INSERT/UPDATE/DELETE on tenant tables except audit (SELECT/INSERT only).

RLS policies:
- `workspace`: SELECT `id = app.workspace_id OR id IN (SELECT workspace_id FROM membership WHERE user_id = app.user_id)`; INSERT/UPDATE `WITH CHECK (id = app.workspace_id)`.
- `membership`: SELECT `user_id = app.user_id OR workspace_id = app.workspace_id`; INSERT/UPDATE/DELETE `workspace_id = app.workspace_id` (USING and WITH CHECK).
- `audit_event`: SELECT/INSERT `workspace_id = app.workspace_id`.

**Interfaces — Produces:** `@asynccontextmanager async def workspace_session(workspace_id: UUID | None, user_id: UUID) -> AsyncSession` (opens transaction on app engine, sets both settings via `select set_config(:k, :v, true)`); `async def system_session() -> AsyncSession` for non-tenant tables only.

- [x] Write `test_rls_blocks_cross_workspace_and_missing_context`, `test_membership_self_insert_into_foreign_workspace_blocked`, `test_audit_event_is_append_only`, `test_data_flag_cannot_downgrade` (all as `octopus_app`, inserting fixtures via migrator role).
- [x] Run → fail. Implement migration, env (migrator + `SET ROLE octopus_owner`), `db.py`, conftest (migrate `octopus_test` once per session; truncate tenant tables per test via migrator).
- [x] Run → pass. Commit `feat(api): schema, roles and forced RLS for workspaces`.

### Task 3: Command bus, policy table and audit
**Files:** `octopus/modules/commands/{bus,policy}.py`, `octopus/platform/audit.py`, `tests/test_command_bus.py`, `tests/fixtures/role_matrix.yaml`, `tests/test_role_matrix.py`.

**Interfaces — Produces:**
```python
class WorkspaceContext(BaseModel): workspace_id: UUID | None; user_id: UUID; role: Role | None; request_id: str
class Command(BaseModel): name: ClassVar[str]
@dataclass(frozen=True) class Policy: required_role: Role | Literal["org_creator"]; ai_exposure: Literal["direct_eligible","changeset_only","confirmation","manual_only"]
POLICY: dict[str, Policy]   # single source; keys = command names
async def dispatch(ctx: WorkspaceContext, cmd: Command, handler: Callable[[AsyncSession, WorkspaceContext, Command], Awaitable[CommandResult]]) -> CommandResult
@dataclass class CommandResult: value: Any; target_ids: list[UUID]; field_keys: list[str]
```
`dispatch` resolves the caller's role from `membership` inside the transaction (never trusts the request), raises `ForbiddenAction` if below `required_role`, runs the handler, then calls `append_audit(...)` in the same transaction with `actor_kind="user"`, `source="manual"`.
CP1 commands: `workspace.create` (org_creator, manual_only), `membership.add` / `membership.change_role` / `membership.remove` (admin, manual_only).

`role_matrix.yaml` (transcribed from spec §4.2; product-owner reviewed): rows = command, columns viewer/editor/admin → `allow|deny`.

- [x] Write `test_dispatch_writes_audit_in_same_transaction` (handler raising after write ⇒ no row and no audit), `test_dispatch_denies_insufficient_role`, `test_policy_table_matches_role_matrix_fixture` (every POLICY key in YAML and vice versa), `test_audit_contains_no_values` (scan `audit_event` columns: only uuid/uuid[]/text-key fields; field_keys match `^[a-z_]+$`).
- [x] Run → fail; implement; run → pass. Commit `feat(api): command bus, policy table and audit`.

### Task 4: OIDC login and sessions
**Files:** `octopus/modules/identity/{oidc,sessions,deps,api}.py`, `tests/test_auth.py`.

**Interfaces — Produces:** `async def current_user(request) -> UserAccount` (dependency; 401 `unauthenticated` if cookie missing/expired/unknown; updates `last_active_at`); `async def require_csrf(request, user)` (state-changing routes; compares `X-Octopus-CSRF` header to session token, 403 on mismatch).
Login uses Authlib OAuth client with discovery `http://localhost:8080/default/.well-known/openid-configuration`, PKCE S256, `state` + `nonce` stored in a short-lived signed cookie; callback validates ID token, upserts user, creates session, sets cookie `octopus_session`.

- [x] Write `test_invalid_session_and_missing_csrf_rejected`, `test_me_returns_user_and_csrf_token` (session created via test helper `create_test_session(email)`), `test_logout_deletes_session`. OIDC round-trip covered by Playwright (Task 7).
- [x] Run → fail; implement; run → pass. Commit `feat(api): mock OIDC login and server-side sessions`.

### Task 5: Workspaces and membership API
**Files:** `octopus/modules/workspaces/{models,schemas,commands,queries,api}.py`, `tests/test_workspaces.py`, `tests/test_membership.py`, `scripts/export_openapi.py`, `apps/api/openapi.json` (committed snapshot).

Behaviour: create workspace sets `app.workspace_id` to the new ID inside the transaction, inserts workspace, calls `octopus_create_audit_partition`, inserts creator membership `admin`. `membership.add` requires `reason`, audits field keys `["role","reason"]` (reason value never stored in audit; stored on `membership.add_reason`? — **No**: reason is kept only in a `membership_change(workspace_id, id, user_id, kind, reason, actor_id, at)` table, RLS by workspace, admins only via audit view). Last-admin rule on demote/remove. Admin notification for member addition is recorded as an in-app `notification` row per admin (table `notification(workspace_id, id, recipient_id, kind, subject_id, created_at, read_at)`, RLS workspace + recipient).

- [x] Write `test_create_workspace_makes_creator_admin_and_audits`, `test_non_creator_cannot_create_workspace`, `test_list_workspaces_only_memberships`, `test_non_member_gets_404_for_all_workspace_routes` (existing vs random UUID return identical status and body `type`), `test_viewer_and_editor_cannot_manage_members`, `test_add_member_requires_reason_and_notifies_admins`, `test_last_admin_cannot_be_removed_or_demoted`, `test_role_matrix_api_cells` (parametrized from YAML over the four commands × three roles).
- [x] Run → fail; implement; run → pass. `make openapi` writes snapshot. Commit `feat(api): workspaces and membership with governance`.

### Task 6: Web shell, workspaces and members UI
**Files:** Vite + shadcn scaffold in `apps/web` (Tailwind v4 via `@tailwindcss/vite`, `@` alias), `src/api/{schema.d.ts,client.ts}`, routes `/` (redirect to last workspace or `/workspaces`), `/workspaces` (list + create dialog), `/w/$workspaceId/home` (shell + empty home), `/w/$workspaceId/admin/members`, `/w/$workspaceId/admin/audit`, `src/components/shell/{AppShell,WorkspaceSwitcher,UserMenu}.tsx`; vite dev proxy `/api` and `/auth` → `http://localhost:8000`.

**Interfaces — Consumes:** API contract above; generated types via `pnpm gen:api` (`openapi-typescript ../api/openapi.json -o src/api/schema.d.ts`). Client adds `X-Octopus-CSRF` from `/api/v1/me` on non-GET. Query keys start with `["w", workspaceId, …]`; switching workspace calls `queryClient.removeQueries({queryKey:["w"]})` for others.

UX (UI_DESIGN.md): calm, dense, light/dark tokens; workspace switcher in top bar showing data-flag chip "Synthetic"; empty home explains next steps; members page with add dialog (email, role, required reason), role select, remove with confirmation; admin-only nav items hidden for non-admins and server 403/404 rendered as permission-denied state; loading/empty/error states; keyboard accessible (Radix).

- [x] Write vitest `WorkspaceSwitcher.test.tsx` (lists workspaces, navigates on select) and `MembersPage.test.tsx` (reason required before submit).
- [x] Run `pnpm test` → fail; implement; `pnpm test && pnpm typecheck && pnpm lint && pnpm build` → pass. Commit `feat(web): app shell, workspaces and members UI`.

### Task 7: End-to-end demo path and docs
**Files:** `apps/web/playwright.config.ts`, `apps/web/e2e/cp1.spec.ts`, `README.md` (launch instructions), `scripts/ci.sh` (portable CI: lint, types, tests, build).

- [x] Write Playwright `user signs in, creates workspace, sees it in switcher` and `second user cannot open first user's workspace URL (sees not-found)` using mock IdP interactive login (username field).
- [x] Run `make e2e` → fail then pass after fixes. `scripts/ci.sh` green. Commit `test: CP1 end-to-end demo path and launch docs`.

## Self-review notes
- Spec coverage: W01 (Task 5, 7), W02 shared visibility N/A until graph data (members list visible to all members — Task 5), SEC01 harness (Task 3, 5), SEC02 (Task 3), SEC03 skeleton (Task 2, 5), SEC07 reason + notify + last admin (Task 5); the `real`-workspace two-admin warning is deferred because CP1 offers only `synthetic` (noted as limitation).
- Deferred from CP1 to later checkpoints: idempotency keys, SSE, jobs/worker, OpenTelemetry wiring (interface stub only), API tokens.
