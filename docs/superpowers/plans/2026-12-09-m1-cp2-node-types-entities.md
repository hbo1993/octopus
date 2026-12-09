# M1.0 CP2 — Node types & entities Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Administrators define node types and their properties; editors create, edit, archive and restore entities whose property values are validated against those definitions; everyone in the workspace browses an entity list and entity pages.

**Architecture:** New `ontology` and `graph` modules in the API modular monolith, following the CP1 pattern (`commands.py` handlers dispatched through `octopus.modules.commands.bus.dispatch`, `queries.py` reads via `workspace_session`, `schemas.py`, `api.py`). Property values are claim rows (`property_value`) with minimal claim columns; a per-workspace validator compiler builds Pydantic models from `property_def` rows, cached by `(workspace_id, ontology_revision)`. The web app adds an admin "Node types" page and "Entities" list/detail pages with forms generated from the same definitions (zod, UX only).

**Tech Stack:** As CP1 — Python 3.13, FastAPI, Pydantic v2, SQLAlchemy 2 async, Alembic, PostgreSQL 17 RLS; React 19, TanStack Router/Query, Tailwind v4, shadcn/ui, zod, Vitest, Playwright.

**Spec:** `docs/ROADMAP.md` (CP2 row), `docs/DATA_MODEL.md` §3–§5, §14, `docs/ARCHITECTURE.md` §1a, `docs/SECURITY.md`, `docs/PRODUCT_SPEC.md` §4.2, `docs/UI_DESIGN.md`. CP1 plan: `docs/superpowers/plans/2026-12-08-m1-cp1-shell-workspaces.md`.

## Global Constraints

- Synthetic data only; all fixtures use `@synthetic.test` users and invented names.
- Every write goes through `dispatch()`; every read uses `workspace_session` with a member context; non-member or foreign IDs → `404 not_found` identical to missing.
- Every new tenant table: `workspace_id uuid NOT NULL`, PK `(workspace_id, id)`, composite FKs `(workspace_id, x_id)`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, split `*_app` (requires `octopus_is_member`) and `*_owner` policies exactly as migration `0002_rls_membership.py`; grants to `octopus_app` limited to what handlers need (no DELETE on claim tables).
- Audit: `field_keys` hold property **keys** and `display_name`/`label` only — never values; `target_ids` hold IDs.
- Error types only from §1a: `validation_failed`, `version_conflict`, `forbidden_action`, `not_found`, `confirmation_required`, `unauthenticated`.
- Optimistic concurrency: mutating an existing node, node type or property def requires `If-Match: "<version>"`; missing → `422 validation_failed` (`detail: "If-Match required"`); stale → `409 version_conflict` with `current_version`.
- Keys: `^[a-z][a-z0-9_]{0,62}$`, unique per workspace (node types) / per node type (properties), **immutable**; derived from label when omitted (lowercase, non-alnum → `_`, collapse, dedupe with `_2`, `_3`…).
- Unknown ≠ zero: no row = unknown; never default numbers to 0.
- Limits: label ≤ 120 chars, description ≤ 2000, display_name 1–300, ≤ 100 node types per workspace, ≤ 100 property defs per type, ≤ 200 options per select, short_text default max 500, long_text max 20000.
- No new services or dependencies beyond `zod` (web) if not already present.

## Decisions taken in this plan (provisional, record in DATA_MODEL "Issues for the lead" if challenged)

1. **CP2 datatypes:** `short_text, long_text, number, percentage, boolean, date, single_select, multi_select, url`. `money, date_range, user_ref` and temporal properties land in M1.2/M1.4 (the `datatype` CHECK already lists all twelve).
2. **Node-level version:** `node.version` increments on any change to the node or its property values; `If-Match` targets the node. Per-value `version` columns exist but are not yet exposed for `If-Match`.
3. **Overwrite = supersede:** changing a value inserts a new active row and sets the old row `lifecycle='superseded', superseded_by_id=<new>`. Clearing to unknown sets the old row `lifecycle='archived'`. History stays queryable (endpoint deferred to M1.6).
4. **Archive:** node archive = `node.lifecycle='archived'` (+ `archived_at`); restore returns it to `active`. Archived nodes are excluded from the list by default and read-only until restored. Node type archive sets `archived_at`; archived types reject new nodes but existing nodes stay readable/editable.
5. **Ontology revision:** `workspace.ontology_revision bigint NOT NULL DEFAULT 0`, bumped by every ontology command; the `ontology_revision` snapshot table is deferred to M1.9 (schema evolution).
6. **Property def edits in CP2:** label, description, required_for_complete, display_order, is_personal_data, add options, deprecate options. **Not** datatype changes, option removal or constraint tightening (M1.9 migrations).
7. **Role matrix rows** (transcribed from spec §4.2; product owner to confirm): `ontology.*` admin / `confirmation`; `graph.create_node`, `graph.update_node` editor / `direct_eligible`; `graph.archive_node`, `graph.restore_node` editor / `confirmation`.

