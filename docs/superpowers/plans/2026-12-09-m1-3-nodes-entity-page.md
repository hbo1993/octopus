# M1.3 Nodes & entity page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish acceptance criteria G01, G11 and W03 on top of CP2/CP3 and M1.2. This covers four things:
- archive and unarchive that cascade to the node's relationships, and delete with a preview and confirmation (§5.9);
- aliases, and a possible-duplicate warning on create that the user can override;
- record-level distribution (Internal Only) on nodes, and a type-scoped table view;
- the Project node type in a synthetic DGE ontology fixture, which proves that projects are ordinary entities.

**Architecture:** Extend the existing `graph` module. No new module, service or dependency.
- Every mutation is a typed command through `dispatch()` with a `POLICY` row. Previews and the duplicate check are plain read queries, so a later AI tool can call the same functions (ADR-0006).
- Migration 0011 adds archive batches and one narrow `SECURITY DEFINER` delete function. Migration 0012 adds `node_alias` and the SQL name-key function, which is the single normalisation rule.
- The UI only renders server decisions: the cascade counts, the preview fingerprint, the duplicate 409 and the distribution rules.

**Tech Stack:** Unchanged: Python 3.13, FastAPI, Pydantic v2, SQLAlchemy 2 async, Alembic, PostgreSQL 17 RLS; React 19, TanStack Query/Router, zod, Vitest, Playwright.

**Spec:**
- `docs/PRODUCT_SPEC.md`:
  - §4.2 (matrix rows "Create/edit nodes", "Archive", "Delete (error correction)");
  - §4.3 (record classification, downgrade rule);
  - §5.2 "Node" row;
  - §5.8 (aliases, possible duplicate);
  - §5.9;
  - G01, G11, W03;
  - Appendix A (Project node type).
- `docs/DATA_MODEL.md`: §5.3 (`node`, `node_alias`, `archive_batch_id`), §5.6 (delete semantics), §7.3 (candidate query), §12 (downgrade), §14.
- `docs/UI_DESIGN.md`: §1.3 (Internal Only marker), §3b "Table view", §3c, §3d.
- `docs/ROADMAP.md`: the M1.3 row, and the M1.2 status line ("carried" items).
- ADR-0001, ADR-0002, ADR-0004, ADR-0005, ADR-0006.

## Global Constraints

- **Data and access:**
  - Synthetic data only, with `@synthetic.test` users.
  - Every write goes through `dispatch()`.
  - Every read uses `workspace_session`.
  - Foreign or missing IDs return `404 not_found`, identically, for reads, previews and commands.
- **Error types** come only from ARCHITECTURE §1a: `validation_failed`, `version_conflict`, `forbidden_action`, `not_found`, `confirmation_required`, `unauthenticated`. New machine codes ride in `code`, and blocking IDs in `conflicting_ids`, as `duplicate_relationship` already does.
- **Audit:**
  - `field_keys` holds keys only, never values: `lifecycle`, `aliases`, `distribution`. Alias text never appears in the audit log.
  - Cascades list every affected ID in `target_ids`.
- **Roles** govern actions, never visibility. No permission, policy row, RLS policy or setting may reference a project (W03, ADR-0001).
- **Unknown ≠ zero:** an empty duplicate result means "no match found", never "unique".
- **Concurrency:** the existing `If-Match` rules apply. Graph writes keep `lock="share"`.
- **Dependencies:** none new; no `pg_trgm`/`unaccent` in this slice (decision 4).
- **Not weakened:** the existing RLS tests `test_app_role_cannot_delete` and `test_app_role_cannot_delete_claim_rows` stay green unchanged (decision 2).

## Decisions taken in this plan (provisional; the product owner may challenge)

1. **Archive cascade (G01, §5.9).**
   - Migration 0011 adds `archive_batch_id uuid` to `node` and `relationship`.
   - **Archive.** `graph.archive_node` generates one batch ID. It archives the node and every *active* incident relationship with that ID (`lifecycle='archived'`, `archived_at=now()`, `version+1`).
   - **Restore.** `graph.restore_node` reactivates the node, then each relationship in the node's batch:
     - other endpoint active: back to `active`, batch cleared;
     - other endpoint archived: it stays archived and moves to the other node's batch, so it returns when that node is restored. No relationship is ever orphaned.
   - Relationships archived on their own beforehand (batch NULL) stay archived.
   - Relationships whose relationship type was archived meanwhile are restored too, because they were active before the cascade (no new instance).
   - **Backfill (CP3 legacy).** Each archived node gets a batch ID. Active relationships with an archived endpoint are archived into that endpoint's batch, with `archived_at` copied from it.
   - **Individual relationship commands.** `graph.restore_relationship` clears the batch; `graph.archive_relationship` sets none.
   - **Policy.** `graph.archive_node` and `graph.restore_node` keep `ai_exposure="confirmation"`.
