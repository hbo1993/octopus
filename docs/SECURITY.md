# Octopus — Security architecture

> **Update 2026-12-15:** the Internal Only classification (distribution, effective classification, egress filtering, anti-laundering) was removed from the product by [ADR-0017](decisions/0017-remove-internal-only.md). References to it below describe the superseded design and no longer apply.

**Status:** Accepted (product owner, 2026-12-08), with Phase 2 approval refinements
**Date:** 2026-12-08  
**Inputs:** PRODUCT_SPEC v0.2 §4, §7.5, §9; ADR-0001, 0002, 0003, 0006; `ARCHITECTURE.md`  
**Scope:** design-level controls. Not an audit; controls must be verified by the tests listed in §11.

## 1. Security model in one page

| Principle | Mechanism |
|---|---|
| **Client workspaces are strictly isolated** | Workspace in every URL and row; membership check per request; PostgreSQL RLS as a second, independent layer; composite foreign keys preventing cross-workspace links; workspace-scoped caches, conversations, jobs and search |
| **Inside a workspace everyone sees the same knowledge** | No visibility filters by project, entity, relationship or role. Reads require membership only |
| **Roles govern actions** | Command × role matrix (spec §4.2) declared once in code, enforced in the command bus, tested exhaustively |
| **Internal Only governs distribution** | One egress service computes effective classification and enforces exclusions on every outbound path |
| **AI is a constrained client of the same commands** | Same policy, plus server-assigned execution category, taint tracking, grounding verification; no admin tools exist |
| **Audit without leaking** | Append-only events with IDs and field keys, never values |
| **Data minimization & deletion** | Retention jobs, tombstones, deletion across history/Change Sets/indexes/caches, backup expiry |

Threats explicitly **out of scope** by product decision: protecting knowledge from authorized members of the same workspace (ADR-0001); deliberate exfiltration by an authorized member via screenshots/copy (ADR-0002 §limits).

## 2. Threat model (STRIDE summary)

| Threat | Example | Primary controls |
|---|---|---|
| Spoofing | Stolen session cookie | OIDC SSO with MFA at IdP; httpOnly, Secure, SameSite=Lax cookies; short idle timeout; session revocation on offboarding |
| Tampering | Modify audit or bypass validation | Only command handlers write; app DB role has no UPDATE/DELETE on `audit_event`; version checks; strict input schemas |
| Repudiation | "The AI did it" | Audit records actor, approver, source, AI conversation/tool-call reference and model version |
| Information disclosure — cross-client | IDOR to another workspace's node; search index or AI cache bleed | Membership check + RLS + composite FKs; non-member → 404; caches keyed by workspace; no global indexes without workspace filter |
| Information disclosure — egress | Export or handover leaks assessments | Egress service; effective classification; client-facing handover hard-excludes assessments and Internal Only |
| Information disclosure — AI provider | Content sent to unapproved model/region | Single provider adapter; channel/region from config; outbound allowlist; synthetic-only until approvals |
| Denial of service | Runaway traversal or AI loop | Depth/size caps; query timeouts; AI step and token budgets; per-user and per-workspace rate limits |
| Elevation of privilege | Viewer triggers write via AI; injection triggers direct write; editor runs admin command | Policy in command bus regardless of caller; server-assigned AI category; manual-only commands absent from AI registry |

## 3. Workspace isolation (defence in depth)

```mermaid
flowchart LR
  req[Request /api/v1/workspaces/W/...] --> authn[Session valid?]
  authn --> mem[Membership of W?]
  mem -- no --> nf[404 Problem Details]
  mem -- yes --> ctx[WorkspaceContext W, role]
  ctx --> tx[BEGIN; set_config app.workspace_id = W, local]
  tx --> q[Repository query with explicit workspace filter]
  q --> rls[RLS policy: workspace_id = current_setting]
  rls --> rows[(rows of W only)]
```

