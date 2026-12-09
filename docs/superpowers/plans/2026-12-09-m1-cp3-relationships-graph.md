# M1.0 CP3 — Relationship types & interactive graph Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Administrators define relationship types (forward/inverse labels, symmetric, allowed endpoint types, self-loop rule); editors connect entities and archive relationships; everyone explores an interactive graph that opens focused on an entity, expands, selects and (for editors) connects by drag or keyboard.

**Architecture:** Extend the CP2 `ontology` and `graph` modules with relationship types and relationships (same command bus, RLS, audit, If-Match and lock conventions). A server-side neighbourhood query (recursive CTE, node cap, hub guard, 2 s statement timeout) feeds the graph view. The web app gets a library-agnostic `GraphCanvas` adapter in `src/graph/` (UI_DESIGN §4.2) with a Cytoscape.js baseline implementation (ADR-0010 candidate); the M1.1 spike can replace the implementation behind the same props without touching features.

**Tech Stack:** As CP2, plus `cytoscape`, `cytoscape-fcose` (organic layout) and `cytoscape-edgehandles` (drag-to-connect) in a lazy-loaded graph chunk.

**Spec:** `docs/ROADMAP.md` (CP3 row), `docs/DATA_MODEL.md` §3.1 (relationship_type), §5.3 (relationship), §7.1 (neighbourhood), §14, plus its "Issues for the lead" CP3 notes; `docs/UI_DESIGN.md` §3b (graph workspace), §3c (relationships in the inspector), §4.2 (adapter API), §6 (keyboard/a11y); `docs/decisions/0010-graph-visualization-library.md`; `docs/PRODUCT_SPEC.md` §4.2; CLAUDE.md. CP2 plan: `docs/superpowers/plans/2026-12-09-m1-cp2-node-types-entities.md`.

## Global Constraints

- All CP2 Global Constraints apply unchanged (synthetic data; writes via `dispatch()`; member-context reads; foreign IDs → 404 identical to missing; new tenant tables with composite FKs, FORCE RLS and split `*_app`/`*_owner` policies, no DELETE grant on claim tables; audit `field_keys` keys only; §1a error types only; `If-Match` on mutations of existing rows; immutable keys `^[a-z][a-z0-9_]{0,62}$` derived from labels; no value echo in errors; C0-control and body-size rules).
- Every `graph.*` command uses `lock="share"`; every ontology command bumps `workspace.ontology_revision` first.
- Relationships are **directed, typed and validated**; symmetric types are stored once with `source_id < target_id` and shown without arrowheads. Labels: the node's point of view uses the forward label when it is the source and the inverse label when it is the target.
- **Unknown is not zero:** no relationship recorded ≠ "none".
- Layout positions are never stored with graph facts; unsaved positions live only in browser `sessionStorage` (ARCHITECTURE §1a).
- The graph never loads the whole workspace: it opens focused (ego network), depth 1 default, max 2 in CP3; visible cap 300 nodes with a "Showing 300 of N" notice.
- Limits: ≤ 100 relationship types per workspace; labels ≤ 120; neighbourhood `limit` 1–300 (default 300), `hub_limit` 200, `statement_timeout` 2 s.
- New web dependencies only: `cytoscape`, `cytoscape-fcose`, `cytoscape-edgehandles` (+ types). Graph code lazy-loaded; added gz ≤ 200 KB.

## Decisions taken in this plan (provisional)

1. **CP3 relationship scope:** type, endpoints, labels, symmetric, self-loop, archive. **Deferred to M1.4:** business validity / as-of, context node, cardinality scopes (`max_per_*`), duplicate policies other than the CP3 rule below, end vs delete, association types. **Deferred to M1.7:** strength. **Deferred:** properties on relationships — so `property_value` stays node-owned and the exclusive arc noted in DATA_MODEL "Issues for the lead" moves to M1.4.
2. **Duplicate rule (CP3):** an identical active relationship (same type, source, target; for symmetric types the normalised pair) is rejected with `422 validation_failed` code `duplicate_relationship` and `conflicting_ids`, serialised by `pg_advisory_xact_lock(hashtextextended(ws:type:min(src,tgt):max(src,tgt), 0))`.
3. **Removal:** `graph.archive_relationship` (`lifecycle='archived'`, `archived_at`), restorable via `graph.restore_relationship`; archived relationships and relationships touching archived nodes are hidden from the graph and inspector lists by default. Source, target and type are immutable.
4. **Relationship type edits in CP3:** labels, description, color, archive/restore, and **adding** allowed endpoint types or switching an endpoint list to "any" (loosening). Tightening endpoints, changing `is_symmetric` or `allow_self_loop` → M1.9.
5. **Role matrix (transcribed from spec §4.2 rows "Create/edit nodes, relationships…" and "Archive / end relationship"):** `ontology.*_relationship_type` admin / `confirmation`; `graph.create_relationship` editor / `direct_eligible`; `graph.archive_relationship`, `graph.restore_relationship` editor / `confirmation`.
6. **Graph library:** CP3 ships the Cytoscape.js baseline behind `GraphCanvas`. **Ruling:** the M1.1 spike (React Flow vs Cytoscape, benchmark page) runs as its own plan immediately after CP3 rather than concurrently, to avoid two agents editing `src/graph/` and the router at once; the adapter contract keeps the swap cheap.

