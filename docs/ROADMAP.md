# Octopus — Implementation roadmap

## Current pilot

The development handoff lives in [Start here](../START_HERE.md). The current pilot includes the graph-first workspace, groups and MEDPICC opportunity views, tasks, reviewed Octopus AI actions and note capture, contextual chat follow-ups, and time travel with the Atlas demo, daily activity highlights, and local summaries. The milestone notes below record earlier checkpoints. See the [backlog](BACKLOG.md) for deferred work and live-provider evaluation.


**Status:** Accepted (product owner, 2026-12-08), with Phase 2 approval refinements
**Date:** 2026-12-08  
**Basis:** PRODUCT_SPEC v0.2 §10 (acceptance criteria) and §12 (milestones); `ARCHITECTURE.md` (conventions §1a).

## Conventions
- **Vertical slices:** each slice delivers working backend + UI + tests for a user-visible capability, behind real auth, RLS and audit from day one.
- **Ownership:** each acceptance criterion has exactly one **owning** slice (bold in tables); other slices may *contribute*. `[Mx+]` criteria have one owner per milestone.
- **Complexity:** S ≈ 2–4 dev-days · M ≈ 1–2 dev-weeks · L ≈ 2–3 dev-weeks · XL ≈ 3–5 dev-weeks. Indicative, refined at milestone planning.
- **Definition of done (every slice):** owned criteria tested in CI; role-matrix and isolation suites extended to new commands/surfaces; audit events asserted; loading/empty/error/permission-denied states; keyboard path; docs updated; security review for security-relevant slices.
- Security, authorization, evidence, audit and testing are part of every slice, never a separate phase.

## Delivery approach (PO decision 2026-12-08)
- Optimize for **early, visible progress**: a working app the product owner can open in a browser after the first checkpoint.
- M1.0 is split into checkpoints, and the first demo path (shell → workspaces → node types → entities → relationship types → graph → synthetic DGE) is pulled forward; later M1 slices deepen each capability.
- Security, isolation, validation and audit apply from the **first persisted operation**. Production infrastructure and operational hardening are deferred; real-data gates are unchanged.
- Estimates below are re-baselined from **actual progress** after each checkpoint rather than from multi-engineer assumptions.

### M1.0 checkpoints
| Checkpoint | Delivers (browser-visible) | Foundations included |
|---|---|---|
| **CP1 — Running shell & workspaces** | Docker Compose up; sign in via mock OIDC; app shell; create workspace (synthetic flag), switch workspaces, member list | PostgreSQL + Alembic, RLS (split policies, fail-closed), command bus + policy table, audit (IDs/field keys), Problem Details, OpenAPI → TS client, role-matrix and isolation test harnesses |
| **CP2 — Node types & entities** | Admin defines node types and properties (core datatypes); editors create/edit/archive entities with validation; entity list | Validation compiler (Pydantic), property_value claim rows (minimal claim columns), version checks |
| **CP3 — Relationship types & graph** | Relationship types with forward/inverse labels and endpoint rules; create relationships; interactive graph view (focus, expand, select, drag-to-connect basic) | Traversal query, graph adapter (baseline library pending spike) |
| **CP4 — Synthetic DGE engagement** | One-click seed of the synthetic DGE template and data; explore it end to end | Template copy with version; `synthetic` badge |

**Status (2026-12-09):** CP1, CP2 and CP3 done (CP3 done 2026-12-09, after a fix wave for the final security and whole-branch reviews: the graph edge set across neighbourhoods, restoring archived relationships, shared-layer bounds and migration 0007 integrity backstops). Verified with the API, web and Playwright e2e suites.

**M1.2 status (2026-12-09):** done; task reviews, final whole-branch review and security re-review clean. All twelve MVP datatypes (money, date range and workspace user reference added) with Pydantic/JSON Schema/zod parity proven by the shared fixtures; explicit Save vs Save as draft in the API (`mode`, `missing_required`, `saved_as_draft`) and the entity forms (S01); distribution defaults on node types, relationship types and property definitions (Internal Only downgrade needs confirmation and a reason, and notifies admins); property defaults (prefill only) and constraints in the ontology UI; curated node type icons validated by the server and shown in the ontology UI, entity lists, entity pages and the live graph. Verified with the API, web and Playwright e2e suites (`apps/web/e2e/m1-2.spec.ts`). Out of scope and carried: display-name rules, staleness and match keys (M1.3/M3), temporal properties and association flags (M1.4), effective classification (M1.6), constraint tightening and datatype changes (M1.9), the synthetic DGE seed using the new types (CP4).

