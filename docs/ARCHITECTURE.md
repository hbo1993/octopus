# Octopus — Technical architecture

**Status:** Accepted (product owner, 2026-12-08), with Phase 2 approval refinements
**Date:** 2026-12-08  
**Inputs:** `docs/PRODUCT_SPEC.md` v0.2, ADR-0001…0006  
**Companion documents:** `DATA_MODEL.md`, `AI_DESIGN.md`, `SECURITY.md`, `UI_DESIGN.md`, `ROADMAP.md`; technical ADRs 0007–0013.

---

## Current implementation

[Start here](../START_HERE.md) maps the current code and verification paths. The pilot runs as a FastAPI modular monolith backed by PostgreSQL, with a React frontend and a Cytoscape canvas. Graph time travel reads retained property values and graph and opportunity revisions. Revisions are written in the same transaction as the change. The replay API serves workspace-scoped snapshots and UTC timeline events. The browser displays the replay and derives daily highlights and plain-language recaps from those snapshots.

## 1. Architectural drivers

| Driver | Source | Architectural consequence |
|---|---|---|
| Configurable ontology, no hardcoded domain | Spec §5 | Metadata-driven model: types and properties are data; validation is generated at runtime |
| One mutation path for UI, AI, import, capture | ADR-0004/0006, CLAUDE.md | A **domain command layer** is the only way to change state; AI tools and Change Sets are built from it |
| Strict workspace isolation, shared visibility inside | ADR-0001 | Every row carries `workspace_id`; app-layer scoping **plus** PostgreSQL row-level security |
| Evidence, claims, time, history | ADR-0003 | Claim metadata as first-class columns; supersede history; business validity |
| AI that is safe by construction | ADR-0006 | Server-side policy decides execution; taint tracking; grounding verification |
| Small team, incremental delivery | Spec §12 | **Modular monolith**, one database, one deployable, few moving parts |
| Scale | Spec §11, U8 | Planning targets: 10–30 pilot consultants, 20 concurrent users/workspace, 5,000 entities, 15,000 relationships, focused views of 50–300 nodes; targets, not hard limits |
| One data mode (ADR-0023; was synthetic data until approvals, PO decision 2026-12-08) | ADR-0023 | Provider abstraction, fake LLM for tests, provider/model/region as external config; no infrastructure decisions yet; no external telemetry with content |

**Design stance:** boring, well-typed technology; one database; no agent framework, no graph database, no vector database, no message broker until a measured need appears.

## 1a. Cross-document conventions (canonical; all design docs use these)

| Topic | Canonical choice |
|---|---|
| Database roles | `octopus_owner` (NOLOGIN, owns schema and views), `octopus_migrator` (DDL via `SET ROLE octopus_owner`, release jobs only), `octopus_app` (DML, RLS enforced, no `BYPASSRLS`), `octopus_maint` (`BYPASSRLS`, release-time data migrations with asserted row counts and break-glass only; audited) |
| Session settings | `app.workspace_id`, `app.user_id`, set with `set_config(name, $1, true)` (bound parameter, transaction-local); RLS fails closed if unset |
| Views | Always `WITH (security_invoker = true)` |
| Audit actor | `actor_id` = the human user; `actor_kind` ∈ {`user`, `ai_for_user`}; plus `source`, `approver_id`, AI conversation/tool-call reference, model version |
| Command policy fields | `required_role`; `ai_exposure` ∈ {`direct_eligible`, `changeset_only`, `confirmation`, `manual_only`} (`manual_only` commands are absent from the AI registry); `egress_impact` |
| Direct-execution allowlist | Defined in code = maximum; a workspace may only **narrow** it (manual, audited admin command) |
| AI entity-ID provenance | IDs returned by tools **in the current turn**, or IDs in the user's current UI selection (validated server-side against the workspace) |
| SSE | One `LISTEN` channel per workspace on a dedicated direct connection; payloads carry IDs + sequence only; membership/role rechecked on delivery (and at least every 30 s); streams closed on membership removal or session revocation; governance events only to admins; `Last-Event-ID` scoped to workspace |
| Jobs | `job` table holds IDs only (no tenant content); dequeued via a narrow `SECURITY DEFINER` function; each job runs in a new transaction with `set_config('app.workspace_id', …)`; initiator membership and role rechecked at job start |
| Idempotency keys | Keyed by (workspace, actor, key, request hash); short TTL; included in deletion scope |
| Unsaved canvas state | Browser session storage (not persisted server-side); saved perspectives are explicit |
| Undo | Undo only (no redo) in MVP |
| AI latency targets | First progress event ≤ 1.5 s; grounded Q&A ≤ 10 s; advisor recommendation ≤ 30 s; direct operation ≤ 8 s (p90, synthetic workloads) |
| Bulk threshold | Counted per user per workspace across conversations, rolling 10-minute window (default 10 items) |
| Template export | Schema only; all assessment dimensions excluded |
| Graph spike | 5 days; essential gates + weighted score per ADR-0010; highest score wins, no incumbent advantage |