## Review Focus

1. **Symmetric storage and labels** — creating A–B and then B–A on a symmetric type must be a duplicate; the inspector shows the single label on both nodes; the canvas draws no arrowhead. → Task 3 `test_symmetric_stored_once_and_reverse_is_duplicate`, Task 5 test `symmetric relationship shows one label from both ends`.
2. **Endpoint rules both ways** — the Connect picker must offer inverse-direction entries ("Education Ontology led by Demo PM") and never offer a type whose endpoints don't fit; the server must reject a forced wrong-endpoint create. → Task 3 `test_endpoint_rules_enforced`, Task 5 `picker offers both directions and only allowed types`.
3. **Archived things disappearing silently** — archiving a node must hide its relationships in graph and inspector but keep them restorable; archived relationship types reject new relationships yet existing ones stay visible. → Task 3 `test_archived_node_hides_relationships`, `test_archived_type_rejects_new_relationships`.
4. **Hubs and big neighbourhoods** — focusing a node with > 300 neighbours returns 300, `truncated: true`, and the UI says "Showing 300 of N"; a hub (> 200 relationships) at depth 1 is returned but not expanded and flagged `expandable`. → Task 3 `test_neighbourhood_caps_and_hub_guard`, Task 6 `shows truncated notice`.
5. **Layout stability** — expanding a node must not move already-placed nodes (0 px displacement); positions survive a re-render and a page reload within the tab (sessionStorage) but are never sent to the server. → Task 6 tests `expand keeps existing positions`, `positions persist in session storage only`.

---

### Task 1: Migration 0006 — relationship types and relationships with RLS

**Files:**
- Create: `apps/api/migrations/versions/0006_cp3_relationships.py`
- Modify: `apps/api/octopus/modules/ontology/models.py` (add `relationship_type`), `apps/api/octopus/modules/graph/models.py` (add `relationship`)
- Test: `apps/api/tests/test_rls_cp3.py`

**Interfaces:**
- Produces tables (shared columns `workspace_id, id, created_at, created_by, updated_at, updated_by`):
  - `relationship_type(key, label, description, color, forward_label, inverse_label, is_symmetric bool, source_types uuid[] NULL, target_types uuid[] NULL, allow_self_loop bool DEFAULT false, version int, archived_at, distribution_default)`; `UNIQUE (workspace_id, key)`; `CHECK (NOT is_symmetric OR forward_label = inverse_label)`; when symmetric, `source_types` and `target_types` must be equal (CHECK `NOT is_symmetric OR source_types IS NOT DISTINCT FROM target_types`).
  - `relationship(relationship_type_id, source_id, target_id, archived_at, <minimal claim columns as on node>)`; composite FKs `(workspace_id, relationship_type_id)` → relationship_type, `(workspace_id, source_id)` and `(workspace_id, target_id)` → node; `CHECK ((lifecycle='archived') = (archived_at IS NOT NULL))`; claim CHECKs as node; indexes `(workspace_id, source_id) WHERE lifecycle='active'`, `(workspace_id, target_id) WHERE lifecycle='active'`, `(workspace_id, relationship_type_id)`.
  - Trigger or CHECK-by-handler for immutability of `source_id/target_id/relationship_type_id`: a `BEFORE UPDATE` trigger raising if they change (owner-owned function, pinned search_path).
- SQLAlchemy Core `Table` objects matching CP2 style.