2. **Delete with preview (G01, §5.9).**
   - **Preview.** The read query `node_impact` returns:
     - every incident relationship, any lifecycle, capped at 100 rows, plus `relationship_count` and `active_relationship_count`;
     - `evidence_count`, which is always 0 until evidence exists (M1.6);
     - a `fingerprint`: SHA-256 hex over the node ID, the node version and the sorted `(relationship id, version)` pairs.
   - **Command.** `graph.delete_node(node_id, expected_version, confirm_fingerprint)`:
     - no fingerprint gives `409 confirmation_required`, code `preview_required`;
     - a fingerprint that differs from the one recomputed under the node's `FOR UPDATE` lock gives `409`, code `preview_stale`.
     - Nothing is deleted on either path. A relationship created after the preview therefore can never be deleted unseen.
   - **Policy row.** `graph.delete_node`: `required_role="editor"`, `ai_exposure="confirmation"`, `lock="share"`. It is added to `role_matrix.yaml`, transcribed from §4.2 "Delete (error correction)", and the PO must review that row.
   - **Hard delete** goes through `octopus_delete_node(p_node uuid) RETURNS uuid[]`:
     - a `SECURITY DEFINER` function owned by `octopus_owner` with a pinned `search_path`;
     - it raises unless `octopus_is_member(app.workspace_id, app.user_id)`;
     - it deletes the incident relationships, then the node (`property_value` and `node_alias` cascade), and returns the deleted relationship IDs.
     - `octopus_app` gets EXECUTE only and still has no DELETE grant on claim tables.
   - **Audit:** `target_ids=[node_id, *relationship_ids]`, `field_keys=[]`.
   - Deleting an archived node is allowed.
   - **Deferred:**
     - the tombstone row (M3.4 with the deletion ledger); until then the audit event is the record;
     - undo (M1.11; deletes are non-undoable anyway).
3. **Aliases.**
   - Stored in table `node_alias(workspace_id, id, node_id, alias, created_at, created_by)`, with an FK to `node` `ON DELETE CASCADE`. They are not claims, so `octopus_app` gets SELECT, INSERT and DELETE under member RLS.
   - Input: at most 20 aliases, each stripped, 1–300 characters, `NoControl`.
   - `CreateNode.aliases` is the initial list. `UpdateNode.aliases` replaces the whole list; `None` keeps it.
   - Two aliases with the same name key, or an alias whose key equals the node's display name, give `422` with code `duplicate_alias` at `loc ["aliases", i]`. Nothing is silently dropped.
   - Read order is `lower(alias), id`.
   - **Deferred:**
     - alias `is_personal_data` (M3.4);
     - alias search in the list `q` (M1.10).
4. **Duplicate check (G11).**
   - **Name key.** One SQL function, `octopus_name_key(text) = lower(regexp_replace(btrim($1), '\s+', ' ', 'g'))`, `IMMUTABLE`. It is used by the expression indexes, the alias uniqueness index and the query, so Python and SQL can never disagree.
   - A match is equality of name keys: candidate name or alias against existing display name or alias. Only the same node type and only `lifecycle='active'` nodes are considered, because archived nodes leave default search per §5.9.
   - **Deferred:** trigram/accent-insensitive similarity (M1.10 search); the candidate query keeps the same signature.
   - **Reusable query.** `find_possible_duplicates(...)` (Task 2 Interfaces), exposed as `GET …/nodes/possible-duplicates` for the UI and for a later AI "search before create".
   - **Server enforcement.** `graph.create_node` runs the same query.
     - With candidates and `acknowledge_duplicates=false`, it returns `409 confirmation_required`, code `possible_duplicate`, `conflicting_ids` = candidate IDs (at most 10), and writes nothing.
     - With `acknowledge_duplicates=true` it creates the node.
     - The UI renders the warning with links and "Create anyway".
   - **M2 note:** an AI call with `acknowledge_duplicates=true` is "ambiguous" and must be staged as a Change Set; the M2 classifier owns that.
   - **Deferred:** the check on rename or alias edit.
5. **Record-level distribution.**
   - `CreateNode.distribution` and `UpdateNode.distribution`, both `Literal["standard","internal_only"] | None`.
   - **On create:** `None` means the type default. A value below the type default gives `422`, code `distribution_below_default`, `loc ["distribution"]`.
   - **On update:**
     - `standard → internal_only` is an editor action, audited as `distribution`;
     - `internal_only → standard` gives `403 forbidden_action` for every role and origin. The admin downgrade is the separate manual-only `governance.downgrade_distribution` (DATA_MODEL §12, M1.12, deferred).
   - `NodeSummary` and `NodeOut` expose `distribution`.
   - **Deferred:**
     - record-level distribution on property values and relationships (M1.6, together with effective classification);
     - the display of effective classification (M1.6).