1. **Application layer:** every repository function requires a `WorkspaceContext`; queries always filter by `workspace_id`. Import-linter forbids raw session use outside repositories.
2. **Database layer:** RLS enabled and **forced** on all tenant tables; the application connects as `octopus_app` (no `BYPASSRLS`); `app.workspace_id` and `app.user_id` are set with `set_config(…, true)` using bound parameters per transaction (pool-safe); RLS fails closed when unset. Policies are split per command and per role. For `octopus_app` every tenant policy requires `workspace_id = app.workspace_id` **and** membership of the session user, checked by `octopus_is_member(app.workspace_id, app.user_id)` (`STABLE SECURITY DEFINER`, owned by `octopus_owner`, pinned `search_path`, answers only for the session user); a forged or buggy context for a non-member sees no rows and cannot write. `membership` SELECT may also match the user's own rows (workspace listing). Narrow, separately tested exceptions: workspace INSERT only with `created_by = app.user_id`; the creator's own first `admin` membership in a workspace with no members (`octopus_can_bootstrap_membership`); the audit event of an administrator who removed themselves in the same transaction (`octopus_self_removed_in_tx`). Owner-role policies keep context-only checks (still forced, fail closed) and never call the helpers, so there is no policy recursion. `workspace_session` additionally refuses a workspace context for a non-member (404). Governance commands take the workspace row lock before resolving the caller's role, so an in-flight command of a concurrently removed or demoted administrator fails. All views use `security_invoker = true`. Data migrations run per workspace with `set_config`, or as `octopus_maint` (release-only, asserted row counts, audited).
3. **Referential layer:** composite foreign keys `(workspace_id, id)` on relationships, evidence links, group members, change-set items, so a cross-workspace reference cannot be stored even by a buggy handler.
4. **Identifier layer:** UUIDv4; identical 404 for non-existent, other-workspace, redirected, archived-elsewhere and deleted IDs.
5. **Derived data:** search indexes are table indexes (inherit RLS); AI conversations (RLS by workspace **and user**), usage records, idempotency keys (workspace + actor + key + request hash) and undo tokens are workspace-scoped; no cross-workspace caches.
6. **SSE change feed:** one `LISTEN` channel per workspace on a dedicated connection (NOTIFY has no RLS, so payloads carry IDs and sequence numbers only); membership and role are rechecked on delivery and at least every 30 s; streams close on membership removal or session revocation; governance/membership events go to administrators only; `Last-Event-ID` is workspace-scoped. Provider-side prompt caching is prefix-exact and we never share prefixes containing workspace content across workspaces.
7. **Templates:** template export is schema-only after admin review (spec §4.4).
8. **Worker jobs:** the `job` table holds IDs only (no tenant content); jobs are dequeued through a narrow `SECURITY DEFINER` function; each job runs in its own transaction with `set_config('app.workspace_id', …)`; the initiator's membership and role are rechecked at job start (a removed user's capture job is cancelled).

## 4. Authentication and sessions
- OIDC Authorization Code + PKCE with the organization IdP (U5); MFA and conditional access enforced at the IdP.
- Server-side sessions in PostgreSQL; cookie holds an opaque ID. Idle timeout 8 h, absolute 7 days (configurable). CSRF: SameSite=Lax + double-submit token for state-changing requests.
- Organization-level permissions (workspace creation, organization reviewer) come from IdP groups mapped in configuration.
- API tokens (only if programmatic access is enabled later): per user, scoped to workspaces, hashed at rest, revoked on offboarding.
- Offboarding: membership removal invalidates access to that workspace immediately (membership checked per request), **closes open SSE streams**, cancels running AI requests and jobs initiated by the user, and revokes API tokens.