- [ ] **Step 1:** Write failing tests in `test_rls_cp3.py` mirroring `test_rls_cp2.py` for both tables: non-member forged context sees 0 rows / INSERT blocked / UPDATE affects 0; cross-workspace isolation; composite FK rejects a relationship whose `source_id` belongs to another workspace; app role cannot DELETE; claim CHECKs (assessment, pending, superseded) rejected; archived CHECK both directions; `test_relationship_endpoints_immutable` (UPDATE of target_id raises); symmetric-type CHECKs.
- [ ] **Step 2:** Run → fail. **Step 3:** Write migration (working downgrade) + models. **Step 4:** `make migrate && make test lint typecheck` → pass.
- [ ] **Step 5:** Commit `feat(api): CP3 schema — relationship types and relationships with RLS`.

### Task 2: Relationship type commands, queries and API

**Files:**
- Modify: `apps/api/octopus/modules/ontology/{commands,queries,schemas,api}.py`, `apps/api/octopus/modules/commands/policy.py`, `apps/api/tests/fixtures/role_matrix.yaml`
- Test: `apps/api/tests/test_relationship_types.py`

**Interfaces:**
- Commands (admin, `confirmation`, `lock` default, bump `ontology_revision` first):
  - `ontology.create_relationship_type` `CreateRelationshipType(key: str | None, label, description?, color?, forward_label, inverse_label: str | None, is_symmetric=False, source_type_ids: list[UUID] | None, target_type_ids: list[UUID] | None, allow_self_loop=False)` — symmetric ⇒ `inverse_label` omitted or equal to forward, and target list = source list; endpoint IDs must be active node types of this workspace (foreign → 404); `None` = any.
  - `ontology.update_relationship_type` `(relationship_type_id, expected_version, label?, description?, color?, forward_label?, inverse_label?, add_source_type_ids: list[UUID] = [], add_target_type_ids: list[UUID] = [], source_any: bool = False, target_any: bool = False)` — loosening only (Decision 4); symmetric types keep labels equal and lists equal.
  - `ontology.archive_relationship_type` / `ontology.restore_relationship_type` `(relationship_type_id, expected_version)`.
- Routes under `/api/v1/workspaces/{workspace_id}`: `GET /relationship-types?include_archived=false` → `list[RelationshipTypeOut]` with `RelationshipTypeOut{id, key, label, description, color, forward_label, inverse_label, is_symmetric, source_types: list[{id,key,label}] | None, target_types: … | None, allow_self_loop, version, archived_at}`; `POST /relationship-types` 201; `PATCH /relationship-types/{id}` (If-Match); `POST /relationship-types/{id}/archive|restore` (If-Match).

- [ ] **Step 1:** Role-matrix rows (Decision 5) + `test_role_matrix.py` coverage. Write `test_relationship_types.py`: `test_admin_creates_relationship_type_with_derived_key`, `test_symmetric_requires_equal_labels_and_endpoints`, `test_endpoint_ids_must_be_workspace_node_types` (foreign → 404, archived node type → 422 `node_type_archived`), `test_update_only_loosens_endpoints` (removing an endpoint / toggling symmetric → 422), `test_editor_cannot_change_relationship_types` (403), `test_stale_if_match_conflicts`, `test_ontology_revision_bumps`, `test_audit_keys_only`, `test_limit_100_types`, `test_foreign_ids_not_found` (full-body equality with a random UUID).
- [ ] **Step 2:** Run → fail. **Step 3:** Implement. **Step 4:** `make test lint typecheck openapi` → pass.
- [ ] **Step 5:** Commit `feat(api): relationship type commands and API`.

### Task 3: Relationship commands, node relationships and neighbourhood API

**Files:**
- Modify: `apps/api/octopus/modules/graph/{commands,queries,schemas,api}.py`, `policy.py`, `role_matrix.yaml`
- Test: `apps/api/tests/test_relationships.py`, `apps/api/tests/test_neighbourhood.py`

**Interfaces:**
- Commands (`lock="share"`):
  - `graph.create_relationship` `CreateRelationship(relationship_type_key: str, source_id: UUID, target_id: UUID)` — editor, `direct_eligible`. Rules: both nodes active (archived node → 422 `node_archived`); type not archived (422 `relationship_type_archived`); source/target node types allowed (422 `endpoint_not_allowed` with `loc` `["body","source_id"]` or `["body","target_id"]`); self-loop only if allowed (422 `self_loop_not_allowed`); symmetric normalised to `source_id < target_id`; duplicate rule per Decision 2 (422 `duplicate_relationship`, `conflicting_ids`). Returns `RelationshipOut`.
  - `graph.archive_relationship` / `graph.restore_relationship` `(relationship_id, expected_version)` — editor, `confirmation`. Restore rejects if either endpoint node is archived (422 `node_archived`) or it would duplicate an active one.