## 2. Recommended stack (summary)

| Concern | Recommendation | Main alternative considered | ADR |
|---|---|---|---|
| Architecture style | Modular monolith, single deployable + background worker (same codebase) | Microservices | 0007 |
| Backend | **Python 3.13, FastAPI, Pydantic v2, SQLAlchemy 2 (async), Alembic** | TypeScript (NestJS / Fastify + tRPC) | 0007 |
| Database | **PostgreSQL 17 only** (JSONB, recursive CTEs, `pg_trgm`, full-text search, RLS) | Neo4j; Postgres + Neo4j hybrid; Apache AGE | 0008 |
| Background jobs | **Postgres-backed queue** (`SELECT … FOR UPDATE SKIP LOCKED`) in a worker process | Redis + Celery/RQ | 0008 |
| Realtime | **Server-Sent Events** (AI streaming, workspace change feed via `LISTEN/NOTIFY`) | WebSockets; CRDT collaboration | 0007 |
| Frontend | **React 19 + TypeScript + Vite (SPA)**, TanStack Router + TanStack Query, Zustand | Next.js | 0009 |
| UI components | **shadcn/ui (Radix primitives) + Tailwind CSS**, `cmdk` command palette, `react-hook-form` + `zod` | MUI, Mantine, Ant Design | 0009 |
| Graph visualization | **Cytoscape.js** (canvas renderer, `fcose`/`cola` layouts) behind a `GraphCanvas` adapter — **confirmed by an M1 spike** | React Flow (xyflow); Sigma.js + graphology | 0010 |
| API contract | REST/JSON, **OpenAPI generated from FastAPI** → typed TS client (`openapi-typescript` + `openapi-fetch`) | GraphQL; tRPC | 0007 |
| AI orchestration | **Native tool calling with an in-house loop (~few hundred lines)** behind an `LLMProvider` port | LangGraph, LangChain, Managed Agents | 0011 |
| LLM provider | **Anthropic Claude**. The pilot targets the Anthropic API, starting with a local fake. A Sonnet-class model is the proposed Q&A default. Model IDs are external configuration; Octopilot's model picker defaults to Auto, the configured model. | Other vendors via the same port | 0011 |
| Retrieval | **Typed graph tools + Postgres full-text/trigram search**; no embeddings in MVP | Vector DB / pgvector RAG | 0011 |
| AuthN | **OIDC SSO** with the organization IdP; server-side sessions (httpOnly, SameSite cookies) | Auth0/Clerk SaaS; local passwords | 0012 |
| AuthZ | In-app policy module (membership + command × role matrix) + Postgres RLS | OPA / Cedar / OpenFGA | 0012 |
| Deployment | **Now:** Docker Compose locally only. **Later (deferred):** containers (one image, `api` and `worker` roles) on infrastructure, cloud and region to be agreed with Unit8 and the client before real data | Kubernetes from day one | 0013 |
| Observability | Structured JSON logs + OpenTelemetry traces/metrics to an approved backend; content-free by design | SaaS APM with payload capture | 0013 |
| Tooling | `uv`, `ruff`, `pyright` (strict), `pytest`; `pnpm`, `eslint`, `tsc --strict`, `vitest`, Playwright, axe | — | 0013 |