6. **Table view.**
   - It lives on the Entities page. When exactly one type is selected, the table adds one column per non-deprecated property definition, in display order, using `PropertyValueView`.
   - The data comes from `GET …/nodes?type=<key>&with_properties=true`, which returns `properties` on each summary. `with_properties` without `type` gives `422`, code `type_required`, `loc ["query","with_properties"]`.
   - **Deferred:**
     - the graph `view=table` toggle with shared filters (M1.10);
     - inline cell edit, column sort, virtualisation, relationship counts and canvas selection sync (M1.5/M1.10).
7. **Entity page.** The existing page is extended in place: aliases, the Internal Only tag and field, and the cascade-aware archive and delete dialogs. **Deferred:** tabs, the mini ego graph (M1.5), timeline and history (M1.6/M1.12), evidence (M1.6), brief (M4).
8. **DGE fixture (W03).** `fixtures/synthetic/dge/ontology.json` is the one committed source. It defines:
   - node types `person` (icon `user`), `organization` (icon `building-2`, single-select `kind`: `government_institution`, `ministry`, `consulting_company`) and `project` (icon `folder-kanban`, date property `budget_available_until`);
   - relationship types `contributes_to` (Person → Project, "contributes to" / "has contributor") and `leads` (Person → Project, "leads" / "led by").
   - Tests load it through the normal HTTP commands (`tests/dge.py`). The CP4 seed will reuse the file.
   - `is_context_capable` arrives with M1.4.
9. **Carried items from M1.2:**
   - display-name rules: deferred to M1.4 (association names) and M1.6 (derived-name classification);
   - match keys: deferred to M3.1;
   - staleness: deferred to M3.2.
   - None of these blocks G01, G11 or W03.

## Review Focus

1. **Unarchiving when a neighbour is also archived, in either order.** A relationship must come back exactly when both ends are active and never stay orphaned. → Task 1 `test_restore_reassigns_relationship_to_archived_neighbours_batch`.
2. **A relationship created between opening the delete preview and confirming.** Expect 409 `preview_stale`, nothing deleted, and the dialog refreshing its list. → Task 1 `test_delete_with_stale_fingerprint_deletes_nothing`; vitest `refreshes the preview on preview_stale`.
3. **Case and whitespace variants and the duplicate rules.** `"  demo   PM "` matches "Demo PM"; an alias matches; a node of another type does not; an archived node does not. → Task 2 `test_possible_duplicates_name_key_rules`.
4. **Alias input abuse.** An alias equal to its own name in another case, two aliases that differ only in spacing, 21 aliases, a control character. Each gets a field-located 422 and nothing is written. → Task 2 `test_alias_validation`.
5. **An Internal Only record downgraded by PATCH**, by an admin or with AI origin. Expect 403 and the stored value unchanged. Creating `standard` on an Internal Only type gives 422. → Task 3 `test_record_distribution_rules`.

---

### Task 1: Archive cascade, unarchive, and delete with preview (G01)

**Files:**
- Create: `apps/api/migrations/versions/0011_m1_3_archive_delete.py`, `apps/web/src/features/entities/DeleteEntityDialog.tsx`
- Modify: `apps/api/octopus/modules/graph/{commands.py,queries.py,schemas.py,api.py,models.py}`, `apps/api/octopus/modules/commands/policy.py`, `apps/api/tests/fixtures/role_matrix.yaml`, `apps/api/tests/test_role_matrix.py` (delete cell), `apps/web/src/features/entities/{api.ts,EntityPage.tsx}`
- Test: `apps/api/tests/test_node_archive_delete.py`, `apps/api/tests/test_migration_0011.py`, `apps/api/tests/test_rls_cp3.py` (add delete-function cases), `apps/web/src/features/entities/EntityPage.test.tsx`

**Interfaces:**
- Produces columns `node.archive_batch_id uuid` and `relationship.archive_batch_id uuid` (nullable), and the function `octopus_delete_node(p_node uuid) RETURNS uuid[]` (decision 2).
- Produces `queries.impact_fingerprint(node_id: UUID, node_version: int, rels: list[tuple[UUID, int]]) -> str`.
- Produces `queries.fetch_node_impact(session, workspace_id: UUID, node_id: UUID) -> NodeImpact` and `queries.node_impact(ctx, node_id) -> NodeImpact`.
- Produces `schemas.NodeImpact{node_id: UUID, version: int, relationship_count: int, active_relationship_count: int, relationships: list[NodeRelationshipOut], evidence_count: int, fingerprint: str}`. `relationships` has at most 100 entries, all lifecycles.
- Produces `schemas.DeleteNodeIn{confirm_fingerprint: str | None = None}` and `schemas.DeletedNodeOut{id: UUID, deleted_relationship_ids: list[UUID]}`.
- Produces `commands.DeleteNode(node_id: UUID, expected_version: int, confirm_fingerprint: str | None)`, `name="graph.delete_node"`, with `handle_delete_node`.
- Produces routes `GET /api/v1/workspaces/{ws}/nodes/{node_id}/impact` (member) and `POST …/nodes/{node_id}/delete` (`If-Match`, CSRF, returns 200 `DeletedNodeOut`).
- Produces in web `entities/api.ts`: `useNodeImpact(workspaceId, nodeId, {enabled}: {enabled: boolean})` and `useDeleteNode(workspaceId)`. The latter takes `{node: Pick<Node,"id"|"version">, fingerprint: string}`.