- Queries / routes under `/api/v1/workspaces/{workspace_id}`:
  - `GET /relationships/{id}` → `RelationshipOut{id, type{id,key,label,is_symmetric}, source{id,display_name,type_key}, target{…}, label_from_source, label_from_target, lifecycle, version, claim{…}, created_at, updated_at}`.
  - `POST /relationships` → 201; `POST /relationships/{id}/archive|restore` (If-Match).
  - `GET /nodes/{node_id}/relationships?include_archived=false` → `list[NodeRelationshipOut{id, relationship_type{id,key}, label (from this node's point of view), direction: "outgoing"|"incoming"|"symmetric", other{id, display_name, type{id,key,label,color}}, lifecycle, version}]`, sorted by label then other display name; excludes relationships whose other endpoint is archived unless `include_archived`.
  - `GET /graph/neighbourhood?focus=<node_id>&depth=1|2&types=<key,key>&limit=300` → `Neighbourhood{focus_id, nodes: list[{id, display_name, type{id,key,label,color}, is_draft, depth, expandable: bool}], edges: list[{id, type_key, source_id, target_id, label, inverse_label, is_symmetric}], truncated: bool, total_nodes: int}`. SQL per DATA_MODEL §7.1 adapted to CP3 (no validity filter), `SET LOCAL statement_timeout = '2s'`, active nodes/relationships only, hub guard `hub_limit=200` (hubs returned, not expanded, `expandable=true`), `node_cap=limit` with `truncated`; `total_nodes` counts reachable nodes up to the cap+1 bound (report `total_nodes` as the exact count only when ≤ 2000, else 2000 and `truncated`). Edges returned only among returned nodes. Foreign/missing focus → 404.
- Audit `field_keys`: `["lifecycle"]` for archive/restore; create records the relationship type key? → **No** (keys of properties only): create uses `[]`.

- [ ] **Step 1:** Role-matrix rows; write `test_relationships.py`: `test_editor_creates_relationship`, `test_viewer_cannot_create` (403), `test_endpoint_rules_enforced` (both ends, forced wrong-endpoint), `test_any_endpoint_allows_all_types`, `test_self_loop_rule`, `test_symmetric_stored_once_and_reverse_is_duplicate`, `test_duplicate_rejected_with_conflicting_ids`, `test_concurrent_duplicate_creates_one_wins` (asyncio.gather two identical creates → one 201, one 422), `test_archived_type_rejects_new_relationships` (existing still listed), `test_archived_node_hides_relationships` (node archive → excluded from node relationships + neighbourhood; restore node → visible again), `test_archive_restore_relationship_with_if_match` (stale → 409), `test_node_relationships_labels_from_each_side` (forward on source, inverse on target, single label for symmetric), `test_foreign_ids_not_found` (foreign node ids in body → 404 identical body), `test_non_member_404_on_relationship_routes`, `test_audit_keys_only`.
- [ ] **Step 2:** Write `test_neighbourhood.py`: `test_depth_1_and_2`, `test_type_filter`, `test_neighbourhood_caps_and_hub_guard` (seed 350 neighbours → 300 nodes, `truncated`, `total_nodes` 351; a node with 210 relationships at depth 1 is `expandable` and its neighbours are not expanded at depth 2), `test_excludes_archived_nodes_and_relationships`, `test_edges_only_among_returned_nodes`, `test_cross_workspace_never_traversed` (an FK-impossible cross link can't exist, so assert focus in A never returns B's nodes and B focus → 404 for A members), `test_viewer_can_read_neighbourhood`.
- [ ] **Step 3:** Run → fail. **Step 4:** Implement. **Step 5:** `make test lint typecheck openapi` → pass.
- [ ] **Step 6:** Commit `feat(api): relationships, node relationships and neighbourhood API`.

### Task 4: Web — relationship types admin

**Files:**
- Modify: `apps/web/src/api/{schema.d.ts (regenerate),types.ts}`, `apps/web/src/app/router.tsx`, admin navigation in `src/components/shell/AppShell.tsx`
- Create: `apps/web/src/features/ontology/{RelationshipTypesPage.tsx, RelationshipTypeDialog.tsx, EndpointPicker.tsx}` (+ additions to `features/ontology/api.ts`)
- Test: `apps/web/src/features/ontology/RelationshipTypesPage.test.tsx`

