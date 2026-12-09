# M1.4 Relationships & time Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish acceptance criteria S03, S07, S08, G02 and G07 on top of CP3 and M1.3. This covers five things:
- relationship type rules: context types, cardinality with scope, duplicate policy, plus the node type flags `is_context_capable` and `is_association` and the property flag `is_temporal`;
- business validity on relationships and temporal property values, "end relationship", and "as of" queries on business validity only (ADR-0003);
- the context node, relationship edit and delete (error correction), and server-side enforcement of cardinality, duplicates and self-loops;
- association node types with participant roles, the incomplete flag, derived display names and the collapsed-edge display;
- the synthetic DGE scenarios from Appendix A that use all of the above.

**Architecture:** Extend the existing `ontology` and `graph` modules. No new module, service or dependency.
- Every mutation is a typed command through `dispatch()` with a `POLICY` row. "End" is a command that sets `valid_to`, never a delete. As-of, the duplicate flag, the incomplete flag and the collapse projection are read functions, so a later AI tool can call them (ADR-0006).
- One shared rule checker (`graph/rules.py`) validates endpoints, self-loops, context, cardinality and duplicates under sorted advisory locks. Create, update, restore and association create all call it.
- Migrations 0014 (ontology rules), 0015 (validity), 0016 (context node, delete function, the unique index replaced by the rule checker) and 0017 (association participants). Applied migrations are never edited.
- The UI only renders server decisions: certainty, the "Ended" state, rule violations with `conflicting_ids`, `possible_duplicate_ids`, `missing_participants` and the collapse references.

**Tech Stack:** Unchanged: Python 3.13, FastAPI, Pydantic v2, SQLAlchemy 2 async, Alembic, PostgreSQL 17 RLS; React 19, TanStack Query/Router, zod, Vitest, Playwright, Cytoscape.js.

**Spec:**
- `docs/PRODUCT_SPEC.md`:
  - §4.2 (matrix rows "Create/edit nodes, relationships…", "Archive / end relationship", "Delete (error correction)", "Ontology / schema changes");
  - §5.1 "Association node", §5.2 rows "Node type", "Association participants", "Relationship type", "Relationship";
  - §5.4 Time; §5.5 "Choosing the right construct" and "Relationships"; §5.7 (cardinality change is a migration);
  - S03, S07, S08, G02, G07;
  - Appendix A (REPORTS_TO, LEADS, Assignment, COLLABORATES_WITH, scenario checks 1 and 2).
- `docs/DATA_MODEL.md`: §3.1 (`node_type`, `relationship_type`, `property_def.is_temporal`, `association_participant_def`), §3.2, §5.3 (relationship DDL, handler rules, association display), §5.6 (end vs delete), §6.1–§6.3, §14.
- `docs/UI_DESIGN.md`: §3b (as-of filter, association display), §3d (relationship rows, inspector actions End vs Delete), §3h (type editor flags and participant editor, relationship type editor).
- `docs/ROADMAP.md`: the M1.4 row; the M1.2 and M1.3 status lines ("carried": temporal properties, association flags, display-name rules for associations).
- ADR-0001, ADR-0002, ADR-0003, ADR-0004, ADR-0005, ADR-0006.

## Global Constraints

- **Data and access:**
  - Synthetic data only, with `@synthetic.test` users.
  - Every write goes through `dispatch()`; every read uses `workspace_session`.
  - Foreign or missing IDs (relationship, endpoint, context node, node type, participant def) return `404 not_found`, identically, for reads and commands.
- **Error types** come only from ARCHITECTURE §1a: `validation_failed`, `version_conflict`, `forbidden_action`, `not_found`, `confirmation_required`, `unauthenticated` (plus the existing `traversal_timeout`). New machine codes ride in `code`, blocking IDs in `conflicting_ids`, as `duplicate_relationship` already does. No new DB error is mapped ad hoc: deadlocks and serialization failures already answer `409 version_conflict` in `dispatch()`.
- **Audit:** `field_keys` holds keys only (`validity`, `valid_to`, `context_node_id`, `participants`, ontology field names), never dates, names or values. Multi-row commands list every affected ID in `target_ids`.
- **Roles** govern actions, never visibility. No permission, policy row, RLS policy, column, function or constraint may refer to a project (W03 scan stays green).
- **Unknown ≠ zero:** unknown validity bounds are displayed as "Unknown", never as open-ended or as a date; unknown is distinct from open-ended in storage (`*_status`) and output.
- **Time:** "as of" works on business validity only. No bitemporal query, and nothing depends on system time except the "Ended" test against the database `current_date` (decision 5).
- **Concurrency:** the existing `If-Match` rules apply to every command on an existing relationship. Graph writes keep `lock="share"`.
- **Migrations:** new tenant tables follow the 0002/0006 RLS pattern (`ENABLE` + `FORCE`, `*_app` member policies, `*_all_owner` context policy). Migrations start at 0014; 0001–0013 are not edited.
- **Dependencies:** none new; no `btree_gist` in this slice (decision 4).
- **Not weakened:** `test_app_role_cannot_delete`, `test_app_role_cannot_delete_claim_rows` and the W03 scan stay green unchanged. The two tests bound to the dropped unique index are replaced, not deleted (decision 8).

## What already exists (CP3, M1.3) — not rebuilt

- **Relationship types** (`ontology` module, migrations 0006/0007/0008): key, label, description, colour, forward/inverse labels, `is_symmetric` (forward = inverse and source = target types enforced; key and symmetry immutable by trigger), source/target type lists or "any" (`NULL`), `allow_self_loop`, `distribution_default`, archive/restore, loosening-only edits, ontology UI (`RelationshipTypeDialog`, `EndpointPicker`). S03's labels, endpoints and invalid-endpoint rejection (`endpoint_not_allowed`) are done.
- **Relationships** (`graph` module): `graph.create_relationship` (endpoint and self-loop checks, symmetric canonical order `source_id < target_id`, stored once and shown from both ends), `graph.archive_relationship`, `graph.restore_relationship`, per-pair advisory lock plus the 0007 partial unique index (one active per type and pair, `duplicate_relationship`), node archive cascade and restore by batch, `octopus_delete_node` (incident relationships deleted with the node), neighbourhood and edge-set traversal, `GET /nodes/{id}/relationships` with point-of-view labels.
- **Web:** `features/relationships` (`RelationshipsSection`, `ConnectDialog`, `relationshipChoices`), the graph page with the Cytoscape adapter, whose `CanvasNode.association` already draws a collapsed association edge with a ⬡ glyph (M1.1).
- **Missing (this plan):** context types, cardinality, duplicate policies, node type flags, `is_temporal`, validity, end, edit, relationship delete, context node, as-of, associations, association display names.

## Decisions taken in this plan (provisional; the product owner may challenge)