## 3. System context

```mermaid
flowchart LR
  user[Consultant browser] -- HTTPS / SSE --> app
  subgraph Octopus deployment (hosting to be agreed; local Docker for now)
    app[Octopus API\nFastAPI modular monolith]
    worker[Octopus worker\nsame codebase]
    db[(PostgreSQL 17\nRLS, JSONB, FTS, trgm)]
    app <--> db
    worker <--> db
  end
  app -- OIDC --> idp[Organization IdP]
  app -- approved channel only --> llm[Claude via approved provider]
  worker -- approved channel only --> llm
  app -- content-free telemetry --> otel[Approved observability backend]
```

No other outbound integrations exist in the MVP. Outbound network access from the containers is restricted to the IdP, the approved LLM endpoint and the telemetry endpoint.

## 4. Modular monolith

### 4.1 Modules

```mermaid
flowchart TB
  subgraph Interface
    http[HTTP API routers]
    sse[SSE streams]
  end
  subgraph Application
    cmd[commands: bus, handlers, policy]
    cs[changesets]
    ai[ai: orchestrator, tools, providers]
    cap[capture]
    ins[insights]
    egr[egress]
    gov[governance]
  end
  subgraph Domain
    ont[ontology]
    graph[graph: nodes, edges, claims, evidence, groups, perspectives]
    ws[workspaces & identity]
  end
  subgraph Platform
    aud[audit]
    srch[search]
    jobs[jobs]
    db[db & RLS session]
    obs[observability]
  end
  http --> cmd & ai & cap & egr & ins
  ai --> cmd & graph & srch
  cap --> ai & cs
  cs --> cmd
  cmd --> ont & graph & ws & aud
  egr --> graph & aud
  ins --> graph
  gov --> graph & aud & jobs
```

| Module | Responsibility | Owns tables (indicative; `DATA_MODEL.md` is authoritative) |
|---|---|---|
| `workspaces` | Workspaces, membership, roles, governance settings | `workspace`, `membership`, `user_account` |
| `identity` | OIDC login, sessions, API tokens (later) | `session` |
| `ontology` | Node/relationship/badge/assessment-dimension definitions, property schemas, validation compiler, schema migrations, templates | `node_type`, `relationship_type`, `property_def`, `badge_def`, `assessment_dimension`, `template_source` |
| `graph` | Nodes, relationships, claims, evidence, groups, perspectives, history, merge | `node`, `property_value`, `relationship`, `badge_assignment`, `assessment`, `claim_history`, `evidence`, `evidence_link`, `group`, `group_member`, `perspective`, `node_alias`, `node_redirect`, `merge_record` |
| `commands` | Command bus; each command = input schema + policy + handler; transactions; idempotency | `idempotency_key` |
| `changesets` | Generic Change Set engine (ADR-0004) | `change_set`, `change_set_item` |
| `audit` | Append-only audit events (IDs and field keys only) | `audit_event` |
| `search` | Full-text + trigram search, entity matching candidates | (indexes on `node`) |
| `ai` | Provider port, orchestration loop, tool registry derived from commands, execution policy, grounding verifier, conversation store, evals | `ai_conversation`, `ai_message`, `ai_usage` |
| `capture` | Pasted-text extraction pipeline → Change Set | (uses `change_set`) |
| `insights` | Deterministic graph-derived insight rules | (computed; optional `insight_snapshot`) |
| `egress` | Exports, handovers, disclosures, template export | `egress_event` |
| `governance` | Retention, personal-data search/deletion, close-out, tombstones | `tombstone`, `retention_policy` |
| `jobs` | Postgres job queue, scheduler | `job` |

**Rules enforced by import-linter in CI:** domain modules never import application modules; only `commands` handlers write domain tables; `ai`, `capture`, `changesets`, `egress` and routers mutate state **only** by dispatching commands; every repository query takes a `WorkspaceContext`.

### 4.2 The command layer (the heart of parity)

Every state change is a typed command:

```text
Command (Pydantic model, versioned, JSON-Schema exportable)
  ├── name               e.g. graph.create_relationship
  ├── input schema       strict, additionalProperties: false
  ├── policy             required role (from the §4.2 spec matrix), AI category hint, egress impact
  ├── validate(ctx, in)  ontology validation, cardinality, versions
  └── handle(ctx, in)    writes + audit event, in one transaction
```

- **UI** calls REST endpoints that map 1:1 to commands (or batch them).
- **Change Sets** store lists of command invocations with temporary IDs.
- **AI tools** are generated from command input schemas (same JSON Schema), plus read-only query tools.
- **Import** and **schema migrations** produce Change Sets of commands.
- The **command × role matrix** is a single declarative table in code; a test asserts it equals the spec matrix fixture (SEC01).

```mermaid
sequenceDiagram
  participant UI as UI / AI tool / Change Set apply
  participant Bus as Command bus
  participant Pol as Policy
  participant H as Handler
  participant DB as PostgreSQL (RLS)
  participant A as Audit
  UI->>Bus: dispatch(command, WorkspaceContext, idempotency key)
  Bus->>Pol: authorize(role, command, AI category)
  Pol-->>Bus: allow / deny / require-confirmation
  Bus->>DB: BEGIN; set_config(app.workspace_id, app.user_id, local)
  Bus->>H: validate + handle
  H->>DB: writes (optimistic version check)
  H->>A: append audit event (IDs, field keys)
  Bus->>DB: COMMIT; NOTIFY ws_<workspace> (IDs + seq only)
```

### 4.3 Request context
Each request resolves a `WorkspaceContext(workspace_id, actor_id, role, request_id, ai_conversation_id?)` after authentication and a membership check. Database sessions call `set_config('app.workspace_id', $1, true)` and `set_config('app.user_id', $2, true)` inside every transaction so RLS applies even if application code forgets a filter.

## 5. Key technology decisions (detail)

### 5.1 Backend: FastAPI (Python) vs TypeScript
| Criterion | FastAPI + Pydantic | TypeScript (NestJS/Fastify + Zod/tRPC) |
|---|---|---|
| Dynamic, metadata-driven validation | Excellent: Pydantic `create_model`, JSON Schema in/out | Good: Zod runtime schemas |
| AI ecosystem, evals, data tooling | Strongest (SDKs, eval tooling, notebooks for analysis) | Good SDKs; weaker eval/data tooling |
| End-to-end type sharing with frontend | Via generated OpenAPI client (one codegen step) | Native, no codegen |
| Team fit (data/AI consultancy) | Likely strong (to confirm) | Depends on team |
| Single language across stack | No | Yes |

**Recommendation: FastAPI.** The ontology engine and the AI layer are the two hardest parts, and both favour Python/Pydantic. OpenAPI codegen gives the frontend strong types at the cost of one generation step in CI. **If the delivery team is predominantly TypeScript**, the TypeScript alternative is viable with the same architecture (open decision U1).

### 5.2 Database: PostgreSQL-only
- Workload: ~5k nodes/workspace, bounded traversals (depth ≤ 3), path search (length ≤ 4), heavy transactional needs (Change Sets, audit, versions), filters on JSONB properties, time filters.
- Recursive CTEs on indexed adjacency (`relationship(source_id)`, `relationship(target_id)`) handle this comfortably; per-workspace graphs can also be loaded into memory for analytics if ever needed.
- Neo4j would add a second store, dual-write consistency, a second security model (RLS equivalents), backup/restore and licensing questions, for no demonstrated benefit at this scale.
- **Exit ramp:** the graph module hides traversal behind a `GraphQuery` interface; Apache AGE or a graph store could be introduced behind it if measurements require.