**M1.3 status (2026-12-10):** done; task reviews, final whole-branch review and fix wave clean. Archive cascades to the node's active relationships in one archive batch and restore brings them back exactly when both ends are active (migration 0011, G01); delete (error correction, editor) requires the `node_impact` preview fingerprint (`preview_required` / `preview_stale`) and hard-deletes through the narrow `SECURITY DEFINER` `octopus_delete_node`, which since migration 0013 also requires the editor or admin role; aliases (`node_alias`, migration 0012) and the possible-duplicate warning on create by exact `octopus_name_key` match on name or alias, same type, active only, with "Create anyway" listing the server's `conflicting_ids` and sending the current form (G11); record-level Internal Only on nodes (upgrade only; any downgrade is refused); the type-scoped table view on the Entities page; the synthetic DGE ontology fixture (`fixtures/synthetic/dge/ontology.json`) with Project as an ordinary node type, one person related to several projects, and a scan proving no policy row, role matrix row, RLS policy, column, function or constraint refers to a project (W03). Deadlocks and serialization failures in any command answer `409 version_conflict`. Verified with the API, web and Playwright e2e suites (`apps/web/e2e/m1-3.spec.ts`). Out of scope and carried: display-name rules (M1.4/M1.6), match keys (M3.1), staleness (M3.2), trigram search and alias search (M1.10), the record downgrade (M1.12), value/relationship record distribution (M1.6), tombstones (M3.4), the graph table toggle (M1.10).

**M1.4 status (2026-12-10):** done; task reviews, final whole-branch review and fix wave clean. Relationship type rules (migration 0014, S08): context types, at most per source/target with scope (overall, per active period, per context node) and duplicate policy (allow, flag overlapping, reject overlapping), loosening-only edits (`tightening_requires_migration`), node type flags `is_context_capable` / `is_association` and the create-only property flag `is_temporal`. Business validity (migration 0015, G07) on relationships and temporal property values, `graph.end_relationship`, and a single-day as-of on the entity page with `definite` / `possible` certainty ("Uncertain on this day"); "Ended" counts from the next UTC day (the database timezone is pinned to UTC) and the graph hides ended relationships. Context node, relationship edit and delete (migration 0016, G02): delete is for errors only, needs confirmation and runs through the `SECURITY DEFINER` `octopus_delete_relationship`; node delete refuses with `node_used_as_context`; one shared rule checker under sorted advisory locks replaces the 0007 unique index for every write path, with unknown bounds always overlapping and `possible_duplicate_ids` computed at read time. Association node types (migration 0017, S07): participant roles bound to relationship types, atomic create-with-participants, read-time `missing_participants`, derived display names that inherit Internal Only, and the collapsed edge on the graph ("Collapse associations", `aria-pressed`; the focused node is never collapsed). The synthetic DGE fixture covers the Appendix A time scenarios (`test_dge_relationships_time.py`, S03 symmetric single storage). Verified with the API, web and Playwright e2e suites (`apps/web/e2e/m1-4.spec.ts`). Out of scope and carried: relationship properties and strength (M1.7), "expected for" (M4.0), graph/neighbourhood as-of and the unknown-validity toggle (M1.10), period queries (M2), property as-of (M1.10), several values over time (M1.6/M3.2), `claim_history` and supersede for relationships (M1.6), relationship record distribution (M1.6), cardinality on symmetric types, participant removal, display-name templates and rule tightening (M1.9), derived-name recompute (M1.6), the GiST index (M1.12), the dry-run validate endpoint (M1.8), list and canvas markers (M1.5/M1.10).