- [x] **Step 1: Write the failing API tests** in `test_node_archive_delete.py`:
  - `test_archive_cascades_to_active_relationships`: A–B and A–C active, B–D unrelated. After archiving A:
    - A and both of A's relationships are `archived`; B–D stays `active`;
    - the audit row for `graph.archive_node` has `target_ids` ⊇ {A, A–B, A–C} and `field_keys == ["lifecycle"]`;
    - `GET /nodes/{B}/relationships` no longer lists A–B; with `include_archived=true` it does.
  - `test_restore_brings_back_only_its_batch`: A–C archived on its own first, then A archived and restored. A–B is `active` again; A–C is still `archived`.
  - `test_restore_reassigns_relationship_to_archived_neighbours_batch`: archive A, then B. Restore A: A–B is still archived. Restore B: A–B is active. Then the reverse order gives the same final state.
  - `test_restore_with_archived_relationship_type_restores_relationship`
  - `test_impact_lists_incident_relationships_and_fingerprint`:
    - `relationship_count == 3` (one archived), `active_relationship_count == 2`, `evidence_count == 0`;
    - the fingerprint is stable across two calls and changes after a new relationship to A.
  - `test_delete_requires_preview`: no body gives 409 `confirmation_required` with code `preview_required`; the node still exists.
  - `test_delete_with_stale_fingerprint_deletes_nothing`: take the preview, create a relationship, delete with the old fingerprint. Expect 409 code `preview_stale`; the node and all relationships still exist.
  - `test_delete_removes_node_values_and_relationships`:
    - 200, and `deleted_relationship_ids` equals the preview IDs;
    - `GET /nodes/{A}` gives 404; the relationships give 404; `property_value` rows for A are gone (owner query);
    - the audit `target_ids` contain the node and the relationship IDs, `field_keys == []`, and no display name string appears in the audit rows.
  - `test_delete_archived_node_allowed`
  - `test_delete_version_conflict`: a stale `If-Match` gives 409 `version_conflict`.
  - `test_impact_and_delete_foreign_node_404`: workspace B's node ID, used from workspace A, gives 404 on both routes.
  - `test_delete_node_policy_row`: `POLICY["graph.delete_node"] == Policy("editor", "confirmation", "share")`.
  - In `test_rls_cp3.py`:
    - `test_delete_function_rejects_non_member_context` (forged context raises, and the row count is unchanged);
    - `test_delete_function_ignores_foreign_node` (a workspace B ID under workspace A context returns `{}` and deletes nothing).
  - In `test_migration_0011.py`: seed a CP3-style archived node with an active relationship at 0010; upgrade; the relationship is archived with the node's batch and `archived_at`; downgrade, then upgrade again.
  - Add the `graph.delete_node` cell to `role_matrix.yaml` (viewer deny, editor allow, admin allow, ai confirmation). Add a delete branch to `test_graph_role_matrix_api_cells`: the admin takes the preview, the actor deletes with that fingerprint, and the viewer gets 403.
- [x] **Step 2: Run them.** Run `uv --directory apps/api run pytest tests/test_node_archive_delete.py tests/test_migration_0011.py tests/test_rls_cp3.py tests/test_role_matrix.py -q`. Expected: FAIL.
- [x] **Step 3: Implement.**
  - Write migration 0011 in the 0010 style: the columns, the backfill, and the function (owner, `REVOKE ALL … FROM PUBLIC`, `GRANT EXECUTE … TO octopus_app`).
  - Rework `_set_archived` for the cascade and restore rules in decision 1. Lock the node `FOR UPDATE`, then the incident relationships `FOR UPDATE` in `id` order.
  - Factor the relationship-row SQL of `_list_node_relationships` into a helper reused by `fetch_node_impact`.
  - `handle_delete_node`: lock the node, check the version, recompute the impact fingerprint, call `SELECT octopus_delete_node(:id)`.
  - `restore_relationship` clears `archive_batch_id`.