### 5.3 Graph visualization
| Criterion | Cytoscape.js | React Flow (xyflow) | Sigma.js + graphology |
|---|---|---|---|
| Rendering | Canvas; documented tuning for large graphs | DOM/React per node; performance via collapsing/hiding | WebGL; best raw scale |
| Force/organic layouts | Built-in + extensions (`fcose`, `cola`) | External (`d3-force`, ELK) wired by app | ForceAtlas2 via graphology |
| Rich node content (cards, inline controls) | Limited (styles, images; HTML via overlays) | Excellent (React components) | Limited |
| Graph algorithms (paths, neighborhoods) | Built-in | None | graphology library |
| Editing UX (drag-to-connect) | Extension (`edgehandles`) | Excellent, native | Manual |
| Fit for "explore an engagement graph" | Strong | Strong for ≤ few hundred visible nodes | Strong for very large, weaker editing |

**Recommendation:** Cytoscape.js as the primary canvas, wrapped in a `GraphCanvas` React adapter (props: elements, styles, layout, selection, events), with React-rendered overlays (hover cards, inspector, context menu). **Validate in slice M1.1** with synthetic 1k/5k-node graphs against: ≥ 50 fps pan/zoom at 1k visible elements, layout ≤ 2 s at 1k, keyboard navigation feasibility, visual quality of node cards. If React Flow wins on experience at our default focused sizes (typically ≤ 300 visible nodes), switch — the adapter keeps this cheap.

### 5.4 AI orchestration
See `AI_DESIGN.md` and ADR-0011. Summary: our loop is short, but the *policy* around it (execution category, taint, grounding, approvals, classification propagation) is product-specific and must be deterministic and testable. A framework would wrap, not replace, that logic. **No LangGraph/LangChain, no vector DB, no graph DB.** Managed agent platforms are rejected because tool execution must happen inside our authorization boundary and data must stay in the approved channel.

## 6. API design
- **Style:** REST/JSON under `/api/v1/workspaces/{workspace_id}/…`; workspace in the path, validated against membership on every request.
- **Contract:** OpenAPI 3.1 generated from FastAPI; committed snapshot; CI fails on unreviewed breaking changes (`oasdiff`).
- **Resource groups:** `ontology/*`, `nodes`, `relationships`, `evidence`, `groups`, `perspectives`, `search`, `graph/neighborhood`, `graph/paths`, `change-sets`, `commands:batch`, `ai/conversations`, `ai/conversations/{id}/messages` (SSE), `capture`, `insights`, `audit`, `egress/*`, `admin/*`, `events` (SSE change feed).
- **Concurrency:** every mutable resource has `version`; writes send `If-Match`; mismatch → `409` with current state. A PostgreSQL deadlock (`40P01`) or serialization failure (`40001`) inside a command also answers `409 version_conflict` (the transaction is rolled back; the client refreshes and retries; the server never retries on its own).
- **Idempotency:** mutating requests accept `Idempotency-Key`; Change Set apply is idempotent by construction.
- **Errors:** RFC 9457 Problem Details, with stable `type` codes (`validation_failed`, `version_conflict`, `forbidden_action`, `not_found`, `confirmation_required`, `ai_unavailable`, `traversal_timeout` (503: traversal exceeded its time budget; narrow depth or filters)). Non-members always get `404`.
- **Pagination:** cursor-based.
- See `DATA_MODEL.md` §API for resource shapes.

## 7. Frontend architecture (summary)
- **Routing:** TanStack Router (typed routes; workspace in URL: `/w/:workspaceId/...`).
- **Server state:** TanStack Query; cache keys include workspace ID; switching workspace clears all caches.
- **Client state:** Zustand stores for canvas selection, panel layout, AI panel state; perspectives persist layout server-side.
- **Forms:** schema-driven forms generated from ontology definitions (`zod` schemas compiled at runtime from property definitions, mirroring backend validation; backend remains authoritative).
- **Realtime:** SSE change feed invalidates queries and patches the canvas without re-layout (pinned positions preserved).
- **Design system:** shadcn/ui + Tailwind tokens; light and dark themes from tokens; accessibility via Radix primitives, axe in CI.
- Detail: `UI_DESIGN.md`.