**M1.5 status (2026-12-10):** done (G04 for the user's own updates). GraphCanvas adapter: tuned fcose in production, `snapshot()`, `on.focusIn` and a dev-only `window.__octopusCanvas` for Playwright, RTL-safe labels, strict `style-src` stylesheet. Ego-network open from the entity page, depth 1|2, expand and `⇧E` collapse, focus and fit, all without moving existing nodes. Path view: one workspace-scoped, bounded read `find_paths` behind `GET …/graph/paths` (bidirectional breadth-first search, length ≤ 4, up to 5 paths, hubs met but not walked through, `truncated` never read as "not connected", association nodes as hops), `P` and the Path toolbar button, the "Find a connection from <A> to…" dialog, the Paths panel with sentences and "Show only this path", highlight and dimming, `path=<A>,<B>` in the URL via `viewState.ts` (the settable view state for a later AI action), `Esc` clears it. Drag to connect (toolbar mode) and `C` open the same filtered picker and send the same `graph.create_relationship` body. Inspector: node properties read-only (Unknown/Empty/None), Internal only and Incomplete; relationship inspector with the M1.4 Edit, End and Delete dialogs for editors (a same-day End keeps the edge until the day has passed). Legend with relationship types, the association entry and the path entry; Tab-in announcement with a single live-region announcement channel; accessible list with "Relationship details". Verified with the API suite (`make test lint typecheck`), the web suite (`pnpm --dir apps/web test lint typecheck build test:build`), every Playwright e2e spec including `apps/web/e2e/m1-5.spec.ts` (explore, expand, keyboard model, path through a collapsed association, connect by mouse and by keyboard, relationship end, viewer, isolation), axe on the graph page in light and dark themes (zero serious or critical; the first run fixed the legend's focusability and two shell button names, WCAG 2.5.3), and the canvas benchmark ([S](benchmarks/2026-12-m1-5-canvas-S.md), [M](benchmarks/2026-12-m1-5-canvas-M.md): every gate passed). M1.1 follow-ups: tuned fcose adopted as the production profile; worker not adopted (the app lays out at most 300 nodes; revisit if S layout exceeds 500 ms at 1× or the visible cap rises above 300, checked in M1.12); RTL ellipsis fixed (logical-end truncation inside a bidi isolate, no library ellipsis); testability hooks added (`snapshot()`, the dev-only hook); strict `style-src` pre-empted with a same-origin `<link>` (see [ADR-0014](decisions/0014-graph-library-spike-result.md), M1.5 disposition). Accepted for M1.5: the keyboard path to relationship details is the accessible list ("Relationship details: …"); a canvas key for it is M1.12. Out of scope and carried: per-node connect handles (M1.12); the dry-run validate endpoint (M1.8); path as-of and the path length/type controls (M1.10); `sel`, `asOf`, filters and expansions in the URL, perspectives and saved layouts (M1.10); canvas and list markers for possible duplicates and incomplete associations (M1.10); `N` new node (M1.10); the table view and the canvas error-boundary fallback (M1.10); hierarchical layout and "Pin all" (M1.10); claim marks and the "Pending" tag (M1.6); the relationship Internal Only tag, once relationships carry a record distribution (M1.6); strength and badges in the legend (M1.7); collaborator live updates without moving the layout (M1.11); the app-served CSP header, the worker revisit trigger, the 5k-node path p95, a whole-request deadline or rate limit for graph reads (paths, neighbourhood) before M2 AI tools call them in loops, and the every-route axe sweep (M1.12); the mini ego graph on the entity page (M1.12); the AI `find_paths` tool shape and association projection (M2).

**M1.1 status (2026-12-09):** spike done. Cytoscape.js is confirmed in [ADR-0014](decisions/0014-graph-library-spike-result.md), accepted by the product owner on 2026-12-09. React Flow fails the fps gates; measurements are in [benchmarks/2026-12-graph-spike.md](benchmarks/2026-12-graph-spike.md). Follow-ups carried into M1.5: tuned fcose profile in production, worker layout (candidate, decide in M1.5), the RTL ellipsis fix, canvas testability hooks and the strict `style-src` stylesheet.

The graph spike (M1.1) runs alongside CP3; CP3 uses the adapter so the winning library replaces the baseline without touching features. Remaining M1 slices (M1.2–M1.12) then complete and harden each capability.