- [x] **Step 4: Write the failing vitest cases** in `EntityPage.test.tsx`:
  - `archive dialog states the cascade count`: the impact has 2 active relationships, and the dialog reads "Archive Demo PM and its 2 relationships?".
  - `delete dialog lists incident relationships and sends the fingerprint`:
    - it shows each row as "<label> <other name>" and "Evidence: none recorded";
    - the button reads "Delete entity and 3 relationships";
    - default focus is on Cancel;
    - the request body is `{confirm_fingerprint: "<fp>"}`;
    - on success it navigates to the entities list with a toast.
  - `refreshes the preview on preview_stale`: the 409 code `preview_stale` refetches the impact and shows "This entity changed since the preview. Review the updated list."
  - `viewer sees no delete or archive action`
- [x] **Step 5: Implement `DeleteEntityDialog`** (an AlertDialog with loading, error and empty-list states, and keyboard operable). Wire Archive and Delete into `EntityPage` behind `canEdit`. The archive copy uses `active_relationship_count`.
- [x] **Step 6: Run** the full API suite, then `make lint typecheck`, `make openapi && pnpm --dir apps/web gen:api`, and `pnpm --dir apps/web test src/features/entities && pnpm --dir apps/web lint && pnpm --dir apps/web typecheck`. Expected: all pass.
- [x] **Step 7: Commit** `feat(graph): archive cascade and delete with preview (G01)`.

### Task 2: Aliases and the possible-duplicate warning (G11)

**Files:**
- Create: `apps/api/migrations/versions/0012_m1_3_aliases.py`, `apps/web/src/features/entities/{AliasesField.tsx,DuplicateWarning.tsx}`
- Modify: `apps/api/octopus/modules/graph/{commands.py,queries.py,schemas.py,api.py}`, `apps/web/src/features/entities/{api.ts,CreateEntityDialog.tsx,EntityPage.tsx}`
- Test: `apps/api/tests/test_aliases_duplicates.py`, `apps/api/tests/test_migration_0012.py`, `apps/api/tests/test_rls_cp2.py` (node_alias isolation cases), `apps/web/src/features/entities/{EntitiesPage.test.tsx,EntityPage.test.tsx,AliasesField.test.tsx}`

**Interfaces:**
- Consumes `octopus_delete_node` from Task 1: alias rows cascade via their FK.
- Produces the SQL function `octopus_name_key(text) RETURNS text IMMUTABLE` and the table `node_alias` (decision 3).
- Produces these indexes:
  - `node_alias_key_uq` UNIQUE `(workspace_id, node_id, octopus_name_key(alias))`;
  - `node_alias_key_idx` `(workspace_id, octopus_name_key(alias))`;
  - `node_name_key_idx` `(workspace_id, node_type_id, octopus_name_key(display_name))`.
- Produces `schemas.Alias = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300), NoControl]` and `schemas.Aliases = Annotated[list[Alias], Field(max_length=20)]`.
- Produces `CreateNodeIn`/`CreateNode` `aliases: Aliases = []` and `acknowledge_duplicates: bool = False`, plus `UpdateNodeIn`/`UpdateNode` `aliases: Aliases | None = None`. `NodeOut.aliases: list[str]`.
- Produces `queries.find_possible_duplicates(session, ws: UUID, node_type_id: UUID, terms: Sequence[str], *, limit: int = 10) -> list[DuplicateCandidate]`.
- Produces `queries.possible_duplicates(ctx, type_key: str, name: str, aliases: list[str]) -> DuplicateCandidates`. `name` is required and follows the `DisplayName` rules; each alias follows the `Alias` rules. An unknown type gives 422 code `unknown_node_type`.
- Produces `schemas.DuplicateCandidate{id: UUID, display_name: str, type: TypeRef, matched_on: Literal["display_name","alias"], matched_term: str}` and `DuplicateCandidates{items: list[DuplicateCandidate]}`.
- Produces route `GET …/nodes/possible-duplicates?type=&name=&alias=` (member, `alias` repeatable at most 20). It is declared before `/nodes/{node_id}`.
- Produces in web: `usePossibleDuplicates(workspaceId, {type, name, aliases}, {enabled})`; `AliasesField({value, onChange, errors})`; `DuplicateWarning({workspaceId, candidates, onCreateAnyway})`.