## 8. LLM provider and data residency
- **Pilot (product-owner decision 2026-12-10)** uses the Anthropic API as its target channel and starts with a local fake. Every workspace is treated the same way (ADR-0023). Production cloud, hosting region, AI channel and model versions remain open; before production use, agree data residency through the organization's approval process.
- **Now:** local Docker Compose; one data mode for every workspace (ADR-0023); a **deterministic fake LLM provider** for all automated tests; real model IDs, provider and region are **external configuration**, never code constants. Synthetic AI evaluations may use an approved provider when needed.
- The `LLMProvider` port keeps channel adapters replaceable (first-party API or cloud channels). Known constraint for later: first-party inference geography options are limited (`global`/`us`), so residency requirements may dictate a cloud channel.
- **Initial model-routing intent (configurable):** a Sonnet-class model as default, a Haiku-class model for narrow classification, an Opus-class model only where evaluations justify it.

## 9. Cross-cutting concerns
| Concern | Approach |
|---|---|
| Errors | Domain exceptions → Problem Details; unexpected errors logged with request ID only; UI shows actionable messages; AI failures degrade to "AI unavailable" without blocking manual flows |
| Observability | OpenTelemetry traces (route, command name, durations, token counts, model, cost), RED metrics, structured logs; **no record content, prompts or completions in telemetry**; AI usage table for cost per workspace |
| Configuration | Pydantic settings from environment; secrets from the platform secret manager; no secrets in repo (gitleaks in CI) |
| Time | UTC everywhere; business dates as `date` with precision |
| IDs | UUIDv4 (random, non-enumerable) for all exposed IDs |
| Performance | Budgets in §10; neighborhood queries capped by depth and node count; server returns layout-ready subgraphs |
| Accessibility | WCAG 2.2 AA target; graph has a synchronized list/table alternative and keyboard navigation |

## 10. Initial performance targets (to validate in M1)
| Operation | Target (p95, 5k-node workspace) |
|---|---|
| Node/relationship read or write | ≤ 150 ms |
| Neighborhood depth 2 (≤ 500 nodes returned) | ≤ 300 ms |
| Path search length ≤ 4 | ≤ 500 ms |
| Search-as-you-type | ≤ 150 ms |
| Canvas: pan/zoom at 1k visible elements | ≥ 50 fps |
| AI latency | see §1a (first progress ≤ 1.5 s; Q&A ≤ 10 s; advice ≤ 30 s; direct op ≤ 8 s) |
| Canvas: pan/zoom at 300 visible elements | ≥ 60 fps |
| Capture of a 1-page note → Change Set | ≤ 45 s (async job, progress shown) |

## 11. Repository structure

```text
octopus/
├── apps/
│   ├── api/                      # Python package "octopus"
│   │   ├── octopus/
│   │   │   ├── main.py           # FastAPI app factory
│   │   │   ├── worker.py         # job worker entrypoint
│   │   │   ├── platform/         # config, db, rls, jobs, audit, observability, errors
│   │   │   └── modules/
│   │   │       ├── workspaces/  identity/  ontology/  graph/  commands/
│   │   │       ├── changesets/  search/  ai/  capture/  insights/
│   │   │       └── egress/  governance/
│   │   │           # each: api.py, commands.py, models.py, schemas.py, service.py, queries.py, tests/
│   │   ├── migrations/           # Alembic
│   │   └── pyproject.toml
│   └── web/                      # React SPA
│       ├── src/
│       │   ├── app/  routes/  features/{home,graph,inspector,ontology,changesets,capture,ai,perspectives,admin}/
│       │   ├── components/ui/    # shadcn components
│       │   ├── graph/            # GraphCanvas adapter
│       │   └── api/              # generated client
│       └── package.json
├── packages/api-client/          # generated OpenAPI TS client (built in CI)
├── evals/                        # AI evaluation suites, synthetic datasets, thresholds
├── fixtures/synthetic/           # DGE and M&A templates and sample data
├── infra/                        # Terraform, container definitions
├── docs/                         # spec, architecture, ADRs
├── docker-compose.yml            # local Postgres + api + worker + web
└── Justfile                      # task runner
```