## Cross-cutting test definitions
- **SEC01 role matrix:** `tests/fixtures/role_matrix.yaml` is transcribed from spec §4.2 and **reviewed by the product owner** (not generated from code). Per cell: an API test asserting the expected outcome (2xx, `403 forbidden_action`, or `409 confirmation_required`); per row: a UI test (affordance disabled or hidden, and a forced request shows the server 403). From M2, the AI column: "preview" ⇒ confirmation required; "—" ⇒ tool absent from the registry.
- **SEC03 isolation surfaces:** M1 — API, search, traversal, perspectives, audit, template export, ID guessing, user pickers, SSE feed and `Last-Event-ID`, idempotency-key replay, undo tokens, job execution; M2 — AI tools, conversation context; M3 — merge redirects, capture jobs; M4 — exports, handovers, briefs.
- **CS01 Change Set invariants** (Hypothesis stateful tests on Testcontainers PostgreSQL): applied ⊆ approved ∧ not blocked; no applied item has an unapplied dependency; N concurrent applies ≡ one apply (same graph state and audit count); reject-all leaves the graph unchanged; any edit after approval prevents that item from applying; a fault injected in a dependency group persists nothing from that group; a compensating revert restores prior state or returns a conflict.
- **AI evaluation gates:** thresholds, minimum case counts per suite and repeat counts for 100 % safety gates (e.g. ≥ 50 cases × 3 runs) are **recorded and approved before M2 starts** (AI suites) and **before M3 starts** (capture suites). Deterministic policy tests use the scripted fake provider on every PR; model-scored suites run nightly with a cost cap (`AI_DESIGN.md` §12).

## Dependency overview

```mermaid
flowchart LR
  M10[M1.0 Walking skeleton] --> M11[M1.1 Graph spike]
  M10 --> M12[M1.2 Ontology core]
  M12 --> M13[M1.3 Nodes & entity page]
  M12 --> M14[M1.4 Relationships & time]
  M11 & M13 & M14 --> M15[M1.5 Graph canvas]
  M13 & M14 --> M16[M1.6 Claims, evidence, classification]
  M14 --> M17[M1.7 Badges, groups, strength]
  M16 --> M18[M1.8 Change Sets + CSV import]
  M18 --> M19[M1.9 Schema evolution & templates]
  M15 & M16 & M17 --> M110[M1.10 Search, filters, perspectives, palette]
  M13 & M15 & M17 --> M111[M1.11 Concurrency, undo, live updates]
  M19 & M110 & M111 --> M112[M1.12 Home, governance, hardening]
  M112 --> M2[M2 Octopus AI]
  M2 --> M3[M3 Octopus Capture]
  M3 --> M4[M4 Octopus Intelligence]
```

---

## Lean AI-first re-sequencing (PO decision 2026-12-10)

The approved architecture is unchanged; only the order changes so that the AI vertical slice arrives early. Deferred items live in [BACKLOG.md](BACKLOG.md) with their rationale.

| Step | Scope | Status |
|---|---|---|
| 1. **M1.6-lean** | Claims, evidence, effective classification, supersede history and the primary browser journey | done |
| 2. **M1.8-lite: Change Set engine** | Temporary node references, item edits and approval, fingerprinted atomic apply, and compensating undo for initial graph operations | done |
| 3. **M1.10-lite: search** | Workspace-scoped entity search by name or alias | done |
| 4. **Synthetic engagement seed** | **Load DGE demo** populates an empty synthetic workspace and opens its graph | done |
| 5. **M2.0–M2.1** | Grounded Q&A with citations, graph highlight, and an opt-in Anthropic adapter | synthetic preview implemented. Live evaluation and broader conversations remain open |
| 6. **M2.2–M2.4** | Reviewed entity creation, renaming and relationship creation, plus cited recommendations | synthetic preview implemented. Direct execution and broader advice remain open |
| 7. **M3.0** | Extract decision lines from short notes into reviewed Change Sets with exact source quotes | synthetic preview implemented. Free-form extraction and evidence retention remain open |

Deferred to post-feedback or later: M1.7, CSV import, M1.9, most of M1.10 and M1.11, and the M1.12 home and governance UI. The Internal Only downgrade stays 403 until it is built. Admin audit views and the production CSP header are needed before real data.