- [x] **Step 1: Write the failing API tests** in `test_aliases_duplicates.py`:
  - `test_create_and_replace_aliases`:
    - create with `["D. PM", "PM Demo"]`, and GET returns them in `lower(alias)` order;
    - PATCH `aliases: ["Demo P."]` replaces the list; PATCH without `aliases` keeps it;
    - the audit `field_keys` contain `"aliases"`, and no alias text appears in the audit rows.
  - `test_alias_validation` (nothing written in any case):
    - `["Demo PM"]` on a node named "demo  pm" gives 422 `duplicate_alias` at `["aliases",0]`;
    - `["X Y", "x   y"]` gives `duplicate_alias` at `["aliases",1]`;
    - 21 aliases give 422 `too_many_items`;
    - `"a\u0007b"` gives `invalid_characters`.
  - `test_possible_duplicates_name_key_rules`. Existing: Person "Demo PM" (alias "D. PM"), Person "Archived Person" (archived), Organization "Demo PM".
    - `name="  demo   PM "` gives exactly the Person, `matched_on="display_name"`;
    - `alias="d. pm"` gives the Person, `matched_on="alias"`;
    - `name="Archived Person"` gives `[]`;
    - `type=organization` returns only the organization;
    - `type=nope` gives 422 `unknown_node_type`.
  - `test_create_with_duplicate_requires_acknowledgement`: create Person "demo pm" and expect 409 `confirmation_required`, code `possible_duplicate`, `conflicting_ids == [<id>]`, and no new node. The same body with `acknowledge_duplicates: true` gives 201.
  - `test_create_alias_matching_existing_name_is_a_duplicate`: a new node "Other" with alias "Demo PM" gives 409 `possible_duplicate`.
  - `test_possible_duplicates_foreign_workspace_invisible`: the same name exists in workspace B, and A's query returns `[]`.
  - `test_delete_cascades_aliases` (owner query: no `node_alias` rows remain).
  - In `test_rls_cp2.py`: add two dedicated cases rather than extending the shared `TABLES` tuple, because `node_alias` has no UPDATE grant: `test_node_alias_invisible_to_non_member` and `test_node_alias_cross_workspace_isolated`.
  - In `test_migration_0012.py`: upgrade, downgrade, upgrade on seeded nodes, which are unchanged.
- [x] **Step 2: Run** `uv --directory apps/api run pytest tests/test_aliases_duplicates.py tests/test_migration_0012.py tests/test_rls_cp2.py -q`. Expected: FAIL.
- [x] **Step 3: Implement.**
  - Migration 0012: the function, the table, member RLS (select/insert/delete for app, all for owner), and `GRANT SELECT, INSERT, DELETE ON node_alias TO octopus_app`.
  - Alias validation runs in one SQL round trip: `SELECT octopus_name_key(x) FROM unnest(:aliases)` together with the display name's key. Map collisions to `duplicate_alias` at the later index.
  - Replacement is delete-all plus insert, only when the exact alias texts changed (otherwise a no-op with no audit). Name keys are for validation only, so a case- or spacing-only edit is saved (final-wave ruling: the user sees "Saved", so it must save).
  - `find_possible_duplicates` uses one query over `node` ∪ `node_alias`, keyed on `octopus_name_key`, with `ORDER BY lower(display_name), id LIMIT :limit`.
  - Create runs it after validation and before any insert.
- [x] **Step 4: Write the failing vitest cases:**
  - `AliasesField.test.tsx`: `adds and removes aliases by keyboard`. Type, press Enter to add, focus the chip's remove button and press Enter to remove. Each chip has an accessible name "Remove alias <text>".
  - `EntitiesPage.test.tsx`:
    - `create shows possible duplicates with links and creates anyway`: the first POST gets the 409 `possible_duplicate`; the dialog calls `possible-duplicates` and shows "Possible duplicate" with a link to `/w/<ws>/entities/<id>` named "Demo PM"; "Create anyway" re-POSTs with `acknowledge_duplicates: true`; the input is kept throughout.
    - `create sends aliases`
  - `EntityPage.test.tsx`:
    - `shows aliases as also known as`;
    - `edits aliases and maps duplicate_alias to the alias field`.
- [x] **Step 5: Implement** `AliasesField` and `DuplicateWarning` with the existing shadcn components. Add aliases to the create dialog and the entity page edit form. Map `["aliases", i]` errors in `mapFieldErrors` by adding an `aliases: Record<number,string>` field.
- [x] **Step 6: Run** the full API suite, `make lint typecheck`, `make openapi && pnpm --dir apps/web gen:api`, and the web test, lint and typecheck. Expected: PASS.
- [x] **Step 7: Commit** `feat(graph): aliases and possible-duplicate warning (G11)`.

### Task 3: Record-level distribution and the type table view

**Files:**
- Create: `apps/web/src/components/InternalOnlyTag.tsx`, `apps/web/src/features/entities/EntityTable.tsx`
- Modify: `apps/api/octopus/modules/graph/{commands.py,queries.py,schemas.py,api.py}`, `apps/web/src/features/entities/{api.ts,CreateEntityDialog.tsx,EntityPage.tsx,EntitiesPage.tsx}`
- Test: `apps/api/tests/test_node_distribution_table.py`, `apps/web/src/features/entities/{EntitiesPage.test.tsx,EntityPage.test.tsx}`