## Review Focus

1. **Deprecated option on an existing value** — the entity page must still render it (flagged "deprecated"), saving the node without touching that property must succeed, but choosing it anew must fail. → Task 4 test `test_deprecated_option_kept_on_unrelated_edit`.
2. **Concurrent edits** — two editors saving the same node version: second gets 409 and the UI keeps their unsaved input and offers reload. → Task 4 `test_stale_if_match_conflicts`, Task 6 vitest `keeps input on version conflict`.
3. **Number input as float/locale string** (`1e3`, `"1,5"`, `NaN`, JSON number `0.1`) — API accepts only canonical decimal strings and rejects the rest with a field-located 422; UI normalises `1,5`→ error message, not silent 0. → shared fixture cases in Task 2.
4. **Making a property required after entities exist** — existing nodes become `is_draft=true` (incomplete) without any data loss; `ontology.update_property_def` recomputes `is_draft` for that type's nodes in the same transaction. → Task 4 `test_required_flag_recomputes_draft`.
5. **Foreign IDs smuggled in payloads** — a node type ID / node ID / property def ID from another workspace in path or body behaves as not found. → Task 1 RLS tests + Task 4 `test_foreign_ids_not_found`.

---

### Task 1: Migration 0003 — ontology and instance tables with RLS

**Files:**
- Create: `apps/api/migrations/versions/0003_cp2_ontology_nodes.py`
- Create: `apps/api/octopus/modules/ontology/__init__.py`, `apps/api/octopus/modules/ontology/models.py`
- Create: `apps/api/octopus/modules/graph/__init__.py`, `apps/api/octopus/modules/graph/models.py`
- Test: `apps/api/tests/test_rls_cp2.py`

**Interfaces:**
- Produces tables (columns beyond the shared `workspace_id, id, created_at, created_by, updated_at, updated_by`):
  - `workspace.ontology_revision bigint NOT NULL DEFAULT 0` (added column)
  - PG enums `distribution`, `claim_type`, `claim_origin`, `claim_verification`, `claim_lifecycle` with the DATA_MODEL §5.1 values (`claim_lifecycle`: `active, superseded, expired, invalidated, archived, pending`)
  - `node_type(key, label, description, icon, color, version int, archived_at, distribution_default)`; `UNIQUE (workspace_id, key)`
  - `property_def(node_type_id, key, label, description, datatype, required_for_complete, options jsonb, constraints jsonb, is_personal_data, display_order int, version, deprecated_at)`; `node_type_id NOT NULL` in CP2 (exclusive arc column `relationship_type_id` added in CP3); `UNIQUE (workspace_id, node_type_id, key)`; datatype CHECK lists all twelve
  - `node(node_type_id, display_name, is_draft, archived_at, <minimal claim columns>)`
  - `property_value(property_def_id, node_id, value_state, value jsonb, <minimal claim columns>)`, `CHECK ((value_state='value') = (value IS NOT NULL))`; partial unique index `(workspace_id, node_id, property_def_id) WHERE lifecycle='active'`
  - Minimal claim columns: `claim_type DEFAULT 'fact'`, `origin DEFAULT 'manual'`, `verification DEFAULT 'unverified'`, `lifecycle DEFAULT 'active'`, `distribution DEFAULT 'standard'`, `asserted_by uuid NOT NULL`, `recorded_at`, `superseded_by_id uuid`, `version int NOT NULL DEFAULT 1`, `conformance DEFAULT 'ok'`, `conformance_issues jsonb DEFAULT '[]'`, with the §5.1 CHECKs that apply (`claim_type <> 'assessment'`, `lifecycle <> 'pending'`, superseded ⇔ superseded_by_id)
  - Indexes: `node (workspace_id, node_type_id, lower(display_name))`, `node (workspace_id, lifecycle)`
- Produces SQLAlchemy Core `Table` objects in the two `models.py` files, matching the CP1 `workspaces/models.py` style.