The M1.6 browser check covers dispute resolution and reconfirmation, Internal Only evidence, supersede history, workspace and role boundaries, and a light-theme accessibility scan. Relationship-specific history also has API coverage.

The M1.8-lite review supports creating entities and relationships, renaming entities, and editing relationship validity. Review and apply are one action bound to the editor or administrator, the reviewed revision, and the chosen items. A rejected dependency blocks its dependent relationship. Approved items and their audit events commit together. Undo records a compensating Change Set and refuses to overwrite later edits or archive an unrelated relationship. Remaining scope is tracked in the backlog.

The DGE demo uses the bundled ontology and engagement fixtures. Seeding requires an administrator in an empty synthetic workspace and commits through the existing domain commands. The AI preview supports single-turn answers, graph citations, and a cited next-step recommendation. Editors can stage typed graph requests and note decisions for review in the same Change Set workflow. The local fake is the default. Anthropic is opt-in for Standard synthetic graph findings. Release targets are recorded in [evals/thresholds.yaml](../evals/thresholds.yaml).

## M1 — Octopus Graph
**Usable outcome:** a team configures an engagement ontology (or starts from the synthetic DGE template), populates it manually or by CSV, explores and edits it on an interactive graph, saves perspectives and sees recent changes — with isolation, roles, classification and audit in place.

| Slice | Scope | Depends on | Criteria (owned in bold) | Size | Key tests |
|---|---|---|---|---|---|
| **M1.0 Walking skeleton** | Repo, CI, docker-compose, FastAPI + Vite shell, OIDC (mock IdP locally), sessions, workspace create/switch with data flag, membership & roles with governance (reason, admin notifications, last-admin rule), RLS plumbing incl. split policies, command bus with policy table, audit (partitioned), Problem Details, OpenAPI client generation, job queue skeleton, dev deployment (synthetic) | — | **W01**, **SEC07**, **SEC01 (M1 owner)**, **SEC02 (M1 owner)**, W02/SEC03 (skeletons) | XL | RLS bypass & membership self-insert tests; non-member 404; role-matrix harness from YAML; audit content scanner |
| **M1.1 Graph spike** (5 days) | Cytoscape.js vs React Flow on synthetic 1k/5k graphs (UI_DESIGN §5 rule) | M1.0 | ADR-0010 confirmed ([ADR-0014](decisions/0014-graph-library-spike-result.md), Accepted) | S | Benchmark page with scripted Playwright traces |
| **M1.2 Ontology core** | Node types, property definitions (all MVP datatypes; unknown/empty/none), `is_draft` vs active, validation compiler (Pydantic + JSON Schema + zod), **distribution defaults on types and property definitions**, ontology UI | M1.0 | **S01** | L | Datatype matrix; draft vs active; UI/API validation parity |
| **M1.3 Nodes & entity page** | Node CRUD, archive/unarchive/delete (§5.9), aliases, duplicate warning, record-level distribution, project node type in DGE fixture, entity page, table view | M1.2 | **G01**, **G11**, **W03** | M | Archive cascade; delete preview; duplicate warning; no permission references a project |
| **M1.4 Relationships & time** | Relationship types (labels, symmetric, endpoints/any, cardinality scopes, self-loop/duplicate policies), CRUD, end vs delete, context node, business validity, as-of queries, association types & participants | M1.2 | **S03**, **S07**, **S08**, **G02**, **G07** | XL | Cardinality per scope; symmetric single storage; as-of correctness |
| **M1.5 Graph canvas** | GraphCanvas adapter, ego-network open, expand, focus/fit, path view, drag-to-connect with filtered type picker, inspector, legend, keyboard model + list alternative | M1.1, M1.3, M1.4 | **G04** | XL | Playwright explore/expand/connect via mouse and keyboard; axe; canvas benchmark |
| **M1.6 Claims, evidence, classification** | Five claim dimensions on all claim kinds, verification changes, evidence (node/edge/property/badge), supersede history, reconfirm, **effective classification** (incl. derived display names, anti-laundering defaults) | M1.3, M1.4 | **G09**, **E01**, **G12**, **SEC04 (M1 owner)** | L | `assessment` claim type rejected outside assessments; supersede chain; effective classification cases |
| **M1.7 Badges, groups, strength** | Badge definitions & assignment, groups (editor-level, overlapping), per-type strength scales with assessor, legend mapping | M1.4 | **S02**, **S04**, **G03** | M | Badge applicability; strength rules; groups never create edges |
| **M1.8 Change Sets + CSV import** | Generic engine (temp IDs, dependencies, per-item decisions, fingerprinted approval on Apply, atomic groups, exactly-once apply, compensating undo), review UI, CSV import with mapping | M1.6 | **CS01**, **I01** | XL | CS01 invariants; import row errors |
| **M1.9 Schema evolution & templates** | Compatibility table, migration previews as Change Sets, deprecation, type change, resumable conformance job, DGE template (copy, version, separate removal), template export (admin, review, schema-only, Internal Only definitions dropped) | M1.8 | **S05**, **S06**, **S09** | L | No value ever dropped; template export has no records or Internal Only definitions |
| **M1.10 Search, filters, perspectives, palette** | FTS + trigram search incl. aliases and inverse labels, filters (type, badge, group, relationship type, project modes, claim dims, as-of), perspectives (personal/shared), command palette and deterministic quick-add | M1.5, M1.6, M1.7 | **G05**, **G06** | L | Perspective never mutates facts; project filter modes; quick-add uses normal commands |
| **M1.11 Concurrency, undo, live updates** | Version checks + conflict UI, workspace-scoped undo tokens, SSE change feed (per-workspace channel, rechecks, close on offboarding), layout stability under remote changes | M1.3, M1.5, M1.7 | **G08**, **G10** | L | Conflict on stale save; undo conflict; SSE isolation and closure; pinned layout preserved |
| **M1.12 Home, governance, hardening** | Initial home (recent changes since last visit, unverified/disputed, pending Change Sets, graph preview), audit views (admin full, member per-record), Internal Only downgrade flow, accessibility pass, performance validation | M1.9, M1.10, M1.11 | **H01**, **SEC08**, **U01 (M1)**, **W02**, **SEC03 (M1 owner)** | L | Full M1 isolation suite; axe; performance report |