## 12. Local development
- `docker compose up` starts PostgreSQL; `just dev` runs API (reload), worker and Vite.
- `just seed dge` loads the synthetic DGE template and data; `just seed ma` the M&A one.
- **LLM in local dev:** `OCTOPUS_LLM=fake` by default (recorded/deterministic responses). The real provider needs an approved key from the secret manager; every workspace is treated the same way (ADR-0023), and real client data follows the organization's approval process.
- Dev OIDC: a local mock IdP container (no real accounts).

## 13. Testing strategy (summary)
| Layer | Tooling | Focus |
|---|---|---|
| Unit | pytest, vitest | Validators, policy, command handlers, insight rules, form compilers |
| Integration | pytest + real PostgreSQL (Testcontainers) | Commands end-to-end, RLS, migrations, traversal, Change Sets, idempotency, concurrency |
| Security | pytest parameterized suites | Role × command matrix (SEC01), isolation per surface (SEC03), egress (SEC04), audit content (SEC02) |
| Contract | OpenAPI snapshot + `oasdiff`; schemathesis smoke | API stability, validation |
| E2E | Playwright + axe | Canonical jobs J1–J5, keyboard flows, a11y |
| AI evals | `evals/` harness, fake + real provider (synthetic only) | Suites in `AI_DESIGN.md`; thresholds gate M2/M3 |
| Performance | Locust API load on a synthetic 5k-node / ~15k-relationship workspace (20 concurrent users, assumption until pilot sizing); canvas benchmark page driven by scripted Playwright traces; nightly regression threshold 20% | §10 targets |

## 14. CI/CD
- **CI (every PR):** lint (ruff, eslint), types (pyright strict, tsc strict), unit, integration (Postgres container), security suites, OpenAPI diff, import-linter boundaries, frontend build, Playwright smoke, gitleaks, dependency audit (pip-audit, pnpm audit), container image scan.
- **Nightly / on AI changes:** AI eval suites against the real provider with synthetic data and a cost budget; performance benchmark.
- **CD:** build one image → deploy to `dev` (synthetic data) automatically on main → `staging` on tag → `production` only after production approvals, with manual gate and migration step (`alembic upgrade` as a release job, expand/contract migrations).
- Git host and CI runner are an open decision (U5); the pipeline is defined as portable scripts invoked by the CI system.

## 15. Migration strategy
- Alembic migrations, reviewed; **expand → migrate → contract** for zero-downtime changes.
- Ontology changes are **data**, not DDL: user schema evolution never runs migrations; it runs Change Sets (spec §5.7).
- Every migration tested on a seeded synthetic dataset in CI; downgrade scripts not relied on in production (forward-fix policy), backups before each production migration.

## 16. Genuinely unresolved decisions
| ID | Decision | Recommendation | Needed by |
|---|---|---|---|
| U1 | Backend language | **Accepted:** Python/FastAPI | — |
| U2 | Graph library | Decided by objective spike M1.1 (ADR-0010) | M1.1 |
| U3 | AI channel, region, model versions and DPA | **Deferred** — agree with Unit8/client before production use; fake provider + approved provider for synthetic evals meanwhile | Before real data |
| U4 | Hosting cloud, region, platform | **Deferred** — no external infrastructure or paid resources without approval | Before any shared deployment |
| U5 | Production IdP and git/CI host | **Deferred** — mock OIDC locally, local git, portable CI scripts | When org standards confirmed |
| U6 | Observability backend | **Deferred** — OpenTelemetry interfaces, console/no-op exporter locally | When org standards confirmed |
| U7 | AI taint & intent rules | **Accepted** with affirmative-instruction requirement (ADR-0006, AI_DESIGN) | — |
| U8 | Pilot sizing | **Accepted** planning targets (not hard limits): 10–30 pilot consultants, 20 concurrent users per workspace, 5,000 entities, 15,000 relationships, typical focused views 50–300 nodes | — |
| U9 | WORM object storage for the deletion ledger in the chosen cloud | Use the cloud's object-lock storage in the same region | Before M3.4 |
| U10 | Operational owner for the deletion-ledger bucket, key rotation and restore drills | Platform/ops lead of the hosting team | Before M3.4 |