**Interfaces:**
- Consumes `NodeOut.aliases` (Task 2), which the table does not show.
- Produces `CreateNodeIn`/`CreateNode` `distribution: Literal["standard","internal_only"] | None = None`, and the same field on `UpdateNodeIn`/`UpdateNode`.
- Produces `NodeSummary.distribution: Literal["standard","internal_only"]` and `NodeSummary.properties: dict[str, PropertyValueOut] | None = None`. The latter is present only with `with_properties`; the list route uses `response_model_exclude_none=True`.
- Produces `queries.list_nodes(..., with_properties: bool = False)` and the query parameter `with_properties: bool = False`.
- Produces `InternalOnlyTag()`. It renders `⊘ Internal only` with the UI_DESIGN §1.3 tooltip "Visible to all workspace members. Excluded from exports, client handovers and templates." It renders no padlock icon and never uses the words private, restricted or secure.
- Produces `EntityTable({workspaceId, nodeType, rows})`.

- [x] **Step 1: Write the failing API tests** in `test_node_distribution_table.py`:
  - `test_record_distribution_rules`:
    - on a standard type, create with `internal_only` gives the node `distribution == "internal_only"` and the audit `field_keys` contain `"distribution"`;
    - on an Internal Only type, create with `standard` gives 422 `distribution_below_default` at `["distribution"]`;
    - PATCH `standard → internal_only` gives 200;
    - PATCH `internal_only → standard` gives 403 `forbidden_action` for an editor, for an admin, and for an `origin="ai"` dispatch, and the stored value stays `internal_only`.
  - `test_distribution_on_summaries`: the list items carry `distribution`.
  - `test_list_with_properties`: `type=person&with_properties=true` returns each item's active `properties` (unknown absent, empty and none distinct); without `with_properties` the key is absent; `with_properties=true` without `type` gives 422 `type_required`.
  - `test_list_with_properties_respects_archived_filter_and_paging`: the cursor still works; archived nodes are excluded unless `include_archived`.
  - `test_update_distribution_parity_policy_unchanged`: `graph.update_node` is still `direct_eligible`; the upgrade goes through the same command.
- [x] **Step 2: Run** `uv --directory apps/api run pytest tests/test_node_distribution_table.py -q`. Expected: FAIL.
- [x] **Step 3: Implement.**
  - Create: `distribution = requested or type default`; reject a value below the default.
  - Update: compare with the stored value and raise `ForbiddenAction("Downgrading Internal Only is an administrator governance action")` before any write.
  - `list_nodes` with `with_properties` loads the active values for the page's node IDs in one query, reusing `_property_out`.
- [x] **Step 4: Write the failing vitest cases:**
  - `create offers Internal only, defaulting to the type default`: on an Internal Only type, Standard is disabled with the hint "This type defaults to Internal only."
  - `entity page shows the Internal only tag and can mark a record Internal only`: after saving, the checkbox is disabled with the copy "Only an administrator can change this back to Standard."
  - `table view shows one column per property when a type is selected`: the column headers equal the property labels in display order; the cells show Unknown, Empty and None distinctly; the name links to the entity page.
  - `table view hides property columns when no type is selected`
  - `lists show the Internal only tag`
- [x] **Step 5: Implement** `InternalOnlyTag` and `EntityTable`. On `EntitiesPage`, request `with_properties` only when a type filter is set; keep loading, empty, error and permission-denied states.
- [x] **Step 6: Run** the full API suite, `make lint typecheck`, `make openapi && pnpm --dir apps/web gen:api`, and the web test, lint and typecheck. Expected: PASS.
- [x] **Step 7: Commit** `feat(graph): record-level distribution and type table view`.

### Task 4: DGE Project fixture, W03 proof, the M1.3 e2e and docs

**Files:**
- Create: `fixtures/synthetic/dge/ontology.json`, `apps/api/tests/dge.py`, `apps/api/tests/test_projects_as_entities.py`, `apps/web/e2e/m1-3.spec.ts`
- Modify: `docs/DATA_MODEL.md`, `docs/UI_DESIGN.md`, `docs/ROADMAP.md`, `README.md`

**Interfaces:**
- Consumes all routes from Tasks 1–3.
- Produces `tests/dge.py`: `async def load_dge_ontology(client: AsyncClient, ws: str, admin: SignedInUser) -> dict[str, str]`. It creates every node type, property and relationship type in `ontology.json` through the ontology routes, resolving type keys to IDs, and returns a key → id map.

- [x] **Step 1: Write the fixture and the failing tests.**
  - `ontology.json` per decision 8: synthetic labels, and no person names in the schema.
  - In `test_projects_as_entities.py`:
    - `test_project_is_a_configured_node_type`: after loading, `project` is an ordinary node type (same response shape, editable by an admin, archivable).
    - `test_person_relates_to_two_projects_without_duplication`:
      - create "Demo FDE A" and projects "Education Ontology" and "Health Ontology";
      - add `contributes_to` from the person to both projects, and `leads` from the person to Education Ontology;
      - the person's relationship list has 3 rows;
      - `GET /nodes?type=person&q=Demo FDE A` returns exactly one node;
      - creating a second "Demo FDE A" gets 409 `possible_duplicate`.
    - `test_no_permission_refers_to_a_project`:
      - no `POLICY` key, `Policy` field or `role_matrix.yaml` text contains "project" (case-insensitive);
      - `SELECT qual, with_check FROM pg_policies` contains no "project";
      - no table in `information_schema.columns` has a column name containing "project".