**Interfaces:**
- Produces `useRelationshipTypes(workspaceId)` (keys under `ontologyKeys`), reused by Tasks 5–6.
- UI (Unit8 visual identity, existing patterns): route `/w/$workspaceId/admin/relationship-types`; list shows a sentence preview "**Person** leads **Project**" / "Project led by Person" (or "Any type"), symmetric badge, archived toggle; dialog with label → key preview (create only), forward and inverse label fields (inverse hidden and mirrored when symmetric), source and target endpoint pickers (multi-select of active node types or "Any type"), self-loop toggle, color presets; edit mode only allows loosening (existing endpoints shown locked). Archive/restore with confirmation. Read-only for non-admins. States: loading/empty/error/forbidden.

- [ ] **Step 1:** Vitest: `admin creates a relationship type with sentence preview`, `symmetric mirrors the inverse label and endpoints`, `edit mode cannot remove existing endpoints`, `editor sees relationship types read-only`, `version conflict keeps input`.
- [ ] **Step 2:** Run → fail. **Step 3:** Implement. **Step 4:** `pnpm --dir apps/web test lint typecheck build` → pass.
- [ ] **Step 5:** Commit `feat(web): relationship types admin`.

### Task 5: Web — relationships on the entity page and Connect dialog

**Files:**
- Create: `apps/web/src/features/relationships/{api.ts, RelationshipsSection.tsx, ConnectDialog.tsx, relationshipChoices.ts}`
- Modify: `apps/web/src/features/entities/EntityPage.tsx` (mount the section)
- Test: `apps/web/src/features/relationships/{relationshipChoices.test.ts, RelationshipsSection.test.tsx}`

**Interfaces:**
- Consumes: Task 3 routes; `useRelationshipTypes`, `useNodeTypes`.
- Produces: `relationshipChoices(source: {nodeTypeId}, target: {nodeTypeId}, types: RelationshipType[]): Choice[]` where `Choice = {typeKey, direction: "forward"|"inverse", sentence: {subject, verb, object}, sourceId, targetId}` — includes forward entries where (source,target) fit and inverse entries where (target,source) fit; symmetric types appear once; archived types excluded. Reused by the graph's drag-to-connect picker (Task 6). `ConnectDialog` (props: `workspaceId`, `from: NodeSummary`, optional preset `to`) — target search (debounced `GET /nodes?q=`), then the choice picker reading "Demo PM **leads** Education Ontology", submit → `POST /relationships` with the right direction; server 422 codes mapped to inline messages (duplicate shows a link to the existing relationship).
- UI: "Relationships" section on the entity page grouped by point-of-view label, each row: label, other node (link to its entity page) with type chip, "Open in graph" link (`/w/$ws/graph?focus=<id>`), archive (editor, confirmation). Empty state "No relationships recorded yet" (never "none"). "+ Connect" for editors; viewers see none. Archived entity → read-only section.

- [ ] **Step 1:** Vitest: `relationshipChoices offers both directions and only allowed types` (pure function table test incl. "any" endpoints, self-loop, symmetric once, archived excluded), `symmetric relationship shows one label from both ends`, `connect flow posts the chosen direction`, `duplicate error links the existing relationship`, `viewer sees no connect or archive controls`, `archive asks for confirmation and sends If-Match`.
- [ ] **Step 2:** Run → fail. **Step 3:** Implement. **Step 4:** web checks pass.
- [ ] **Step 5:** Commit `feat(web): relationships on entity page and Connect dialog`.

### Task 6: Web — GraphCanvas adapter (Cytoscape baseline) and graph page

**Files:**
- Create: `apps/web/src/graph/{GraphCanvas.tsx (props per UI_DESIGN §4.2, subset below), cytoscape/CytoscapeCanvas.tsx, cytoscape/style.ts, geometry.ts (spatial nearest), positions.ts (sessionStorage), incremental.ts}`, `apps/web/src/features/graph/{GraphPage.tsx, FocusPicker.tsx, GraphInspector.tsx, AccessibleList.tsx, api.ts}`
- Modify: `router.tsx` (route `/w/$workspaceId/graph` with typed search `{focus?: string, depth?: 1|2}`, lazy-loaded), primary navigation ("Graph"), `EntityPage.tsx` ("Open in graph")
- Test: `apps/web/src/graph/{geometry.test.ts, positions.test.ts, incremental.test.ts}`, `apps/web/src/features/graph/GraphPage.test.tsx` (mock the canvas implementation; test adapter-level behaviour and page wiring)