## 5. Authorization (actions)
- A single declarative **policy table** maps each command to required role, AI availability (`direct-eligible`, `changeset-only`, `confirmation`, `manual-only`) and egress impact.
- The command bus checks the policy for **every** caller: REST, Change Set apply (approver's role at apply time), AI tool calls, import, schema migration.
- Read endpoints require membership only (shared visibility). Admin screens are action-gated, not visibility-gated, except the full audit log and governance events (SEC08).
- **Membership governance:** add-member requires reason; audit + notify all admins; `real` workspaces require two admins or an organization reviewer; last admin cannot be removed.

## 6. Internal Only and egress

```mermaid
flowchart LR
  src[Export / handover / disclosure / template export / AI-generated document] --> eg[Egress service]
  eg --> ec[Compute effective classification\nmax(type default, record, evidence)]
  ec --> rule{Path rules}
  rule -- client-facing handover --> ex1[Exclude Internal Only + all assessments\nno override]
  rule -- export --> ex2[Exclude Internal Only unless disclosure flow]
  rule -- authorized disclosure --> ex3[Admin + process reference + reason + confirm\nnever to client]
  rule -- template export --> ex4[Schema only, review, drop Internal Only defs]
  ex1 & ex2 & ex3 & ex4 --> log[egress_event + audit + admin notification]
```

- Effective classification is computed by one function used by the egress service and by the AI layer (to mark outputs).
- **Anti-laundering:** Change Set items and AI-created records derived from Internal Only inputs default to Internal Only (provenance carried in the item).
- **Downgrade** is an admin-only, manual, audited command with reason.
- **AI outputs** carry `distribution` derived from the classifications of tool results used in the turn; UI shows an Internal Only marker; copy buttons on Internal Only outputs show a reminder (cannot prevent copying — documented limit).
- Notifications (later) contain links only.

## 7. AI security

| Control | Detail |
|---|---|
| Same authorization | AI acts as the requesting user; tools call the command bus; role checks identical |
| Tool registry | Read tools + command-derived write tools; manual-only commands (membership, roles, governance, assessment enablement, downgrade, exports, handovers, disclosure) are **not registered** — test asserts absence |
| Server-assigned execution category | Allowlisted add/fill tools only (code-level allowlist is the maximum; workspaces may only narrow it via an audited manual admin command); **taint**: if any tool result or the user message in the turn contained untrusted free text (pasted text, evidence text, short/long text property values), direct execution is disabled for that turn → Change Set. Node names do not taint, but **intent anchoring** applies: every argument (targets, relationship type, property key, option keys, numbers, dates) must map deterministically from the user's own message or validated UI selection, **and** the message must be classified as an affirmative, explicit instruction (questions, hypotheticals, negations, quotations, reported speech ⇒ Change Set; AI_DESIGN §6.3a); unique target resolution; cumulative bulk threshold per user per workspace (rolling 10-minute window, across conversations) |
| Entity references | Write tools accept only IDs returned by tools **in the current turn** or present in the user's validated UI selection (prevents ID guessing and cross-workspace attempts; RLS backs it up) |
| Grounding verifier | Cited IDs must exist in the workspace and appear in this turn's tool results; claim-type labels checked; otherwise repair or fail closed |
| Untrusted content handling | Notes, evidence, names and property values are delivered to the model inside clearly delimited data blocks with an instruction hierarchy; never concatenated into system instructions |
| Output rendering | Markdown rendered with no remote images, no auto-fetching links, sanitized HTML; links to graph entities are internal routes only |
| Context isolation | Conversation keyed by (workspace, user); switching workspace starts a new conversation; no cross-workspace memory; no shared retrieval index |
| Profiling boundary | System policy + tool design: no tool can create assessments from inference; assessment tools require user-stated values; refusal-and-reframe tested |
| Budgets | Max tool steps per turn, max tokens, per-user and per-workspace rate and cost limits |
| Provider | Single adapter to the approved channel/region; outbound allowlist; provider data terms recorded (no training, retention); synthetic-only until approvals |
| Logging | Prompts and completions not logged by default; usage metadata only (tokens, model, latency, cost, tool names); AI output distribution = most restrictive classification across all tool results used in the turn |

## 8. Audit, retention and deletion
- `audit_event`: append-only (no UPDATE/DELETE grants; immutability trigger), **list-partitioned by workspace** (partition created at workspace creation by a narrow, audited `SECURITY DEFINER` owner function) so close-out can detach and drop a workspace's partition through an approved, recorded owner procedure; fields: id, workspace_id, time, actor_id, actor_kind (user / ai_on_behalf), approver_id, source, command, target IDs, changed field keys, request ID, AI conversation/tool-call reference, model version. **No values.**
- Retention jobs (worker, daily): assessments, AI conversations, rejected/abandoned Change Sets, egress artifacts, sessions — per workspace policy.
- **Personal-data deletion** (SEC05): locate by node/person reference across nodes, relationships, claim history, evidence, assessments, Change Set payloads, AI conversations; delete or redact values; write tombstone (ID, time, actor, reason, no content); search indexes update transactionally; AI caches are per-conversation and deleted with it.
- **Deletion ledger:** every deletion writes a content-free, HMAC-chained entry (tombstone ID, workspace, target kind, row IDs, field keys, redaction offsets, time) to **WORM object storage** (object lock, same region) — intent before commit, confirmation after — so it survives database restores.
- **Backups:** encrypted; retention window documented (proposed 30 days); PITR/WAL retention within the same window. Restores go to an isolated instance, replay all ledger entries newer than the backup idempotently (deleting whole rows where span redaction cannot be replayed), then reopen access.
- **Telemetry hygiene:** spans named by route template; no IDs in span names, no query strings, no `db.statement` parameters; validation errors logged without input values.
- **Close-out:** workspace frozen read-only (writes rejected by policy except governance deletions); retention timer; final deletion including backups after window; deletion certificate record.

## 9. Secrets and infrastructure
- Secrets (DB credentials, OIDC client secret, LLM credentials, session signing keys) in the platform secret manager; injected at runtime; never in repo, images or logs; rotation documented.
- Prefer workload identity for cloud LLM channels and for CI evaluation runs (OIDC federation into a synthetic-only provider project); no long-lived keys.
- TLS everywhere; HSTS; strict CSP (no inline scripts, `connect-src` and `img-src` limited to own origin; self-hosted fonts); security headers.
- Network: database not publicly reachable; egress allowlist (IdP, LLM endpoint, telemetry).
- Encryption at rest via managed database and storage.
- Least-privilege DB roles (ARCHITECTURE §1a): `octopus_owner` (NOLOGIN owner), `octopus_migrator` (DDL at release), `octopus_app` (DML, RLS enforced), `octopus_maint` (`BYPASSRLS`, release-time data migrations and break-glass only, audited). Prefer IAM/workload-identity database login over passwords.
- Platform operator access to tenant data: break-glass only, time-boxed, audited, approved.

## 10. Secure SDLC
- Threat-model review per milestone; security review (octopus-security agent + human) before merge of security-relevant changes.
- CI: gitleaks, pip-audit, pnpm audit, container scan, SAST (ruff security rules / bandit), dependency pinning with lockfiles.
- Synthetic fixtures only; a CI check fails if fixtures lack the `synthetic` marker.
- Penetration test before real-data pilot (M4 exit).

## 11. Security test plan (maps to spec §10)
| Suite | Covers | Milestone |
|---|---|---|
| Role × command matrix (generated from policy table vs spec fixture) | SEC01 | M1+ (AI path from M2) |
| Isolation per surface (API, search, traversal, perspectives, audit, template export, user pickers, SSE; + AI tools M2; merge redirects M3; exports/handovers/briefs M4) | SEC03 | M1+ |
| RLS bypass attempts (handler bug simulation without app filter) | SEC03 | M1 |
| Audit content scanner (no values in events) | SEC02 | M1+ |
| Membership governance | SEC07 | M1 |
| Egress exclusion & effective classification, anti-laundering, downgrade | SEC04, N05, X01 | M1+ / M4 |
| AI: execution category boundaries, injection corpus, registry absence of manual-only tools, grounding, profiling refusal | A03, A07, A08 | M2 |
| Personal-data deletion completeness, ledger replay after restore | SEC05 | M3 |
| Negative tests: membership self-insert into foreign workspace; SSE after offboarding; job after initiator removal; data migration under RLS; idempotency-key replay in another workspace; Standard display name derived from Internal Only property; anchoring bypass via type/option arguments | SEC03, SEC04, SEC06, A03 | M1–M3 |
| Offboarding & close-out | SEC06 | M4 |

## 12. Residual risks
- Free-text mentions of a person inside notes/evidence require manual redaction; completeness cannot be guaranteed.
- Correct classification depends on users and type defaults (documented limit).
- A wrongly granted membership exposes a whole workspace — mitigated by governance, not prevented.
- Provider-side retention depends on contract terms (U3).
- The direct-execution allowlist is the main injection-sensitive surface; keep it small and evaluated.

## 12a. CP2 review fixes (API)
- **Log hygiene:** every SQLAlchemy engine uses `hide_parameters=True`, so bound parameters (personal data) never reach error text or logs.
- **Input hygiene:** C0 control characters and lone surrogates are rejected (`invalid_characters`, 422) in names, labels, descriptions, option labels, text values and search/filter parameters; PostgreSQL would otherwise answer 500 for NUL.
- **Size limits:** request bodies are capped at 256 KiB (413 Problem Details, `validation_failed`, detail "Request body too large", enforced on Content-Length and on received bytes); `properties` maps at 100 entries, property-definition `constraints` at 5 keys.
- **No echo:** request-validation errors carry a stable code and a fixed message only; location segments longer than 63 characters or not plain are replaced by `<key>`; constraint names are not echoed.
- **Integrity:** a property value's definition must belong to its node's type (composite FKs, migration 0005).

## 13. CP1 security review — deferred items
Fixed in CP1: stale role in governance commands (M1), membership-aware RLS (M2), fail-closed environment guards (M3), `email_verified` enforcement (M4), session replacement on login (L1), query-string-free access logs (L5), generic 500 Problem Details (L6). Deliberately deferred, to be scheduled before any non-local deployment:
- **L3** — rate limiting for `/auth/*` and write endpoints (per user and per workspace).
- **L4** — add-member reveals to workspace administrators whether an org user with a given email has signed in before (directory existence only; accepted for admins, to revisit with IdP directory lookup).
- **L7** — notification rows are not cleaned up when a member is removed (no read endpoint yet; RLS already hides them). Add cleanup or a membership FK when notifications become readable.
- **Security headers** — CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, frame-ancestors (§9); to be set at the edge/app once hosting is agreed.
- **Session retention purge** — scheduled deletion of expired `session` rows (§8 retention jobs; worker not yet present in CP1).