- [x] **Step 2: Run** `uv --directory apps/api run pytest tests/test_projects_as_entities.py -q`. Expected: FAIL until the loader exists, then PASS. These tests prove existing behaviour plus Tasks 1–3, so no product code is expected here. If one fails for a product reason, fix it in the owning task's files and note it in the commit.
- [x] **Step 3: Write the Playwright spec `m1-3.spec.ts`** (synthetic users `admin13`, `editor13`, `viewer13`). It follows the `m1-2.spec.ts` helpers.
  - **Setup:** the admin creates types Person and Project and the relationship type "contributes to".
  - **Duplicate warning:** the editor creates "Demo PM" with alias "D. PM". Creating "demo pm" shows "Possible duplicate" with a link to the first entity; "Create anyway" creates it; the entities list shows two.
  - **Internal Only:** the editor marks one Internal only; the tag shows on the page and in the list.
  - **Archive cascade:** the editor connects Demo PM to a Project and archives Demo PM. The dialog reads "and its 1 relationship". The project page no longer lists the relationship; restoring Demo PM brings it back.
  - **Delete:** the editor deletes the duplicate. The dialog lists its relationships and the button names the count. After deletion the old URL shows Not found.
  - **Table view:** selecting type Project shows the property columns.
  - **Viewer:** no Archive, Delete or New entity buttons; a forced `POST …/nodes/{id}/delete` returns 403.
- [x] **Step 4: Run all checks:**
  - `make test lint typecheck`;
  - `pnpm --dir apps/web test`, `lint`, `typecheck`, `build` and `test:build`;
  - the e2e: `OCTOPUS_CI_E2E=1 ./scripts/ci.sh`, or start the stack and run `pnpm --dir apps/web exec playwright test`.
  - Expected: all pass, including `cp2`, `cp3` and `m1-2`. Their archive expectations may need copy updates only; no assertion may be weakened.
- [x] **Step 5: Update the docs:**
  - `docs/DATA_MODEL.md`:
    - §5.3: `node_alias` as built (no `is_personal_data` yet), `archive_batch_id` semantics, `octopus_name_key`;
    - §5.6: delete through `octopus_delete_node`, the preview fingerprint, the tombstone deferred to M3.4;
    - §7.3: the M1.3 exact-key candidate query, with trigram in M1.10;
    - "Issues for the lead": replace the CP3 node-archive deferral with "done in M1.3", and add the M1.3 provisional choices (decisions 1–6).
  - `docs/UI_DESIGN.md`:
    - §3b "Table view": the M1.3 Entities-page subset and its deferrals;
    - §3c/§3d: aliases, the Internal Only tag and field, the archive and delete dialogs and their copy;
    - the possible-duplicate warning in create.
  - `docs/ROADMAP.md`: add an "M1.3 status (2026-12-xx)" line in the M1.2 style. It lists what is done, the verification run, and "Out of scope and carried": display-name rules (M1.4/M1.6), match keys (M3.1), staleness (M3.2), trigram search and alias search (M1.10), the record downgrade (M1.12), value/relationship record distribution (M1.6), tombstones (M3.4) and the graph table toggle (M1.10).
  - `README.md`: add an "M1.3 (nodes and entity page)" bullet after CP3.
- [x] **Step 6: Commit** `feat: DGE project fixture, W03 proof, M1.3 e2e and docs`.

## Self-review notes

- **G01 coverage:**
  - create, inspect and edit: existing, extended with aliases and distribution (T2/T3);
  - archive cascades to relationships and leaves default views (T1);
  - unarchive restores both (T1);
  - delete shows incident relationships and evidence and needs confirmation (T1);
  - all audited (T1–T3 audit assertions).
  - Search and AI exclusion: list and graph queries already exclude archived rows; search and AI surfaces arrive in M1.10/M2 and must reuse `lifecycle='active'`.
- **G11 coverage:** name or alias match, same type, warning with a link, proceed (T2 API, vitest, T4 e2e).
- **W03 coverage:** configurable Project type (T4 fixture); one person relating to many projects (T4); no permission refers to a project (T4 scan).
- **ROADMAP key tests:** archive cascade (T1); delete preview (T1); duplicate warning (T2); no permission references a project (T4).
- **AI-readiness:**
  - Every new mutation is a command with a policy row: `graph.delete_node` is new; the create, update, archive and restore rows are unchanged.
  - The previews and `find_possible_duplicates` are reusable reads.
  - Every refusal is a Problem Details type plus a code.
- **Out of scope:** listed in decisions 2–9 and in the Task 4 ROADMAP line.