1. **Relationship type rules (S08 configuration).** Migration 0014 adds to `relationship_type`:
   - `context_types uuid[]` (`NULL` = context not allowed); every listed type must be active and `is_context_capable`, otherwise 422 `context_type_not_capable` at `["body","context_type_ids",i]`;
   - `max_per_source int`, `max_per_target int` (1–1000, `NULL` = unbounded), `cardinality_scope` (`global` | `per_active_period` | `per_context_node`, default `global`), `duplicate_policy` (`allow` | `flag_overlapping` | `reject_overlapping`, default `flag_overlapping`, the spec's documented default);
   - CHECKs: `per_context_node` needs `context_types` (422 `scope_requires_context`); a symmetric type takes no max (422 `cardinality_not_supported_for_symmetric`).
   - **Backfill:** existing types get `duplicate_policy='reject_overlapping'`, which is exactly the CP3 behaviour for rows that all have unknown/open validity. Nothing changes silently for existing data.
   - **Edits are loosening only (§5.7):** add context types; raise or clear a max; move scope down `global → per_active_period → per_context_node`; move policy down `reject_overlapping → flag_overlapping → allow`. Anything else is 422 `tightening_requires_migration` (deferred M1.9 migration previews).
   - **Deferred:** cardinality on symmetric types (no walkthrough needs it); "expected for target type" (M4.0 insights; it never blocks); strength scale (M1.7).
2. **Node type flags.**
   - `node_type.is_context_capable` and `node_type.is_association` (both `boolean NOT NULL DEFAULT false`), settable on create and update by admins.
   - Turning `is_context_capable` off while a relationship type lists the type gives 422 `context_type_in_use`, with `conflicting_ids` = those relationship types. Turning `is_association` off while participant defs exist gives 422 `association_has_participants` (Task 4).
   - `property_def.is_temporal` (`boolean NOT NULL DEFAULT false`) is set only on create. It is not a field of `UpdatePropertyDefIn`, so a change attempt is `extra_forbidden`. Changing it later is an M1.9 migration.
3. **Validity representation (G07).**
   - Columns per DATA_MODEL §6.1 on `relationship`: `valid_from`, `valid_from_precision`, `valid_from_status` (`known` | `unknown`, default `unknown`), `valid_to`, `valid_to_precision`, `valid_to_status` (`known` | `open` | `unknown`, default `open`), with the status CHECKs and the generated `validity daterange`. Precision is `text CHECK IN ('day','month','quarter','year')`.
   - The API shape is the M1.2 `date_range` JSON: `{"from": {"date","precision"} | {"status":"unknown"}, "to": {"date","precision"} | {"status":"open"} | {"status":"unknown"}}`. The same date rules apply (`invalid_date`: a non-day precision needs the period's first day) and the same `range_order` rule. The compiler's `_parse_date` and `_period_end` become public (`parse_date`, `period_end`) so there is one rule.
   - Storage normalises `valid_to` to the last day of its period; output converts back to the period's first day, so input and output round-trip.
   - **Default** when `validity` is omitted on create: from unknown, to open. The user asserts it holds now; the start is unknown.
4. **No GiST index.** Anchor queries use the existing `(workspace_id, source_id)` and `(workspace_id, target_id)` partial indexes; `validity &&` is evaluated on that small set. At 15k relationships per workspace this is enough. **Deferred:** `btree_gist` and the GiST `(ws, type, validity)` index (M1.12 performance pass, if measured).
5. **As of (G07).**
   - **Input:** `as_of` is one ISO day (`YYYY-MM-DD`) on `GET …/nodes/{id}/relationships`. The query keeps `lifecycle='active'` rows with `validity @> as_of`.
   - **Certainty** (`validity.as_of_certainty`):
     - `possible` when a bound is unknown;
     - `possible` when `as_of` falls inside a coarse bound's own period (for example "from March 2026" asked on 10 March);
     - otherwise `definite`.
     - Rows with unknown bounds are included and marked, never dropped (UI_DESIGN §3b).
   - `as_of` together with `include_archived=true` gives 422 `as_of_excludes_archived` at `["query","as_of"]`.
   - **"Ended"** means `valid_to_status='known' AND valid_to < current_date` (database date, UTC). Entity-page rows show an "Ended" tag. The neighbourhood and edge-set queries hide ended relationships, as UI_DESIGN §3b requires for the canvas.
   - **Deferred:**
     - as-of on the graph and on the neighbourhood, with an "include unknown-validity" toggle (M1.10 filters; the M2 `get_neighborhood` tool will reuse the same predicate);
     - period questions such as "during March" (M2 read tools call the same function with a range);
     - as-of on property values (M1.10).
6. **End, edit and delete (G02).**
   - **End.** `graph.end_relationship(relationship_id, expected_version, valid_to)` sets `valid_to` in place.
     - `valid_to` must be a dated bound. "Ended on an unknown date" is not representable, because `unknown` already means "we do not know whether or when it ends".
     - Errors: `range_order` against `valid_from` at `["body","valid_to"]`; an already-known end gives 422 `relationship_already_ended` (correct it with update); an archived relationship gives `relationship_archived`.
     - Lifecycle stays `active`, so the relationship stays visible as of past dates.
   - **Edit.** `graph.update_relationship(relationship_id, expected_version, validity?, context_node_id?)` corrects in place. Fields not sent are kept; `context_node_id: null` clears the context; `validity: null` is 422. Type and endpoints stay immutable (the 0006 trigger). Retargeting is delete plus create.
     - The edit reruns the rule checker, excluding the relationship itself.
     - **Recorded call (Task 3 review):** editing a relationship whose type is archived stays allowed (a correction makes no new instance), consistent with the M1.3 node-restore cascade; create and an individual restore still refuse an archived type.
     - A no-op writes no audit event.
   - **Delete.** `graph.delete_relationship(relationship_id, expected_version, confirm)`:
     - without `confirm: true` it gives 409 `confirmation_required`, code `preview_required`. The preview is the relationship as read at `expected_version`, so `If-Match` is the fingerprint.
     - The hard delete runs through `octopus_delete_relationship(uuid) RETURNS boolean`, a `SECURITY DEFINER` function written in the 0013 style (member plus editor/admin check, pinned `search_path`, EXECUTE for `octopus_app` only). `octopus_app` still has no DELETE grant.
     - Archived relationships can be deleted.
   - **Policies:** all three are `required_role="editor"`, `ai_exposure="confirmation"`, `lock="share"` (§4.2 "Archive / end relationship" and "Delete": AI "preview"). `graph.update_relationship` is `confirmation` too, because every field it changes overwrites an existing claim (ADR-0006: overwrites are never direct). M2 may split out a fill-only variant.
   - **Deferred:** `claim_history` snapshots and supersede for relationship edits (M1.6, G12; until then the audit event, which holds keys only, is the record); undo (M1.11); tombstones (M3.4).
7. **Context node.**
   - `relationship.context_node_id`, with a composite FK to `node` and no `ON DELETE` action.
   - Allowed only when the type has `context_types` and the context node's type is listed: otherwise 422 `context_not_allowed` at `["body","context_node_id"]`. The context node must be active (`node_archived`).
   - Archiving a context node leaves existing references; the row shows "(archived)".
   - **Deleting a node that is a context of any relationship** gives 422 `node_used_as_context` with `conflicting_ids` (at most 10). Nothing changes silently. `NodeImpact` gains `context_relationship_count`, outside the fingerprint, so the dialog can explain before the user confirms.
8. **Cardinality and duplicates (S08), one checker.**
   - **Locks.** `rules.lock_relationship_anchors` takes `pg_advisory_xact_lock(hashtextextended(key, 0))` for every key in sorted order:
     - the pair key `ws:type:low:high`;
     - `ws:type:src:<id>` when `max_per_source` is set;
     - `ws:type:tgt:<id>` when `max_per_target` is set.
   - **Conflicting set** (DATA_MODEL §6.3): same type and anchor, `lifecycle='active'`, the row itself excluded.
     - `per_active_period` adds `validity && candidate.validity`.
     - `per_context_node` adds the same context (NULL is its own bucket) and overlap.
     - Unknown bounds are infinite, so they always overlap. A rule can never be bypassed by leaving dates unknown.
     - `global` counts ended rows too: they are still `active` claims. A time-varying role should use `per_active_period`.
   - **Errors.**
     - A cardinality violation gives 422 `cardinality_violation`, with `conflicting_ids` plus the extras `scope`, `side` (`source`|`target`) and `max`.
     - A duplicate under `reject_overlapping` gives the existing 422 `duplicate_relationship` with `conflicting_ids`.
     - A duplicate is the same type, the same (canonical) endpoints, the same context and overlapping validity.
   - **Flag.** Under `flag_overlapping` the write succeeds. `RelationshipOut` and `NodeRelationshipOut` expose `possible_duplicate_ids` (at most 10), computed at read time, so the flag disappears by itself when the other row ends, moves or is deleted.
   - **Restore.** `graph.restore_relationship` and the `graph.restore_node` cascade run the same checker on each relationship they reactivate, in `id` order and after locking all keys. Any violation fails the whole command and restores nothing.
   - **The unique index goes.** Migration 0016 drops `relationship_active_unique_idx`, because S08 and Appendix A need several active same-pair rows (different periods, or different contexts such as one manager in two projects). Every write path, including future imports and Change Sets (ADR-0004), goes through these commands.
     - `test_partial_unique_index_rejects_second_active` and `test_unique_violation_maps_to_duplicate_relationship` are replaced by `test_concurrent_reject_overlapping_one_wins` and `test_concurrent_cardinality_one_wins`, which prove the lock under two connections.
     - `_write_unique` and `ACTIVE_UNIQUE_INDEX` are removed.
     - The 0016 downgrade recreates the index and fails loudly if duplicates exist.
9. **Temporal properties (carried from M1.2).**
   - Migration 0015 adds the six validity columns (no generated range) to `property_value`.
   - `CreateNode` and `UpdateNode` take `property_validity: dict[str, Validity]`, a separate map, so the shared `PropertyInput` and the zod parity fixtures do not change.
   - **Rules:**
     - a key that is not a temporal definition of the type gives 422 `not_temporal`; an unknown key gives `unknown_property`, both at `["property_validity", key]`;
     - a validity with no value being written and no active value gives `validity_without_value`;
     - on update, an omitted validity is copied from the current row; a changed validity alone supersedes the row with the same value, audited under the property key.
   - One active value per property remains: a temporal property is "the current value with its validity". `PropertyValueOut.validity` is present only for temporal definitions.
   - **Deferred:** several values over time ("keep both", M1.6 supersede and M3.2); as-of on properties (M1.10).
10. **Associations (S07).**
    - **Table.** `association_participant_def(workspace_id, id, node_type_id, role_key, label, relationship_type_id, required, display_slot, version, created_*, updated_*)`:
      - UNIQUE `(ws, node_type_id, role_key)`, `(ws, node_type_id, display_slot)` and `(ws, node_type_id, relationship_type_id)`, so a relationship type maps to exactly one role;
      - at most 20 per type; `role_key` uses the `Key` pattern.
    - **Validation:**
      - the node type must be `is_association` (422 `not_an_association`);
      - the relationship type must be active and not symmetric (`participant_type_symmetric`);
      - the relationship type's source must be "any" or include the association type (`participant_source_mismatch`).
    - Max counts come from the relationship type's `max_per_source`. Removing a participant def or changing its relationship type is deferred (M1.9).
    - **Create.** `graph.create_node` takes `participants: [{role_key, node_id}]` (at most 20, association types only, otherwise 422 `not_an_association` at `["participants"]`). In the same transaction it creates the node and one relationship per participant (association = source) through the rule checker. The audit has `target_ids` = node plus relationships and `field_keys` ⊇ `["participants"]`. Later changes use the ordinary relationship commands.
    - **Incomplete flag.** `NodeOut.missing_participants: list[str]` holds the required role keys without an *active* participant relationship (ended ones still count). It is computed at read time and never stored in `is_draft`, so it cannot go stale when a relationship is ended, deleted or archived. `NodeOut.participants` lists `{role_key, label, node, relationship_id}`.
    - **Display name (the M1.3 deferral).** `CreateNode.display_name` becomes optional for association types only (others: 422 `required` at `["display_name"]`). When omitted it is derived once as `"<slot 1 name> – <slot 2 name>"` (en dash) from the given participants; a missing slot participant gives 422 `display_name_required`. After that it is an ordinary, editable name.
      - **No laundering (§4.3):** if either slot participant is Internal Only, the association node is created `internal_only`.
      - **Deferred:** configurable display-name templates (M1.9); recomputing on participant rename and derived-name classification (M1.6).
    - **Collapsed display.** `NeighbourhoodNode.collapse = {source_id, target_id, edge_ids}` is set when an association node has exactly one active participant in each display slot (otherwise `null`, and it shows as a node).
      - The graph page collapses by default and offers a toggle labelled "Expand associations" / "Collapse associations" (`aria-pressed`).
      - **Ruling (product owner, Task 4 fix round 1):** the toggle has the fixed label "Collapse associations" with `aria-pressed` true while collapsed; it is shown only when the client would collapse something, and the focused node is never collapsed.
      - `toCanvasElements` sets `CanvasNode.association` only when both endpoints are in view, and drops the two `edge_ids`.
      - **Deferred:** the server-side projection for path queries and AI (M1.5/M2); persisting the toggle in URL state (M1.10).
    - **Policies:** `ontology.add_participant_def` and `ontology.update_participant_def` join the admin/`confirmation` ontology rows. `graph.create_node` stays `direct_eligible`; the M2 classifier must count each participant toward the bulk threshold.
11. **Relationship properties: deferred (M1.7).** No M1.4 criterion needs them. Associations carry roles with dates (the Assignment pattern). The exclusive arc on `property_value` and the compiler cache keyed by owner kind form a large slice of their own, which fits next to strength (another per-type edge attribute). The DGE `contributes_to.role` enum waits for M1.7.
12. **Also deferred:**
    - relationship record-level distribution (M1.6);
    - relationship list paging (still bounded by the 2 s timeout);
    - the `relationships:validate` dry run for picker-time hints (M1.5 drag-to-connect);
    - the "possible duplicate" and incomplete markers on lists and the canvas (M1.5/M1.10).

## Review Focus

1. **Dates left unknown to dodge a rule.** A second REPORTS_TO with unknown dates against a dated one must still be rejected; a LEADS duplicate with unknown start must still be flagged. → Task 3 `test_unknown_bounds_count_as_overlapping`.
2. **As-of on the edge of a coarse period.** "Mar 2026 → Jun 2026" asked on 31 Mar is `possible`, on 1 Apr `definite`, on 15 Jun `possible`, on 1 Jul absent; "Unknown → open" asked any day is `possible`. → Task 2 `test_as_of_precision_boundaries`.
3. **End then re-create (the person rejoins).** Under `per_active_period` a non-overlapping new period is accepted; under `global` max 1 it is rejected with the ended row in `conflicting_ids`; ending before the start is `range_order`. → Task 2 `test_end_relationship_rules`, Task 3 `test_global_scope_counts_ended_relationships`.
4. **Two editors racing on the same anchor** now that the unique index is gone. Exactly one of two concurrent creates succeeds, for cardinality and for `reject_overlapping`. → Task 3 `test_concurrent_cardinality_one_wins`, `test_concurrent_reject_overlapping_one_wins`.
5. **An association named after an Internal Only person**, and one that loses a participant. The derived name makes the node `internal_only`; deleting the assignee relationship makes `missing_participants == ["assignee"]` with no write to the node. → Task 4 `test_derived_name_inherits_internal_only`, `test_missing_participant_is_read_time`.

---

### Task 1: Ontology rules — node type flags, context types, cardinality, duplicate policy, temporal flag

**Files:**
- Create: `apps/api/migrations/versions/0014_m1_4_ontology_rules.py`
- Modify: `apps/api/octopus/modules/ontology/{schemas.py,commands.py,queries.py,models.py,api.py}`, `apps/web/src/features/ontology/{api.ts,NodeTypeDialog.tsx,PropertyDefDialog.tsx,RelationshipTypeDialog.tsx,EndpointPicker.tsx}`
- Test: `apps/api/tests/test_ontology_rules.py`, `apps/api/tests/test_migration_0014.py`, `apps/web/src/features/ontology/{NodeTypesPage.test.tsx,RelationshipTypesPage.test.tsx}`

**Interfaces:**
- Produces columns `node_type.is_association`, `node_type.is_context_capable`, `property_def.is_temporal`, and `relationship_type.{context_types uuid[], max_per_source int, max_per_target int, cardinality_scope text, duplicate_policy text}` (decision 1).
- Produces in `ontology/schemas.py`: `CardinalityScope = Literal["global","per_active_period","per_context_node"]`, `DuplicatePolicy = Literal["allow","flag_overlapping","reject_overlapping"]`, `MaxPer = Annotated[int, Field(ge=1, le=1000)]`.
- Produces `CreateNodeTypeIn`/`CreateNodeType` `is_association: bool = False`, `is_context_capable: bool = False`; `UpdateNodeTypeIn`/`UpdateNodeType` the same as `bool | None = None` (non-null when set); `NodeTypeOut.is_association: bool`, `NodeTypeOut.is_context_capable: bool`.
- Produces `AddPropertyDefIn`/`AddPropertyDef` `is_temporal: bool = False` and `PropertyDefOut.is_temporal: bool`.
- Produces `CreateRelationshipTypeIn`/`CreateRelationshipType` `context_type_ids: list[UUID] | None = None` (1–100), `max_per_source: MaxPer | None = None`, `max_per_target: MaxPer | None = None`, `cardinality_scope: CardinalityScope = "global"`, `duplicate_policy: DuplicatePolicy = "flag_overlapping"`.
- Produces `UpdateRelationshipTypeIn`/`UpdateRelationshipType` `add_context_type_ids: list[UUID] = []`, `max_per_source: MaxPer | None`, `max_per_target: MaxPer | None` (`null` = unbounded; changed only when in `model_fields_set`), `cardinality_scope: CardinalityScope | None`, `duplicate_policy: DuplicatePolicy | None`.
- Produces `RelationshipTypeOut.context_types: list[EndpointTypeOut] | None`, `.max_per_source: int | None`, `.max_per_target: int | None`, `.cardinality_scope: CardinalityScope`, `.duplicate_policy: DuplicatePolicy`.
- Produces the TS types through `gen:api`; `RelationshipTypeDialog` uses `EndpointPicker` with a new prop `filter?: (t: NodeType) => boolean` for context types.

- [x] **Step 1: Write the failing API tests** in `test_ontology_rules.py`:
  - `test_node_type_flags_round_trip`: create with `is_context_capable: true`, and GET returns both flags; PATCH `is_association: true` gives 200 with the audit `field_keys == ["is_association"]`.
  - `test_context_types_must_be_context_capable`: `context_type_ids=[person]` (not capable) gives 422 `context_type_not_capable` at `["body","context_type_ids",0]`; `[project]` after flagging project gives 201 with `context_types[0].key == "project"`.
  - `test_cannot_unflag_context_type_in_use`: PATCH project `is_context_capable: false` gives 422 `context_type_in_use` with `conflicting_ids == [<reports_to id>]`; the flag stays true.
  - `test_cardinality_and_scope_validation`:
    - `cardinality_scope="per_context_node"` without context types gives 422 `scope_requires_context`;
    - a symmetric type with `max_per_source=1` gives 422 `cardinality_not_supported_for_symmetric`;
    - `max_per_source=0` and `1001` give 422.
  - `test_rule_edits_loosen_only`. Start from max 1, `global`, `reject_overlapping`. Each of these gives 200 and its field key:
    - max 1 → 2 → `null`;
    - scope `global → per_active_period`;
    - policy `reject_overlapping → flag_overlapping → allow`;
    - adding a context type.

    Each of these gives 422 `tightening_requires_migration` and the row is unchanged:
    - max `null → 3`;
    - scope `per_active_period → global`;
    - policy `allow → reject_overlapping`.
  - `test_is_temporal_set_on_create_only`: add with `is_temporal: true` gives `is_temporal == true`; PATCH with `is_temporal` gives 422 `extra_forbidden`.
  - `test_defaults_for_new_relationship_types`: `duplicate_policy == "flag_overlapping"`, `cardinality_scope == "global"`, both max `null`, `context_types` `null`.
  - `test_rule_fields_audit_keys_only`: the audit rows carry the field keys and no labels or numbers.
  - In `test_migration_0014.py`: seed a 0013-era relationship type, upgrade, and it has `duplicate_policy == 'reject_overlapping'`; downgrade, then upgrade again.
- [x] **Step 2: Run them.** Run `uv --directory apps/api run pytest tests/test_ontology_rules.py tests/test_migration_0014.py -q`. Expected: FAIL.
- [x] **Step 3: Implement.**
  - Migration 0014 in the 0008 style: columns, CHECKs (decision 1), backfill.
  - Validate context types in `_check_endpoint_types`'s style, plus the `is_context_capable` check.
  - Loosening comparisons use the fixed orders in decision 1 (a module-level tuple per order).
  - `_fetch_relationship_types` resolves `context_types` like endpoints.
- [x] **Step 4: Write the failing vitest cases:**
  - `NodeTypesPage.test.tsx`:
    - `type editor shows context-capable and association flags`: checkboxes "Context-capable" (hint "Relationships can name this as their context, for example a project") and "Association"; the PATCH body carries the flag;
    - `add property offers validity dates only on create`: the checkbox "Values have validity dates" appears in the add dialog, not in the edit dialog.
  - `RelationshipTypesPage.test.tsx`:
    - `relationship type editor sets context types, cardinality and duplicate policy`: the context picker lists only context-capable types; the inputs "At most per source" and "At most per target" (empty = no limit) and the selects "Scope" and "Duplicates" ("Allow", "Flag overlapping (default)", "Reject overlapping"); the POST body matches.
    - `tightening_requires_migration maps to the field`: the copy "Narrowing this rule needs a migration (not available yet)."
- [x] **Step 5: Implement the dialogs** with the existing shadcn components and `ontologyFieldErrors`. Viewers and editors see them read-only, as today.
- [x] **Step 6: Run** the full API suite, `make lint typecheck`, `make openapi && pnpm --dir apps/web gen:api`, and `pnpm --dir apps/web test src/features/ontology && pnpm --dir apps/web lint && pnpm --dir apps/web typecheck`. Expected: all pass.
- [x] **Step 7: Commit** `feat(ontology): context types, cardinality, duplicate policy, type flags, temporal flag`.

### Task 2: Business validity, end relationship and as-of (G07, G02 "end"), temporal property values

**Files:**
- Create: `apps/api/migrations/versions/0015_m1_4_validity.py`, `apps/api/octopus/modules/graph/validity.py`, `apps/web/src/features/relationships/{ValidityText.tsx,ValidityField.tsx,EndRelationshipDialog.tsx}`, `apps/web/src/features/entities/DateRangeRows.tsx`
- Modify: `apps/api/octopus/modules/ontology/compiler.py` (make `parse_date`, `period_end` public), `apps/api/octopus/modules/graph/{commands.py,queries.py,schemas.py,api.py,models.py}`, `apps/api/octopus/modules/commands/policy.py`, `apps/api/tests/fixtures/role_matrix.yaml`, `apps/api/tests/test_role_matrix.py`, `apps/web/src/features/relationships/{api.ts,RelationshipsSection.tsx,ConnectDialog.tsx}`, `apps/web/src/features/entities/{PropertyField.tsx,PropertyValueView.tsx,CreateEntityDialog.tsx,EntityPage.tsx,api.ts}`
- Test: `apps/api/tests/test_validity.py` (unit), `apps/api/tests/test_relationship_time.py`, `apps/api/tests/test_temporal_properties.py`, `apps/api/tests/test_migration_0015.py`, `apps/web/src/features/relationships/{RelationshipsSection.test.tsx,ValidityText.test.tsx}`, `apps/web/src/features/entities/EntityPage.test.tsx`

**Interfaces:**
- Consumes `PropertyDefOut.is_temporal` (Task 1).
- Produces columns per decision 3 on `relationship` (with generated `validity`) and the six columns without the range on `property_value`.
- Produces in `graph/validity.py`:
  - `Precision = Literal["day","month","quarter","year"]`;
  - `DateBound{date: date, precision: Precision}`, `UnknownBound{status: Literal["unknown"]}`, `OpenBound{status: Literal["open"]}`;
  - `Validity{from_: DateBound | UnknownBound (alias "from"), to: DateBound | OpenBound | UnknownBound}` (`extra="forbid"`, `populate_by_name`, `serialize_by_alias`). Its validators raise `invalid_date` and `range_order` with locs under the field;
  - `ValidityCols` (frozen dataclass of the six columns);
  - `to_columns(v: Validity | None) -> ValidityCols` (`None` → unknown/open) and `from_columns(row: Mapping[str, Any]) -> Validity`;
  - `as_of_certainty(cols: ValidityCols, day: date) -> Literal["definite","possible"] | None` (`None` = not valid on that day);
  - `VALIDITY_COLUMNS_SQL: Final[str]` (the select list, reused by queries).
- Produces `CreateRelationshipIn`/`CreateRelationship` `validity: Validity | None = None`.
- Produces `EndRelationshipIn{valid_to: DateBound}` and `commands.EndRelationship(relationship_id: UUID, expected_version: int, valid_to: DateBound)`, `name="graph.end_relationship"`, with `handle_end_relationship`. Policy `("editor","confirmation","share")`.
- Produces `RelationshipOut.validity: Validity`, `RelationshipOut.ended: bool`; `NodeRelationshipOut.validity: Validity`, `.ended: bool`, `.as_of_certainty: Literal["definite","possible"] | None = None` (excluded when `None`).
- Produces `queries.incident_relationships(s, ws, node_id, *, include_archived: bool, as_of: date | None = None) -> list[NodeRelationshipOut]` (the renamed `_incident_relationships`; `node_impact` keeps calling it) and `queries.list_node_relationships(ctx, node_id, *, include_archived: bool, as_of: date | None = None)`.
- Produces routes `POST …/relationships/{id}/end` (`If-Match`, CSRF) and `GET …/nodes/{id}/relationships?as_of=`.
- Produces `CreateNodeIn`/`CreateNode` and `UpdateNodeIn`/`UpdateNode` `property_validity: dict[str, Validity] = {}` (at most `MAX_PROPERTIES` keys), and `PropertyValueOut.validity: Validity | None` (excluded when `None`).
- Produces in web:
  - `ValidityText({validity, ended})`. It renders "Mar 2026 → open", "Unknown → open", "1 Mar 2026 → 30 Jun 2026", plus an "Ended" tag. Unknown is always the word "Unknown".
  - `ValidityField({value, onChange, error, label})`, built on `DateRangeRows`, which is extracted unchanged from `PropertyField`'s `date_range` case.
  - `EndRelationshipDialog({workspaceId, relationship, onClose})`.
  - `useEndRelationship(workspaceId)`, and `useNodeRelationships(workspaceId, nodeId, includeArchived?, asOf?: string)`.

- [x] **Step 1: Write the failing unit tests** in `test_validity.py`:
  - `test_to_columns_normalises_periods`: month "2026-06-01" in `to` stores `2026-06-30`; `from_columns` returns `{"date":"2026-06-01","precision":"month"}`.
  - `test_validity_rejects_bad_input`: `Validity.model_validate` raises for `from {"status":"open"}` (the error loc starts with `"from"`); `"2026-03-15"` with month precision raises error type `invalid_date`; `from` May and `to` April (same year) raise `range_order`.
  - `test_as_of_precision_boundaries`. For "Mar 2026 → Jun 2026" (months):
    - 2026-02-28 → `None`;
    - 2026-03-31 → `possible`;
    - 2026-04-01 → `definite`;
    - 2026-06-15 → `possible`;
    - 2026-07-01 → `None`.

    "Unknown → open" on 2020-01-01 is `possible`. "1 Mar 2026 (day) → open" on 2026-03-01 is `definite`.
- [x] **Step 2: Write the failing API tests** in `test_relationship_time.py`:
  - `test_create_with_validity_round_trips`: POST with month bounds gives 201 and echoes `validity`, and the audit `field_keys` contain `"validity"`; omitted validity gives `{"from":{"status":"unknown"},"to":{"status":"open"}}`.
  - `test_end_relationship_rules` (the person rejoins; see Review Focus 3):
    - end with `valid_to` day 2026-06-30 gives 200, lifecycle still `active`, `ended == true`, audit `field_keys == ["valid_to"]`;
    - ending again gives 422 `relationship_already_ended`;
    - on a fresh relationship with `from` 2026-05, `valid_to` 2026-04 gives 422 `range_order` at `["body","valid_to"]`;
    - on an archived one, `relationship_archived`;
    - a stale `If-Match` gives 409 `version_conflict`.
  - `test_as_of_filters_and_marks_certainty`: Demo PM LEADS Education AI Use Case Mar–Jun 2026, and Demo FDE A LEADS it from 2026-07 (day) to open. Then:
    - `as_of=2026-04-15` lists only Demo PM (`definite`);
    - `as_of=2026-08-01` lists only Demo FDE A;
    - a third relationship with unknown dates appears on both dates as `possible`.
  - `test_ended_relationship_visible_as_of_past_but_hidden_in_graph`: an ended relationship is listed with `as_of` inside its period, and it is absent from `GET /graph/neighbourhood` and `/graph/edges`.
  - `test_as_of_with_include_archived_rejected`: 422 `as_of_excludes_archived`.
  - `test_end_foreign_relationship_404` and `test_viewer_cannot_end` (403).
  - Add the `graph.end_relationship` row to `role_matrix.yaml` (viewer deny, editor allow, admin allow, ai confirmation; the header comment notes "transcribed from §4.2 'Archive / end relationship' in M1.4; PO must review"), and an end branch to `test_graph_role_matrix_api_cells`.
- [x] **Step 3: Write the failing API tests** in `test_temporal_properties.py`:
  - `test_temporal_value_carries_validity`: on a temporal `title` property, create with `property_validity.title` gives the value's `validity`; a non-temporal key gives 422 `not_temporal` at `["property_validity","budget"]`; an absent key in `properties` gives `validity_without_value`.
  - `test_update_validity_alone_supersedes_value`: PATCH only `property_validity.title` gives a new value `id`, the same `value`, the new validity, and the audit `field_keys` contain `"title"`; PATCH `properties.title` alone keeps the validity.
  - `test_non_temporal_values_have_no_validity_key`: GET node, and the non-temporal `budget` value JSON has no `validity` key; the temporal `title` value has one.
  - In `test_migration_0015.py`: upgrade on seeded relationships and values, which all read as unknown/open; downgrade, then upgrade again.
- [x] **Step 4: Run them.** Run `uv --directory apps/api run pytest tests/test_validity.py tests/test_relationship_time.py tests/test_temporal_properties.py tests/test_migration_0015.py tests/test_role_matrix.py -q`. Expected: FAIL.
- [x] **Step 5: Implement.**
  - Migration 0015 in the 0008 style.
  - `validity.py` per Interfaces.
  - Create writes `to_columns(cmd.validity)`.
  - `handle_end_relationship` locks the row `FOR UPDATE`, checks the version, the state and the order, and updates `valid_to*` plus `version`.
  - `incident_relationships` adds `AND r.lifecycle='active' AND r.validity @> CAST(:d AS date)` when `as_of` is set, and computes certainty in Python.
  - The neighbourhood and edge queries add the "not ended" predicate (decision 5).
  - `_apply` in node commands compares validity for temporal definitions and copies it when it is omitted.
- [x] **Step 6: Write the failing vitest cases:**
  - `ValidityText.test.tsx`: `distinguishes unknown from open-ended` (the four renderings in Interfaces).
  - `RelationshipsSection.test.tsx`:
    - `rows show validity and an Ended tag`;
    - `connect form sends validity` (Start: Unknown/Date; End: Open-ended/Unknown/Date);
    - `end relationship sends valid_to with If-Match and is separate from delete`: the dialog title is "End relationship", the copy is "It stopped being true. It stays in history and in as-of views.", and the date defaults to today with day precision;
    - `as-of shows a banner and marks unknown dates`: the date input "As of" refetches with `as_of`, the banner reads "Viewing as of 15 Mar 2026" with "Clear", and possible rows carry "Unknown dates";
    - `viewer sees no End action`.
  - `EntityPage.test.tsx`: `temporal property shows and edits its validity`.
- [x] **Step 7: Implement** `DateRangeRows` (a pure extraction; the existing `PropertyField` tests stay green unchanged), `ValidityField`, `ValidityText`, `EndRelationshipDialog`, the as-of control in `RelationshipsSection`, and validity rows under temporal properties in the create dialog and on the entity page. Keep the loading, empty, error and permission-denied states.
- [x] **Step 8: Run** the full API suite, `make lint typecheck`, `make openapi && pnpm --dir apps/web gen:api`, and `pnpm --dir apps/web test src/features/relationships src/features/entities && pnpm --dir apps/web lint && pnpm --dir apps/web typecheck`. Expected: all pass.
- [x] **Step 9: Commit** `feat(graph): business validity, end relationship, as-of and temporal properties (G07)`.

### Task 3: Context node, edit, delete, and cardinality/duplicate enforcement (G02, S08)

**Files:**
- Create: `apps/api/migrations/versions/0016_m1_4_context_delete_rules.py`, `apps/api/octopus/modules/graph/rules.py`, `apps/web/src/features/relationships/{EditRelationshipDialog.tsx,DeleteRelationshipDialog.tsx,ContextNodePicker.tsx}`
- Modify: `apps/api/octopus/modules/graph/{commands.py,queries.py,schemas.py,api.py,models.py}`, `apps/api/octopus/modules/commands/policy.py`, `apps/api/tests/fixtures/role_matrix.yaml`, `apps/api/tests/test_role_matrix.py`, `apps/api/tests/test_relationships.py` (duplicate tests use a `reject_overlapping` type), `apps/api/tests/test_cp3_hardening.py` (replace the two index tests, decision 8), `apps/web/src/features/relationships/{api.ts,RelationshipsSection.tsx,ConnectDialog.tsx}`, `apps/web/src/features/entities/DeleteEntityDialog.tsx`
- Test: `apps/api/tests/test_relationship_rules.py`, `apps/api/tests/test_relationship_edit_delete.py`, `apps/api/tests/test_migration_0016.py`, `apps/api/tests/test_rls_cp3.py` (delete-function and context-FK cases), `apps/web/src/features/relationships/RelationshipsSection.test.tsx`, `apps/web/src/features/entities/EntityPage.test.tsx`

**Interfaces:**
- Consumes `ValidityCols`, `to_columns` and `Validity` (Task 2), and the Task 1 rule columns.
- Produces the column `relationship.context_node_id uuid` (composite FK to `node`, no action), the index `relationship_context_idx (workspace_id, context_node_id) WHERE context_node_id IS NOT NULL`, the dropped `relationship_active_unique_idx`, and the function `octopus_delete_relationship(p_rel uuid) RETURNS boolean` (decision 6).
- Produces in `graph/rules.py`:
  - `RelTypeRules` (frozen dataclass): `id, key, forward_label, is_symmetric, source_types, target_types, context_types, allow_self_loop, max_per_source, max_per_target, cardinality_scope, duplicate_policy, archived: bool`;
  - `Candidate` (frozen dataclass): `source_id, target_id, context_node_id: UUID | None, validity: ValidityCols`;
  - `async load_rules(session, ws, *, key: str | None = None, type_id: UUID | None = None) -> RelTypeRules` (`FOR SHARE`; `NotFound` when absent);
  - `canonical(rt: RelTypeRules, source: UUID, target: UUID) -> tuple[UUID, UUID]`;
  - `async lock_relationship_anchors(session, ws, items: Sequence[tuple[RelTypeRules, Candidate]]) -> None` (sorted keys, decision 8);
  - `async check_relationship_rules(session, ws, rt: RelTypeRules, c: Candidate, *, exclude: UUID | None = None) -> None`. It checks endpoints, self-loop, context, cardinality and duplicates; the endpoint and self-loop code moves here from `handle_create_relationship`.
- Produces `CreateRelationshipIn`/`CreateRelationship` `context_node_id: UUID | None = None`.
- Produces `UpdateRelationshipIn{validity: Validity | None, context_node_id: UUID | None}` (at least one field set) and `commands.UpdateRelationship(relationship_id, expected_version, validity, context_node_id)`, `name="graph.update_relationship"`.
- Produces `DeleteRelationshipIn{confirm: bool = False}` and `commands.DeleteRelationship(relationship_id, expected_version, confirm)`, `name="graph.delete_relationship"`; it returns `DeletedRelationshipOut{id: UUID}`.
- Policies `graph.update_relationship`, `graph.delete_relationship`: `("editor","confirmation","share")`.
- Produces `RelationshipOut.context: OtherNodeRef | None` and `.possible_duplicate_ids: list[UUID]`; `NodeRelationshipOut.context: OtherNodeRef | None` and `.possible_duplicate_ids: list[UUID]`; `NodeImpact.context_relationship_count: int`.
- Produces routes `PATCH …/relationships/{id}` and `POST …/relationships/{id}/delete` (both `If-Match`, CSRF).
- Produces in web: `useUpdateRelationship(workspaceId)`, `useDeleteRelationship(workspaceId)`, `ContextNodePicker({workspaceId, contextTypeIds, value, onChange})`, `EditRelationshipDialog`, `DeleteRelationshipDialog`.

- [x] **Step 1: Write the failing API tests** in `test_relationship_rules.py`:
  - `test_reports_to_per_context_node` (the DATA_MODEL §6.3 example): REPORTS_TO with max 1 per source, `per_context_node`, context types [project].
    - Demo FDE A → Demo PM in Education Ontology gives 201.
    - A second one to Demo Director in Education Ontology with overlapping validity gives 422 `cardinality_violation`, `conflicting_ids == [first]`, `scope == "per_context_node"`, `side == "source"`, `max == 1`.
    - The same in "Other Project" gives 201.
    - Without context gives 201 (its own bucket).
  - `test_per_active_period_allows_disjoint_periods`: max 1 per source, `per_active_period`. Jan–Mar 2026 then Apr–Jun 2026 both give 201; Mar–May 2026 gives 422 `cardinality_violation` with `scope == "per_active_period"`.
  - `test_global_scope_counts_ended_relationships`: max 1 per source, `global`. End the first relationship (2026-03-31), then create a second one from 2026-04-01. Expect 422 `cardinality_violation` with `conflicting_ids == [first]`.
  - `test_unknown_bounds_count_as_overlapping` (Review Focus 1):
    - REPORTS_TO in Education Ontology, Mar–Jun 2026, then a second one with unknown/open validity: 422 `cardinality_violation`;
    - under `flag_overlapping`, a duplicate with an unknown start next to a Mar–Jun row gets `possible_duplicate_ids == [<dated row>]`.
  - `test_duplicate_policies`, for the same type, endpoints and context with overlapping validity:
    - `reject_overlapping` gives 422 `duplicate_relationship` with `conflicting_ids`;
    - `flag_overlapping` gives 201, and both rows' `possible_duplicate_ids` name each other in GET and in the node list;
    - after ending one so that the periods are disjoint, the flags are empty;
    - `allow` gives 201 and no flags.
  - `test_symmetric_duplicate_either_direction` (COLLABORATES_WITH B→A after A→B under `reject_overlapping`).
  - `test_context_rules`:
    - context on a type without `context_types` gives 422 `context_not_allowed` at `["body","context_node_id"]`;
    - a context node of a non-listed type gives the same;
    - an archived context node gives `node_archived`;
    - a foreign context ID gives 404.
  - `test_restore_rechecks_rules`: archive a REPORTS_TO, create a conflicting one, then restore the first gives 422 `cardinality_violation`. The same through `graph.restore_node` restores nothing (node still archived, every relationship unchanged).
  - `test_concurrent_cardinality_one_wins` and `test_concurrent_reject_overlapping_one_wins`: two connections create concurrently; exactly one gets 201 and the other gets 422 or 409.
  - In `test_cp3_hardening.py`: remove `test_partial_unique_index_rejects_second_active` and `test_unique_violation_maps_to_duplicate_relationship`; the two concurrent tests above replace them (decision 8).
  - In `test_relationships.py`: the existing duplicate tests create their type with `duplicate_policy: "reject_overlapping"`, and keep their 422 assertions.
- [x] **Step 2: Write the failing API tests** in `test_relationship_edit_delete.py`:
  - `test_update_validity_and_context`:
    - PATCH `validity` gives 200, `version + 1`, audit `field_keys == ["validity"]`;
    - PATCH `context_node_id: null` clears it (`["context_node_id"]`);
    - a no-op PATCH writes no audit row;
    - `validity: null` gives 422;
    - PATCH on an archived relationship gives `relationship_archived`.
  - `test_update_reruns_rules`: moving a REPORTS_TO into an overlapping period of another gives 422 `cardinality_violation`, and the row is unchanged.
  - `test_delete_requires_confirmation`: without `confirm` gives 409 `confirmation_required`, code `preview_required`, and the row still exists.
  - `test_delete_removes_relationship`: 200, then GET gives 404; the audit has `target_ids == [id]`, `field_keys == []`; an archived relationship can be deleted; a stale `If-Match` gives 409.
  - `test_delete_node_used_as_context_blocked`: `node_impact.context_relationship_count == 1`; `graph.delete_node` with a fresh fingerprint gives 422 `node_used_as_context` with `conflicting_ids`; nothing is deleted.
  - `test_viewer_cannot_update_or_delete` and `test_foreign_relationship_404_on_patch_and_delete`.
  - In `test_rls_cp3.py`:
    - `test_delete_relationship_function_rejects_viewer_and_non_member` (`insufficient_privilege`, row count unchanged);
    - `test_delete_relationship_function_ignores_foreign_id` (returns false);
    - `test_context_fk_rejects_cross_workspace_node`.
  - In `test_migration_0016.py`: upgrade, downgrade and upgrade on seeded relationships; the downgrade with two active same-pair rows raises.
  - `role_matrix.yaml`: add the rows `graph.update_relationship` and `graph.delete_relationship` (viewer deny, editor allow, admin allow, ai confirmation; PO review noted) and their branches in `test_graph_role_matrix_api_cells`.
- [x] **Step 3: Run them.** Run `uv --directory apps/api run pytest tests/test_relationship_rules.py tests/test_relationship_edit_delete.py tests/test_relationships.py tests/test_cp3_hardening.py tests/test_rls_cp3.py tests/test_migration_0016.py tests/test_role_matrix.py -q`. Expected: FAIL.
- [x] **Step 4: Implement.**
  - Migration 0016: the column, the FK, the index, the function in the 0013 `_function`/`_apply` style, and `DROP INDEX relationship_active_unique_idx`.
  - `rules.py` per Interfaces.
  - Create, update, `restore_relationship` and the `restore_node` cascade call `lock_relationship_anchors` once with every item, then `check_relationship_rules` per item in `id` order.
  - `possible_duplicate_ids` is a correlated `ARRAY(… LIMIT 10)` on active rows whose type policy is not `allow`, in `fetch_relationship` and `incident_relationships`.
  - `handle_delete_node` checks context use under the node's `FOR UPDATE` lock, before calling `octopus_delete_node`.
- [x] **Step 5: Write the failing vitest cases** in `RelationshipsSection.test.tsx`:
  - `connect form offers a context node only for types with context types`: the picker searches the listed types only, and its label reads "Context (optional)";
  - `row shows "in <context>"`;
  - `cardinality_violation shows the server message and links the conflicting relationship`;
  - `possible duplicate tag links the other relationship`;
  - `edit dialog sends only changed fields with If-Match`;
  - `delete is visually separate from end and needs confirmation`: the title is "Delete relationship (entered in error)", the copy is "Use this only if it was never true. It is removed permanently.", default focus is on Cancel, and the body is `{confirm: true}`;
  - `viewer sees no Edit or Delete`.

  In `EntityPage.test.tsx`: `delete entity explains context use`, where the impact has `context_relationship_count: 2` and the dialog says "This entity is the context of 2 relationships. Change or delete them first." with the delete button disabled.
- [x] **Step 6: Implement** `ContextNodePicker` (reusing `useNodes` with a type filter), `EditRelationshipDialog`, `DeleteRelationshipDialog` and the row actions. Map `cardinality_violation` and `duplicate_relationship` in `relationshipErrorCopy`. All of it keyboard operable.
- [x] **Step 7: Run** the full API suite, `make lint typecheck`, `make openapi && pnpm --dir apps/web gen:api`, and `pnpm --dir apps/web test src/features/relationships src/features/entities && pnpm --dir apps/web lint && pnpm --dir apps/web typecheck`. Expected: all pass.
- [x] **Step 8: Commit** `feat(graph): context node, relationship edit and delete, cardinality and duplicate policies (G02, S08)`.

### Task 4: Association node types and participants (S07)

**Files:**
- Create: `apps/api/migrations/versions/0017_m1_4_association_participants.py`, `apps/web/src/features/ontology/ParticipantsEditor.tsx`, `apps/web/src/features/entities/ParticipantsField.tsx`
- Modify: `apps/api/octopus/modules/ontology/{schemas.py,commands.py,queries.py,models.py,api.py}`, `apps/api/octopus/modules/graph/{commands.py,queries.py,schemas.py}`, `apps/api/octopus/modules/commands/policy.py`, `apps/api/tests/fixtures/role_matrix.yaml`, `apps/api/tests/test_role_matrix.py`, `apps/api/tests/test_rls.py` (`TENANT_TABLES`), `apps/api/tests/test_rls_cp3.py` (`TABLES`), `apps/web/src/features/ontology/{api.ts,NodeTypeDialog.tsx}`, `apps/web/src/features/entities/{CreateEntityDialog.tsx,EntityPage.tsx,api.ts}`, `apps/web/src/features/graph/{view.ts,GraphPage.tsx}`
- Test: `apps/api/tests/test_associations.py`, `apps/api/tests/test_migration_0017.py`, `apps/web/src/features/ontology/NodeTypesPage.test.tsx`, `apps/web/src/features/entities/{EntitiesPage.test.tsx,EntityPage.test.tsx}`, `apps/web/src/features/graph/{view.test.ts,GraphPage.test.tsx}`

**Interfaces:**
- Consumes `node_type.is_association` (Task 1), `rules.load_rules`, `lock_relationship_anchors` and `check_relationship_rules` (Task 3).
- Produces the table `association_participant_def` (decision 10), with RLS per the 0006 pattern and `GRANT SELECT, INSERT, UPDATE` to `octopus_app`.
- Produces `AddParticipantDefIn{role_key: Key, label: Label, relationship_type_id: UUID, required: bool = True, display_slot: Literal[1, 2] | None = None}` and `UpdateParticipantDefIn{label?, required?, display_slot?}` (`display_slot: null` clears it). The commands `ontology.add_participant_def(node_type_id, ...)` and `ontology.update_participant_def(node_type_id, participant_id, expected_version, ...)`.
- Produces `ParticipantDefOut{id, role_key, label, relationship_type: EndpointTypeOut, required: bool, display_slot: int | None, version: int}` and `NodeTypeOut.participants: list[ParticipantDefOut]`.
- Produces routes `POST …/node-types/{id}/participants` (201) and `PATCH …/node-types/{id}/participants/{participant_id}` (`If-Match`).
- Produces `ParticipantIn{role_key: Key, node_id: UUID}`; `CreateNodeIn`/`CreateNode` `participants: list[ParticipantIn] = []` (at most 20) and `display_name: DisplayName | None`.
- Produces `ParticipantOut{role_key: str, label: str, node: OtherNodeRef, relationship_id: UUID}`, `NodeOut.participants: list[ParticipantOut]`, `NodeOut.missing_participants: list[str]`.
- Produces `CollapseRef{source_id: UUID, target_id: UUID, edge_ids: list[UUID]}` and `NeighbourhoodNode.collapse: CollapseRef | None`.
- Produces `queries.association_collapse(s, ws, node_ids: list[UUID]) -> dict[UUID, CollapseRef]`.
- Produces in web: `toCanvasElements(view, iconByTypeId, options?: {collapseAssociations?: boolean})`; `ParticipantsEditor({workspaceId, nodeType})`; `ParticipantsField({workspaceId, nodeType, value, onChange, errors})`.

- [x] **Step 1: Write the failing API tests** in `test_associations.py`:
  - `test_participant_defs_validation`:
    - on a non-association type, 422 `not_an_association`;
    - a symmetric relationship type gives `participant_type_symmetric`;
    - a relationship type whose source excludes the type gives `participant_source_mismatch`;
    - a second def with the same `display_slot` or the same relationship type gives 422;
    - a 21st def gives 422.
  - `test_unflag_association_with_participants_rejected`: 422 `association_has_participants`.
  - `test_create_assignment_with_participants` (Appendix A scenario 1):
    - Assignment with `assignee=Demo FDE A`, `project=Education Ontology`, properties role `fde`, allocation `50`, period Mar–Jun 2026, and no display name;
    - 201 with `display_name == "Demo FDE A – Education Ontology"`, two participant relationships, `missing_participants == []`;
    - the audit `target_ids` = node plus both relationships; `field_keys` ⊇ `["participants"]`; no name in the audit rows.
  - `test_participant_rules_apply`: a participant whose node type is not an allowed target gives 422 `endpoint_not_allowed`, and nothing is created (no node, no relationship).
  - `test_display_name_rules`: a non-association without a name gives 422 `required` at `["display_name"]`; an association missing slot 2 and no name gives `display_name_required`; an explicit name is kept.
  - `test_derived_name_inherits_internal_only`:
    - assignee marked `internal_only`, no display name: the Assignment's `distribution == "internal_only"`;
    - both participants `standard`: `standard`.
  - `test_missing_participant_is_read_time`: delete the assignee relationship, then GET gives `missing_participants == ["assignee"]` and the node `version` is unchanged; ending it instead leaves `[]`.
  - `test_neighbourhood_collapse_refs`: the association node has `collapse.source_id == <person>`, `collapse.target_id == <project>` and both `edge_ids`; with two assignees it has `collapse == null`.
  - `test_participant_routes_admin_only_and_isolated`: editor 403; a foreign node type gives 404.
  - Add `association_participant_def` to `TENANT_TABLES` and to `test_rls_cp3.TABLES`. Add the rows `ontology.add_participant_def` and `ontology.update_participant_def` to `role_matrix.yaml` (admin only, ai confirmation) and their branches in `test_ontology_role_matrix_api_cells`.
  - In `test_migration_0017.py`: upgrade, downgrade, upgrade.
- [x] **Step 2: Run** `uv --directory apps/api run pytest tests/test_associations.py tests/test_migration_0017.py tests/test_rls.py tests/test_rls_cp3.py tests/test_role_matrix.py -q`. Expected: FAIL.
- [x] **Step 3: Implement.**
  - Migration 0017.
  - The participant commands bump `ontology_revision` like the other ontology commands.
  - `handle_create_node` resolves participants against the type's defs (an unknown role gives 422 `unknown_participant_role` at `["participants",i,"role_key"]`), derives the name and the distribution, inserts the node, then the relationships through the rule checker.
  - `fetch_node` adds participants and `missing_participants` in one query.
  - `get_neighbourhood` calls `association_collapse` for the association nodes it returns.
- [x] **Step 4: Write the failing vitest cases:**
  - `NodeTypesPage.test.tsx`: `association type edits participant roles`. Role, label, relationship type (only non-symmetric types whose source allows this type), Required, and "Display as edge: end 1 / end 2"; the POST body matches.
  - `EntitiesPage.test.tsx`: `creating an association picks participants and may leave the name blank`. The name hint is "Leave blank to name it after its participants", and one picker per role searches the role's allowed target types.
  - `EntityPage.test.tsx`: `association shows participants and an Incomplete banner`, with the copy "Incomplete — missing: Assignee".
  - `view.test.ts`:
    - `collapses an association only when both endpoints are in view`: `CanvasNode.association` is set and the two edges are dropped; with one endpoint missing, it is unchanged;
    - `does not collapse when collapseAssociations is false`.
  - `GraphPage.test.tsx`: `toggle expands and collapses associations`, a button with `aria-pressed`.
- [x] **Step 5: Implement** `ParticipantsEditor`, `ParticipantsField`, the entity page participants block and banner, `toCanvasElements` collapse and the graph toggle.
- [x] **Step 6: Run** the full API suite, `make lint typecheck`, `make openapi && pnpm --dir apps/web gen:api`, and `pnpm --dir apps/web test src/features/ontology src/features/entities src/features/graph && pnpm --dir apps/web lint && pnpm --dir apps/web typecheck`. Expected: all pass.
- [x] **Step 7: Commit** `feat: association node types, participants, derived names and collapsed display (S07)`.

### Task 5: DGE time scenarios, the M1.4 e2e and docs

**Files:**
- Create: `apps/api/tests/test_dge_relationships_time.py`, `apps/web/e2e/m1-4.spec.ts`
- Modify: `fixtures/synthetic/dge/ontology.json`, `apps/api/tests/dge.py`, `docs/DATA_MODEL.md`, `docs/UI_DESIGN.md`, `docs/ROADMAP.md`, `README.md`, this plan (tick the checkboxes)

**Interfaces:**
- Consumes all routes from Tasks 1–4.
- Produces `tests/dge.py` `load_dge_ontology(client, ws, admin) -> dict[str, str]`, with the same signature. It now also sends the node type flags, `is_temporal`, `context_types` (keys resolved to IDs), the cardinality fields and the duplicate policy, and posts participant defs after the relationship types. Participant IDs map as `<type_key>.participants.<role_key>`.

- [x] **Step 1: Extend the fixture and write the failing tests.**
  - `ontology.json` (synthetic labels only, no person names):
    - `project` gets `is_context_capable: true`;
    - add node types `ai_use_case` (icon `lightbulb`) and `assignment` (icon `link-2`, `is_association: true`, properties `role` single-select fde/pm/super_user, `allocation` percentage, `period` date_range, and participants `assignee` via `assigned_person`, required, slot 1, and `project` via `assigned_to`, required, slot 2);
    - add relationship types `reports_to` (person → person, context [project], `max_per_source: 1`, `per_context_node`), `employed_by` (person → organization), `assigned_person` (assignment → person), `assigned_to` (assignment → project) and `collaborates_with` (symmetric person ↔ person);
    - extend `leads` targets to project and ai_use_case.
  - In `test_dge_relationships_time.py`:
    - `test_scenario_fde_assignment_reporting_employment` (Appendix A check 1): one Person node "Demo FDE A"; Assignment (FDE, 50 %, Mar–Jun 2026); REPORTS_TO Demo PM in Education Ontology; EMPLOYED_BY Demo Consulting Company. Then `GET /nodes?type=person&q=Demo FDE A` returns exactly one node, and the person's relationship list shows `assigned_person` (inverse label), `reports to … in Education Ontology` and `employed by`.
    - `test_scenario_who_led_in_march` (check 2): LEADS rows for two people on "Education AI Use Case" in disjoint periods. `as_of=2026-03-15` returns exactly the March leader, `definite`.
    - `test_reports_to_per_project_cardinality`: the second REPORTS_TO in the same project and period gives 422 `cardinality_violation`; one in another project gives 201.
    - `test_collaborates_with_stored_once_shown_from_both_ends` (S03): one row; both endpoints list it with the label "collaborates with" and `direction == "symmetric"`.
- [x] **Step 2: Run** `uv --directory apps/api run pytest tests/test_dge_relationships_time.py tests/test_projects_as_entities.py -q`. Expected: FAIL until the loader is extended, then PASS. These tests prove Tasks 1–4, so no product code is expected here. If one fails for a product reason, fix it in the owning task's files and say so in the commit.
- [x] **Step 3: Write the Playwright spec `m1-4.spec.ts`** (synthetic users `admin14`, `editor14`, `viewer14`), following the `m1-3.spec.ts` helpers.
  - **Ontology:** the admin flags Project context-capable, creates REPORTS_TO with context Project, at most 1 per source, scope "Per context node", and an Assignment association with two participant roles.
  - **Validity and as-of:** the editor connects Demo PM — leads → Education Ontology with Start Mar 2026 and End Open-ended. The row reads "Mar 2026 → open". Setting As of 15 Feb 2026 hides it; 15 Apr 2026 shows it.
  - **End vs delete:** the editor ends the relationship, and the row shows "Ended". The editor deletes a second relationship through "Delete relationship (entered in error)"; it is gone after reload.
  - **Cardinality:** a second REPORTS_TO in the same project shows the violation with a link to the existing relationship.
  - **Association:** the editor creates an Assignment with both participants and no name. The entity page shows "Demo FDE A – Education Ontology". The graph shows one collapsed edge, and "Expand associations" shows the node.
  - **Viewer:** no Connect, End, Edit or Delete; a forced `POST …/relationships/{id}/end` returns 403.
- [x] **Step 4: Run all checks:**
  - `make test lint typecheck`;
  - `pnpm --dir apps/web test`, `lint`, `typecheck`, `build` and `test:build`;
  - the e2e: `OCTOPUS_CI_E2E=1 ./scripts/ci.sh`, or start the stack and run `pnpm --dir apps/web exec playwright test`.
  - Expected: all pass, including `cp2`, `cp3`, `m1-2` and `m1-3`. Copy updates are allowed; no assertion may be weakened.
- [x] **Step 5: Update the docs:**
  - `docs/DATA_MODEL.md`:
    - §3.1: the node type flags, the relationship type rule columns, `is_temporal` and `association_participant_def` as built (no `min_count`/`max_count`: `required` plus the type's max), each with an "As built in M1.4" note;
    - §5.3: `context_node_id` without `ON DELETE` (delete is blocked by `node_used_as_context`), the shared rule checker replacing the handler list, association display and the read-time `missing_participants` (replacing the `is_draft` wording);
    - §5.6: end, edit and delete as built, and `octopus_delete_relationship`; `claim_history` still M1.6;
    - §6.1: validity columns on `property_value` without the generated range; §6.2: the single-day `as_of`, the certainty rule and "Ended"; §6.3: lock keys, the dropped unique index, unknown bounds overlapping, `global` counting ended rows, read-time `possible_duplicate_ids`; §15: no GiST yet;
    - "Issues for the lead": replace the CP3 scope-deferral and integrity-backstop entries with "done in M1.4", and add the M1.4 provisional choices (decisions 1–12).
  - `docs/UI_DESIGN.md`:
    - §3b: the entity-page as-of control and banner, graph hiding ended relationships, the association collapse toggle;
    - §3d: validity, the Ended tag, context, the possible-duplicate tag, End vs Delete dialogs and their copy, the Incomplete banner;
    - §3h: the flags, the participant editor and the rule fields as built.
  - `docs/ROADMAP.md`: add an "M1.4 status (2026-12-xx)" line in the M1.3 style. It lists what is done, the verification run, and "Out of scope and carried":
    - relationship properties and strength (M1.7);
    - expected-for (M4.0);
    - graph/neighbourhood as-of and the unknown-validity toggle (M1.10);
    - period queries (M2);
    - property as-of (M1.10);
    - several values over time (M1.6/M3.2);
    - `claim_history` and supersede for relationships (M1.6);
    - relationship record distribution (M1.6);
    - cardinality on symmetric types;
    - participant removal, display-name templates and rule tightening (M1.9);
    - derived-name recompute (M1.6);
    - the GiST index (M1.12);
    - the dry-run validate endpoint (M1.5);
    - list and canvas markers (M1.5/M1.10).
  - `README.md`: add an "M1.4 (relationships and time)" bullet after M1.3.
  - Tick every checkbox in this plan.
- [x] **Step 6: Commit** `feat: DGE relationship and time scenarios, M1.4 e2e and docs`.

## Self-review notes

- **S03:** labels, endpoints, any-type and invalid-endpoint rejection already exist (CP3). Symmetric single storage is proven again on the DGE type (T5) and by the duplicate check in either direction (T3).
- **S07:** association flag (T1); participant roles bound to relationship types, required, two display slots (T4); incomplete flag (T4 read-time); collapsed edge (T4 API, view and toggle; T5 e2e).
- **S08:**
  - cardinality per scope: global, per active period, per context node (T1 configuration, T3 enforcement, concurrency);
  - self-loop rejection (existing, moved into the checker in T3);
  - same-type duplicate with overlapping validity: flagged or rejected per policy (T3).
- **G02:** connect with optional context (T3); inspect (rows and `RelationshipOut`); edit (T3); end sets `valid_to` (T2); delete for error correction with confirmation (T3).
- **G07:** set validity (T2); as-of returns only relationships valid then, with certainty (T2); unknown shown as "Unknown" (T2 `ValidityText`).
- **Carried items:** temporal properties (T1 flag, T2 values); association flags and `is_context_capable` (T1); association display names (T4).
- **ROADMAP key tests:** cardinality per scope (T3); symmetric single storage (T3, T5); as-of correctness (T2 unit and API, T5 scenario).
- **AI-readiness:**
  - New commands, each with a policy row: `graph.end_relationship`, `graph.update_relationship`, `graph.delete_relationship`, `ontology.add_participant_def`, `ontology.update_participant_def`. `graph.create_node` and `graph.create_relationship` are extended, with their rows unchanged.
  - As-of, `possible_duplicate_ids`, `missing_participants` and `association_collapse` are reusable reads.
  - Every refusal is a Problem Details type plus a code. Validation is server-side only.
- **Type consistency:** `Validity`, `DateBound`, `ValidityCols`, `RelTypeRules`, `Candidate`, `CollapseRef` and `ParticipantIn` are defined once (T2–T4 Interfaces) and used under the same names afterwards.
- **Out of scope:** decisions 1, 4, 5, 6, 9, 10, 11 and 12, and the Task 5 ROADMAP line.