**M1 exit:** all M1 criteria pass; DGE and M&A walkthroughs reproducible via UI on synthetic fixtures; performance report on a 5k-node workspace; security review.

---

## M2 — Octopus AI
**Entry gate:** AI evaluation thresholds approved; taint/intent-anchoring rules signed off by the product owner; LLM channel for synthetic data agreed.  
**Usable outcome:** grounded questions, evidence-backed recommendations, and safe natural-language graph changes.

| Slice | Scope | Depends on | Criteria (owned in bold) | Size | Key tests |
|---|---|---|---|---|---|
| **M2.0 AI foundations** | LLMProvider port, approved-channel adapter, scripted/recorded fakes, usage metering & budgets, conversation store (workspace + user RLS), eval harness | M1 | A06 (contributes: context reset) | M | Fake determinism; budgets; conversation isolation |
| **M2.1 Read tools & grounded Q&A** | Read tools, AI panel with scope chip, streaming progress, citations → graph highlight, grounding verifier, distribution propagation | M2.0 | **A01**, **A06**, A05 (contributes: distribution) | L | Grounding & unknown suites; isolation via AI tools |
| **M2.2 Write tools & execution policy** | Command-derived registry, server-assigned category (allowlist, taint, anchoring, unique resolution, cumulative threshold), direct execution with undo, confirmations with exact typed diff, manual-only absence | M2.1 | **A02**, **A03**, **A08**, A07 (contributes: injection, no AI-set strength), SEC01 (AI column) | L | Category boundaries; injection corpus; registry absence; viewer AI write rejected |
| **M2.3 AI Change Sets** | AI proposals into Change Sets with rationale, claim dims, citations; inline review | M2.2 | **A04** | M | Fingerprint invalidation; approver recheck |
| **M2.4 Advisor contract** | Structured recommendations, rendering, unknowns-to-tasks, profiling refusal & reframe | M2.1, M2.2 | **A05**, **A07** | M | Contract completeness; claim-type labelling; profiling suite; calibrated usefulness rubric |

**M2 exit:** parity and AI security evaluations pass recorded thresholds; cost per typical question measured.

---