**Interfaces:**
- `GraphCanvasProps` CP3 subset: `elements{nodes:{id,label,typeKey,color,isDraft}[]; edges:{id,source,target,label,symmetric}[]}`, `positions: Record<id,{x,y,pinned?}>`, `layout: {strategy: "organic"|"incremental"; runToken?: number}`, `selection: string[]`, `activeId?`, `interaction: {connect: boolean; dragPin: boolean}`, `on: {select(ids), activate(id), connectRequest(src, tgt), positionsChanged(delta), expandRequest(id), keyCommand(cmd)}`; imperative `fit(ids?)`, `center(id)`, `screenPositionOf(id)`. The adapter diffs elements and patches in place; layout runs only when `runToken` changes; `incremental` places only elements without positions near their positioned neighbours (pure function in `incremental.ts`, unit-tested: 0 px displacement of existing nodes).
- Graph page: no `focus` → FocusPicker (search entities + recent); with focus → `GET /graph/neighbourhood` depth 1; `E`/"Expand" merges depth-1 neighbourhood of the selected node (incremental placement); `F` refocuses; `0` fit; ⌥L toggles the AccessibleList (focused node → relationship labels from its point of view → neighbours; same selection model); live region announces "Demo PM, Person, 6 relationships, selected"; arrow keys move to the spatially nearest node (`geometry.ts`), `]`/`[` cycle the active node's relationships, `Enter` opens the inspector panel (summary + "Open entity page"). Drag-to-connect (editors only; `cytoscape-edgehandles`) or `C` → opens the Task 5 choice picker for the two nodes (`relationshipChoices`); on success the edge is added in place. Truncated notice "Showing 300 of N — refine filters or open the table". Positions persisted per (workspace, focus) in `sessionStorage` only; dragging pins. Node style from node type color (fallback Unit8 blue), label = display name, draft nodes dashed outline; edges with arrowheads except symmetric; theme-aware (light/dark tokens), canvas `role="application"`, `aria-roledescription="graph"`.

- [ ] **Step 1:** Use Context7 to confirm current `cytoscape`, `cytoscape-fcose` and `cytoscape-edgehandles` APIs before coding. Vitest: `geometry picks spatially nearest node per arrow direction`, `expand keeps existing positions` (incremental: existing coordinates unchanged, new nodes placed near parent, no overlaps within radius), `positions persist in session storage only` (no fetch carries positions), GraphPage: `opens focus picker without focus`, `loads neighbourhood and lists it in the accessible list`, `shows truncated notice`, `viewer has no connect affordance`, `connect request opens the choice picker and posts`.
- [ ] **Step 2:** Run → fail. **Step 3:** Implement (graph route lazy-loaded; verify bundle: graph chunk gz ≤ 200 KB, main chunk not increased by cytoscape). **Step 4:** web checks pass; report chunk sizes.
- [ ] **Step 5:** Commit `feat(web): graph canvas adapter (Cytoscape baseline) and focused graph view`.

### Task 7: End-to-end, docs, reviews

**Files:**
- Create: `apps/web/e2e/cp3.spec.ts`
- Modify: `README.md`, `docs/ROADMAP.md` (CP3 status), `docs/DATA_MODEL.md` "Issues for the lead" (Decisions 1–4 as provisional CP3 choices; exclusive-arc note moved to M1.4)

- [ ] **Step 1:** Playwright: `admin defines a relationship type; editor connects two entities from the entity page and sees it from both sides` (forward/inverse labels); `graph opens focused, expands, and the accessible list shows the relationship`; `editor connects via keyboard C in the graph` (single-pointer path); `viewer sees the graph but no connect affordance`; `foreign relationship and neighbourhood URLs are not found`.
- [ ] **Step 2:** `OCTOPUS_CI_E2E=1 ./scripts/ci.sh` → passes.
- [ ] **Step 3:** Independent octopus-security and octopus-qa reviews of the CP3 range; one fix wave with regression tests; final whole-branch review on the most capable model.
- [ ] **Step 4:** Commit `test(e2e): CP3 flows; docs: CP3 status` and fixes separately.