- [x] **Step 1: Write failing RLS tests** in `test_rls_cp2.py`, reusing CP1 helpers (`tests/helpers.py`): for each of `node_type, property_def, node, property_value`:
  - `test_<table>_invisible_to_non_member_context` — set `app.workspace_id` to a real workspace and `app.user_id` to a non-member → `SELECT count(*)` is 0 and INSERT raises an RLS error.
  - `test_<table>_cross_workspace_isolated` — member of A with context A sees 0 rows of B.
  - `test_composite_fk_rejects_cross_workspace_reference` — inserting a `node` in A whose `node_type_id` belongs to B fails with FK violation (as owner in a fixture).
  - `test_app_role_cannot_delete_claim_rows` — `DELETE FROM property_value` as app role → permission denied.
- [x] **Step 2:** `make test` → new tests fail (tables missing).
- [x] **Step 3:** Write migration 0003 (with working `downgrade`) and models, reusing the policy-creation helper pattern from 0002 (copy, don't import migration modules). Grants to `octopus_app`: SELECT/INSERT/UPDATE on the four tables; UPDATE on `workspace(ontology_revision)` column only if not already granted.
- [x] **Step 4:** `make migrate && make test` → all pass.
- [x] **Step 5:** Commit `feat(api): CP2 schema — node types, property defs, nodes, property values with RLS`.

### Task 2: Validator compiler and shared validation fixtures

**Files:**
- Create: `apps/api/octopus/modules/ontology/compiler.py`
- Create: `fixtures/validation/property_cases.json` (repo root; shared by API and web)
- Test: `apps/api/tests/test_compiler.py`

**Interfaces:**
- Consumes: `property_def` rows (Task 1).
- Produces:
  - `PropertyDefSpec` (frozen Pydantic model): `id: UUID, key: str, label: str, datatype: Datatype, required_for_complete: bool, options: list[OptionSpec], constraints: dict[str, Any], deprecated_at: datetime | None`; `OptionSpec(key, label, order, deprecated: bool)`.
  - `PropertyInput` — discriminated union on `state`: `{"state":"value","value": <json>} | {"state":"empty"} | {"state":"none"}`.
  - `compile_validator(node_type_id: UUID, defs: Sequence[PropertyDefSpec]) -> CompiledType` with
    - `CompiledType.validate_inputs(inputs: Mapping[str, PropertyInput | None], *, existing: Mapping[str, Any] | None = None) -> dict[str, PropertyInput | None]` — raises `ValidationFailed(errors=[{"loc": ["properties", key, ...], "code": str, "msg": str}])` (no submitted values in errors); unknown keys → code `unknown_property`; `existing` lets an unchanged deprecated option pass.
    - `CompiledType.is_complete(active: Mapping[str, Any]) -> bool` — all `required_for_complete` keys have an active row with state `value` (empty/none count as present — "explicitly none" is an answer).
  - `get_compiled(session, workspace_id, node_type_id) -> CompiledType` — cached in-process by `(workspace_id, ontology_revision, node_type_id)` (`functools.lru_cache`-style dict, max 256 entries).
- Canonical encodings (DATA_MODEL §4): number/percentage = decimal string matching `^-?\d+(\.\d+)?$` (percentage 0–100); boolean JSON bool; date `{"date":"YYYY-MM-DD","precision":"day|month|quarter|year"}` where month/quarter/year require day `01` and quarter requires month ∈ {01,04,07,10}; single_select option key; multi_select distinct keys list; url `http`/`https` only, ≤ 2048 chars; text max length from `constraints.max_length` or defaults.

- [x] **Step 1:** Write `fixtures/validation/property_cases.json`: list of `{"datatype", "constraints", "options"?, "input", "valid": bool, "code"?: str}` — at least 4 valid and 4 invalid per CP2 datatype, including: `"1e3"`, `"1,5"`, `"NaN"`, JSON number `0.1` (invalid number); `"101"` (invalid percentage); `"javascript:alert(1)"`, `"ftp://x"` (invalid url); duplicate multi-select keys; unknown option key; deprecated option key (invalid on new write); `{"date":"2026-02-15","precision":"month"}` (invalid); short_text of 501 chars (invalid).
- [x] **Step 2:** Write `test_compiler.py`: `test_shared_fixture_cases` (parametrised over the JSON), `test_unknown_property_rejected`, `test_errors_never_echo_values` (assert the submitted string is absent from `str(exc.errors)`), `test_deprecated_option_allowed_when_unchanged`, `test_complete_counts_none_and_empty_as_answered`, `test_cache_invalidates_on_revision_bump`.
- [x] **Step 3:** Run → fail. **Step 4:** Implement `compiler.py` with `pydantic.create_model` per datatype field validators. **Step 5:** Run → pass; `make lint typecheck`.
- [x] **Step 6:** Commit `feat(api): ontology validator compiler with shared validation fixtures`.

### Task 3: Ontology commands, queries and API (node types, property defs)

**Files:**
- Create: `apps/api/octopus/modules/ontology/{commands,queries,schemas,api}.py`
- Modify: `apps/api/octopus/modules/commands/policy.py` (add policies), `apps/api/octopus/main.py` (include router), `apps/api/tests/fixtures/role_matrix.yaml` (add rows), `apps/api/tests/test_role_matrix.py` (cover new commands)
- Test: `apps/api/tests/test_ontology.py`

**Interfaces:**
- Commands (name → handler), all `Policy(required_role="admin", ai_exposure="confirmation")`; each bumps `workspace.ontology_revision` and its row `version`:
  - `ontology.create_node_type` `CreateNodeType(key: str | None, label, description: str | None, icon: str | None, color: str | None)`
  - `ontology.update_node_type` `UpdateNodeType(node_type_id, expected_version: int, label?, description?, icon?, color?)`
  - `ontology.archive_node_type` / `ontology.restore_node_type` `(node_type_id, expected_version)`
  - `ontology.add_property_def` `AddPropertyDef(node_type_id, key: str | None, label, datatype, description?, required_for_complete=False, is_personal_data=False, options: list[OptionIn] | None, constraints: dict | None)` — options required (≥1) for selects and forbidden otherwise; option keys follow key rules
  - `ontology.update_property_def` `UpdatePropertyDef(property_def_id, expected_version, label?, description?, required_for_complete?, is_personal_data?, display_order?, add_options: list[OptionIn] = [], deprecate_option_keys: list[str] = [])` — when `required_for_complete` changes, recompute `node.is_draft` for all nodes of the type in the same transaction (via `get_compiled`)
- Routes under `/api/v1/workspaces/{workspace_id}`:
  - `GET /node-types?include_archived=false` → `list[NodeTypeOut]`; `NodeTypeOut{id, key, label, description, icon, color, version, archived_at, properties: list[PropertyDefOut]}`; `PropertyDefOut{id, key, label, description, datatype, required_for_complete, is_personal_data, options, constraints, display_order, version}`
  - `POST /node-types` → 201; `PATCH /node-types/{id}`; `POST /node-types/{id}/archive`; `POST /node-types/{id}/restore`
  - `POST /node-types/{id}/properties` → 201 `PropertyDefOut`; `PATCH /node-types/{id}/properties/{property_id}`
  - All writes: `CsrfProtected`; PATCH/archive/restore need `If-Match`.
- Shared helper (Produces, used by Task 4): `octopus/platform/http.py` `parse_if_match(request: Request) -> int`.

- [x] **Step 1:** Add role-matrix rows (Decision 7) and extend `test_role_matrix.py` so every POLICY entry has a matrix row and every cell is exercised over HTTP.
- [x] **Step 2:** Write `test_ontology.py`: `test_admin_creates_node_type_with_derived_key` (label "Key Stakeholder" → key `key_stakeholder`; second "Key Stakeholder" → `key_stakeholder_2`), `test_key_is_immutable` (PATCH with `key` → 422), `test_invalid_key_rejected`, `test_editor_cannot_change_schema` (403 forbidden_action), `test_add_select_property_requires_options`, `test_update_property_add_and_deprecate_options` (deprecated option still listed with `deprecated: true`), `test_cannot_change_datatype` (422), `test_stale_if_match_conflicts` (409 with `current_version`), `test_missing_if_match_422`, `test_archived_type_hidden_by_default_and_listed_with_flag`, `test_ontology_revision_bumps`, `test_audit_records_keys_not_labels_values` (audit `field_keys` ⊆ property keys + `label`, etc.), `test_limits_enforced` (101st property → 422).
- [x] **Step 3:** Run → fail. **Step 4:** Implement. **Step 5:** `make test lint typecheck` → pass; `make openapi`.
- [x] **Step 6:** Commit `feat(api): node type and property definition commands and API`.

### Task 4: Node commands, queries and API (entities)

**Files:**
- Create: `apps/api/octopus/modules/graph/{commands,queries,schemas,api}.py`
- Modify: `policy.py`, `main.py`, `role_matrix.yaml`
- Test: `apps/api/tests/test_nodes.py`

**Interfaces:**
- Consumes: `get_compiled`, `PropertyInput` (Task 2); `parse_if_match` (Task 3).
- Commands:
  - `graph.create_node` `CreateNode(node_type_key: str, display_name: str, properties: dict[str, PropertyInput] = {})` — editor, `direct_eligible`; rejects archived node type (422 code `node_type_archived`); sets `is_draft = not is_complete`.
  - `graph.update_node` `UpdateNode(node_id, expected_version, display_name: str | None, properties: dict[str, PropertyInput | None] = {})` — editor, `direct_eligible`; `None` = clear to unknown; unchanged values are no-ops (no supersede, no version bump if nothing changed); recomputes `is_draft`; rejects archived nodes (422 `node_archived`).
  - `graph.archive_node` / `graph.restore_node` `(node_id, expected_version)` — editor, `confirmation`.
  - Audit `field_keys`: changed property keys plus `display_name` when changed.
- Routes under `/api/v1/workspaces/{workspace_id}`:
  - `GET /nodes?type=<key>&q=<text>&include_archived=false&limit=50&cursor=<opaque>` → `NodePage{items: list[NodeSummary], next_cursor: str | None}`; `NodeSummary{id, type: {id,key,label}, display_name, is_draft, lifecycle, updated_at, version}`; ordered by `lower(display_name), id` (keyset cursor); `q` is a case-insensitive substring on display_name (escape `%`/`_`); `limit` 1–200.
  - `GET /nodes/{id}` → `NodeOut` per DATA_MODEL §14 subset: `{id, type, display_name, is_draft, lifecycle, version, claim{claim_type, origin, verification, lifecycle, distribution, asserted_by, recorded_at}, properties: {key: {id, state, value?, version, conformance, deprecated_option?: bool}}, created_at, updated_at}`; unknown properties absent.
  - `POST /nodes` → 201 `NodeOut`; `PATCH /nodes/{id}` (If-Match); `POST /nodes/{id}/archive`; `POST /nodes/{id}/restore` (If-Match).

- [x] **Step 1:** Add role-matrix rows; write `test_nodes.py`: `test_editor_creates_node_with_valid_properties`, `test_invalid_property_422_with_field_loc`, `test_viewer_cannot_create` (403), `test_draft_when_required_missing_and_complete_when_filled`, `test_update_supersedes_old_value` (old row `superseded` with `superseded_by_id`, one active row), `test_clear_to_unknown_archives_value` (property absent in GET), `test_empty_and_none_states_roundtrip`, `test_noop_update_keeps_version`, `test_stale_if_match_conflicts`, `test_deprecated_option_kept_on_unrelated_edit` (Review Focus 1; GET shows `deprecated_option: true`), `test_archived_node_type_rejects_new_nodes`, `test_archive_and_restore_node` (excluded from list unless `include_archived=true`; PATCH on archived → 422), `test_list_filters_search_and_paginates` (create 7 nodes, `limit=3` → 3 pages, no duplicates; `q="50%"` matches literally), `test_foreign_ids_not_found` (node/type IDs from workspace B via A's routes → 404, identical body to random UUID), `test_audit_has_keys_only` (no submitted value text in any `audit_event` column), `test_create_rolls_back_atomically` (one invalid property → no node row, no audit row), `test_required_flag_recomputes_draft` (create node, then admin marks a property required → GET node shows `is_draft: true`; values unchanged; unmark → `false`).
- [x] **Step 2:** Run → fail. **Step 3:** Implement. **Step 4:** `make test lint typecheck` pass; `make openapi`.
- [x] **Step 5:** Commit `feat(api): entity commands, list and detail API with claim-row property values`.

### Task 5: Web — node types admin

**Files:**
- Modify: `apps/web/src/api/schema.d.ts` (regenerate: `pnpm --dir apps/web gen:api`), `apps/web/src/api/types.ts` (aliases `NodeType`, `PropertyDef`, `Datatype`, …), `apps/web/src/app/router.tsx` (route `/w/$workspaceId/admin/node-types`), admin navigation
- Create: `apps/web/src/features/ontology/{api.ts, NodeTypesPage.tsx, NodeTypeDialog.tsx, PropertyDefDialog.tsx, OptionsEditor.tsx, datatypes.ts}`
- Test: `apps/web/src/features/ontology/NodeTypesPage.test.tsx`

**Interfaces:**
- Consumes: Task 3 routes.
- Produces: `useNodeTypes(workspaceId)` TanStack Query hook (key `["workspaces", id, "node-types"]`) — reused by Task 6.
- UI (follow `docs/UI_DESIGN.md` and the CP1 shell/components; use frontend-design skill): list of node types with color/icon chip, property count, archived toggle; create/edit dialog (label → live key preview, key editable only on create); property dialog with datatype select (human labels from `datatypes.ts`), required toggle, personal-data toggle with the spec §4.2 reminder text "Only enter information appropriate for every workspace member.", options editor for selects (add, reorder, deprecate — no delete of saved options); archive/restore with confirmation dialog. Non-admins see the page read-only (no create/edit affordances). Loading/empty/error/forbidden states.

- [x] **Step 1:** Write vitest: `admin can create a node type and sees derived key preview`, `editor sees node types read-only`, `select property requires at least one option`, `version conflict shows reload prompt`.
- [x] **Step 2:** Run → fail. **Step 3:** Implement. **Step 4:** `pnpm --dir apps/web test lint typecheck build` pass.
- [x] **Step 5:** Commit `feat(web): node types and property definitions admin`.

### Task 6: Web — entities list, create and detail

**Files:**
- Modify: `router.tsx` (routes `/w/$workspaceId/entities`, `/w/$workspaceId/entities/$nodeId`), shell navigation, `types.ts`
- Create: `apps/web/src/features/entities/{api.ts, EntitiesPage.tsx, CreateEntityDialog.tsx, EntityPage.tsx, PropertyField.tsx, PropertyValueView.tsx, compileSchema.ts}`
- Test: `apps/web/src/features/entities/compileSchema.test.ts`, `EntityPage.test.tsx`, `EntitiesPage.test.tsx`

**Interfaces:**
- Consumes: Task 4 routes; `useNodeTypes` (Task 5); `fixtures/validation/property_cases.json` (Task 2).
- Produces: `compileSchema(defs: PropertyDef[], mode: "draft" | "complete"): z.ZodType` — UX only; server stays authoritative and server 422 `loc`s map onto fields.
- UI: list (table) with type filter, debounced search, "Show archived" toggle, "Incomplete" badge, keyset "Load more"; create dialog (type → display name → generated fields; saving with missing required fields allowed, shows "Saved as incomplete"); entity page shows each defined property with explicit states: Unknown (no value, muted "Unknown"), Empty, None ("Not applicable"), value; deprecated option flagged; editor inline edit with Save/Cancel, per-field "Set unknown / Empty / Not applicable" menu; archive/restore with confirmation; version conflict keeps unsaved input and offers "Reload latest". Viewers see no edit affordances. Long-text fields marked personal data show the reminder text.

- [x] **Step 1:** Write vitest: `compileSchema agrees with shared fixture cases` (iterate the JSON), `shows Unknown, Empty and Not applicable distinctly`, `keeps input on version conflict`, `viewer sees no edit controls`, `server field errors map onto fields`, `list filters by type and search`.
- [x] **Step 2:** Run → fail. **Step 3:** Implement. **Step 4:** web checks pass.
- [x] **Step 5:** Commit `feat(web): entities list, creation and entity page`.

### Task 7: End-to-end, docs, review

**Files:**
- Create: `apps/web/e2e/cp2.spec.ts`
- Modify: `README.md` (what works), `docs/ROADMAP.md` (CP2 status line), `docs/DATA_MODEL.md` "Issues for the lead" (Decisions 1–6 if they deviate)

- [x] **Step 1:** Playwright: `admin defines Person type with properties, editor creates and edits an entity` (admin `alice` creates workspace and type "Person" with `seniority` single_select required and `email` url; adds `bob` as editor; bob creates "Demo FDE A" incomplete, fills seniority → no longer incomplete; edits value; archives); `viewer cannot edit entity` (forced PATCH from page context → 403); `foreign entity URL is not found`.
- [x] **Step 2:** `OCTOPUS_CI_E2E=1 ./scripts/ci.sh` → passes.
- [x] **Step 3:** Independent reviews in parallel: octopus-security (RLS on new tables, foreign-ID handling, audit content, validation bypass, error leakage) and octopus-qa (acceptance coverage vs this plan). Fix confirmed findings with regression tests.
- [x] **Step 4:** Commit `test(e2e): CP2 flows; docs: CP2 status` and any `fix(security): …` commits separately.