## M3 — Octopus Capture
**Entry gate:** capture evaluation thresholds approved.  
**Usable outcome:** pasted notes become reviewed graph updates in minutes; the graph stays current; assessments available in synthetic workspaces.

| Slice | Scope | Depends on | Criteria (owned in bold) | Size | Key tests |
|---|---|---|---|---|---|
| **M3.0 Extraction pipeline** | Async capture job (initiator rechecked), segmentation with offsets, ontology-constrained extraction, span verification, claim types incl. proposal/assumption, note as evidence, capture UI | M2 | **C01** | L | Precision/recall vs thresholds; span verification; injected notes cannot write |
| **M3.1 Entity resolution & merge** | Deterministic matching, model disambiguation for ambiguous only, merge/unmerge with redirects | M3.0 | **C02**, **C04** | L | Matching suite; merge reversibility; cross-workspace redirect 404 |
| **M3.2 Contradictions & maintenance** | Contradiction detection, supersede/keep both/reject, staleness periods and defaults, reconfirmation, **Home: stale/expiring items** | M3.0 | **C03**, **C05** | M | Contradiction fixtures; stale claims on Home; advisor discounts stale |
| **M3.3 Assessments** | Dimensions, CRUD with required fields, challenge/correct/invalidate, expiry (contributes C05), enablement by data flag, disable behaviour, rejection via UI/API/import/AI | M1.8, M2.2 | **C06** | M | Required fields; disabled ⇒ none creatable/visible; expired excluded from AI |
| **M3.4 Retention & personal data** | Retention policies & jobs, personal-data locate/correct/delete across all stores, WORM deletion ledger, restore-replay procedure | M3.3 | **C07**, **SEC05** | L | Deletion completeness; ledger replay after restore drill |

**M3 exit:** capture evaluations pass thresholds; J2 on synthetic notes (≤ 3 min typical meeting); deletion suite and restore drill green.

---

## M4 — Octopus Intelligence
**Usable outcome:** a daily home that tells consultants what matters, one-click briefs, onboarding and handover — pilot-ready.

| Slice | Scope | Depends on | Criteria (owned in bold) | Size | Key tests |
|---|---|---|---|---|---|
| **M4.0 Insights engine** | Deterministic rules, each linking to graph | M3 | **N03** | M | One fixture per rule; every insight has a graph link |
| **M4.1 Full home** | Six home components, insight deep links, on-demand AI recommendation per insight | M4.0 | **N01** | M | Playwright J4 |
| **M4.2 Briefs & onboarding** | One-click brief, onboarding overview | M2.4 | **N02**, **N04** | M | J1 ≤ 1 min; J5 flow |
| **M4.3 Egress** | Export, client-facing handover (hard exclusions), authorized disclosure (non-client), egress events | M1.12, M3.3 | **N05**, **X01**, **SEC04 (M4 owner)** | M | Exclusions incl. no override path; non-admin rejection |
| **M4.4 Lifecycle & pilot readiness** | Offboarding (sessions, tokens, SSE, jobs), close-out freeze, deletion after retention (partition drop procedure), penetration test (book ≥ 6 weeks ahead), performance & accessibility audit, pilot runbook | M4.3, M3.4 | **SEC06**, U01 (final audit) | L | Offboarding refusal; frozen workspace allows deletions only; pen-test findings closed |

**M4 exit:** J1–J5 demonstrable on synthetic DGE; pilot readiness review; real data only after approvals (DPA, DPIA, provider terms, hosting).

---

## Indicative effort and timeline
Sum of slice estimates: M1 ≈ 30–34 dev-weeks, M2 ≈ 10–12, M3 ≈ 10–12, M4 ≈ 8–10.

| Milestone | With 3 engineers working in parallel | With 2 engineers |
|---|---|---|
| M1 | 12–14 weeks | 16–18 weeks |
| M2 | 4–5 weeks | 6–7 weeks |
| M3 | 4–5 weeks | 6–7 weeks |
| M4 | 3–4 weeks | 5–6 weeks |

Assumes one engineer with strong frontend/graph skills and one with Python/PostgreSQL depth. These are planning estimates, not commitments; they will be re-baselined from actual progress after each M1.0 checkpoint.
