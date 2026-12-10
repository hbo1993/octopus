# M1.6 Claims, evidence, classification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish acceptance criteria G09, E01, G12 and SEC04 (M1 owner) on top of M1.3 and M1.4. This covers four things:
- the five claim dimensions shown and changeable on every claim kind that exists today (node, relationship, property value), with audited verification and claim-type changes, reconfirm, filters, and `assessment` rejected outside assessments;
- evidence attached to a node, a relationship or a single property value, showing author, date and source;
- supersede history: a changed claim that has evidence or business validity leaves a history entry linked to its successor;
- one reusable effective-classification function (type default, record, evidence, container), relationship and property-value record distribution, and anti-laundering defaults.

**Architecture:** Extend the `graph` module. No new module, service or dependency.
- **One generic claim shape.** The claim columns stay where they already are, on each claim table (DATA_MODEL D4). On top of them sits one shared set of pieces, reused for every kind:
  - `ClaimRef(kind, id)`, `ClaimIn` and `ClaimOut`;
  - two generic commands that take a `ClaimRef`: `graph.update_claim` and `graph.reconfirm_claim`;
  - one generic evidence command: `graph.attach_evidence`;
  - `evidence_link` and `claim_history`, which use exclusive arcs with one nullable composite FK per kind (D10).
- **Badges plug in (M1.7)** with four changes and nothing else: add `"badge_assignment"` to `ClaimKind`; add one arc column to `evidence_link` and one to `claim_history`; add a branch in `claim_outs`; add a branch in `effective_distribution`.
- **AI-ready commands.** Every mutation is a typed command through `dispatch()`, with a `POLICY` row and an audit event that holds keys only. Effective classification is one server read function, so the M2 AI layer can mark its outputs from it (ADR-0002 propagation).
- **Migrations.** 0018 adds claims (`last_confirmed_at`, `claim_history`). 0019 adds evidence (`evidence`, `evidence_link`, and the two delete functions replaced). Applied migrations 0001–0017 are never edited.
- **The UI only renders server decisions.** Claim dimensions, effective classification with its reasons, evidence and history all come from the server.

**Tech Stack:** Unchanged: Python 3.13, FastAPI, Pydantic v2, SQLAlchemy 2 async, Alembic, PostgreSQL 17 RLS; React 19, TanStack Query/Router, zod, Vitest, Playwright, Cytoscape.js.

**Spec:**
- `docs/PRODUCT_SPEC.md`:
  - §4.2 matrix rows: "Create/edit … evidence", "Change verification or claim type of an existing claim" (AI: preview), "Downgrade Internal Only → Standard" (admin, AI —);
  - §4.3 (effective classification, no laundering, downgrade);
  - §5.1 "Claim", "Evidence"; §5.2 rows "Relationship", "Evidence", "Audit event"; §5.3 claim dimensions; §5.4 (supersede history, never relying on deleted personal data); §5.6 (assessment governance: what M1.6 must not bypass); §5.9 (delete preview lists evidence); §8 (supersede, reconfirm); §9 ("write as if they will read it" guidance);
  - G09, E01, G12, SEC04.
- ADR-0002, ADR-0003, ADR-0006.
- `docs/DATA_MODEL.md`: D4, D5, D10; §5.1, §5.4, §5.6, §12, §14, §16 ("Claims", "Distribution").
- `docs/UI_DESIGN.md`: §1.3 (ClaimMarks, effective classification copy), §3c (claim detail `[i]`, evidence, history, relationship inspector), §3d (entity page).
- `docs/ROADMAP.md`:
  - the M1.6 row;
  - the M1.2–M1.5 status lines ("carried … (M1.6)": effective classification, value and relationship record distribution, `claim_history` and supersede for relationships, derived-name recompute, claim marks and the Pending tag, the relationship Internal Only tag, several values over time);
  - `.superpowers/sdd/m1-run.md` (M2 carries).

## Global Constraints

- **Data and access:**
  - Synthetic data only, with `@synthetic.test` users.
  - Every write goes through `dispatch()`; every read uses `workspace_session`.
  - Foreign or missing IDs return `404 not_found`, identically, for reads and commands. This covers a claim of any kind, an evidence target, a node or relationship whose evidence or history is read, and a property value addressed through `/claims/property_value/{id}`.
- **Error types** come only from ARCHITECTURE §1a: `validation_failed`, `version_conflict`, `forbidden_action`, `not_found`, `confirmation_required`, `unauthenticated`. New machine codes ride in `code`: `assessment_not_allowed`, `claim_not_current`, `note_required`, `evidence_empty`, `distribution_below_source`.
- **Audit:** `field_keys` holds keys only (`claim_type`, `verification`, `distribution`, `note`, `last_confirmed_at`, `evidence`), never values, notes or evidence text. `target_ids` lists the claim's ID and, for evidence, the evidence and link IDs.
- **Internal Only:**
  - every downgrade (`internal_only` → `standard`) on a record of any kind is 403 `forbidden_action` for every role and origin until `governance.downgrade_distribution` (M1.12);
  - no AI-exposed command can lower a distribution.
- **AI execution tiers (ADR-0006):** changing the claim type or verification of an existing claim is `ai_exposure="confirmation"`. No command in this plan is `manual_only` and absent from AI; the downgrade simply does not exist yet.
- **Assessments:** claim type `assessment` is rejected on every claim input with 422 `assessment_not_allowed`. The DB CHECK `claim_type <> 'assessment'` (0003/0006) stays the backstop.
- **Roles** govern actions, never visibility. Claim detail, evidence and history are readable by every member, viewers included (SEC08). No policy, column or function refers to a project (W03 scan stays green).
- **Unknown ≠ zero:** `last_confirmed_at` never confirmed reads "Never", not a date. Missing evidence reads "No evidence recorded".
- **Concurrency:**
  - `If-Match` on `update_claim` and `reconfirm_claim` is the version of the claim's owner record: the node for node and property-value claims, the relationship for relationship claims.
  - Graph writes keep `lock="share"`.
- **Migrations:**
  - New tenant tables follow the 0017 pattern: `workspace_id` first, PK `(workspace_id, id)`, composite FKs, `ENABLE` + `FORCE` RLS, split `*_app` member policies and a `*_all_owner` context policy.
  - `octopus_app` gets no DELETE on any new table.
  - Revision IDs are at most 32 characters (`0018_m1_6_claims`, `0019_m1_6_evidence`).
  - New tables are added to `TENANT_TABLES` in both `tests/helpers.py` and `tests/test_rls.py`.
- **Rendering:** evidence text and history values render as plain text, never HTML. A reference is a link only when it starts with `http://` or `https://`, and then with `rel="noopener noreferrer"`.
- **Dependencies:** none new.
- **Not weakened:** these tests stay green unchanged: `test_app_role_cannot_delete`, `test_app_role_cannot_delete_claim_rows`, `test_every_workspace_table_forces_rls`, the W03 scan, and the role matrix.

## What already exists (CP2–M1.5) — not rebuilt

- **Claim columns** (migrations 0003, 0006) on `node`, `property_value` and `relationship`:
  - `claim_type`, `origin`, `verification`, `lifecycle` and `distribution` as PG enums;
  - `asserted_by`, `recorded_at`, `superseded_by_id` and `version`;
  - CHECKs `claim_type <> 'assessment'`, `lifecycle <> 'pending'`, and superseded ⇔ `superseded_by_id`.
  - **Missing:** `last_confirmed_at`, `accepted_by` and `confidence` (0003 deferred them).
- **Outputs:** `ClaimOut` (claim_type, origin, verification, lifecycle, distribution, asserted_by, recorded_at) is on `NodeOut` and `RelationshipOut`. It is not on `PropertyValueOut`, `NodeSummary` or `NodeRelationshipOut`. No input sets a claim type or verification.
- **Distribution:**
  - definition defaults on node types, property definitions and relationship types (M1.2). Their downgrade is admin, manual only, with `confirm` and a reason in `distribution_default_downgrade` (0010);
  - node record distribution on create (`distribution_below_default`) and upgrade on update; every downgrade is 403 (`DOWNGRADE_DETAIL`, M1.3);
  - property values stamped with `GREATEST(property default, node type default)`, and a superseding value never below the row it replaces;
  - relationships stamped with their type default, with no input;
  - the association derived name makes the node `internal_only` when a slot participant is (M1.4).
- **Supersede:** a changed or validity-changed property value inserts a new active row and marks the old one `superseded` with `superseded_by_id`; a cleared value is `archived` (CP2, M1.4). Nodes and relationships are edited in place with no history; only the audit event records keys.
- **Other pieces this plan uses:**
  - `property_validity` and the temporal validity columns on `property_value` (0015);
  - `saved_as_draft` (0009);
  - `node_impact` with `evidence_count` hard-coded to 0, and the fingerprint over the node and relationship versions;
  - `octopus_delete_node` (0013) and `octopus_delete_relationship` (0016), both `SECURITY DEFINER`;
  - `append_audit` with keys only;
  - `WorkspaceContext.origin`;
  - `InternalOnlyTag`;
  - the role matrix fixture and test.
- **Missing (this plan):** `last_confirmed_at`, `claim_history`, `evidence`, `evidence_link`, every claim, evidence and history route, effective classification, relationship and value record distribution inputs, claim filters, ClaimMarks, ClaimDetail, and the Evidence and History UI.

## Decisions taken in this plan (provisional; the product owner may challenge)

1. **One generic claim shape.**
   - `ClaimKind = Literal["node", "relationship", "property_value"]` and `ClaimRef(kind, id)` address any claim.
   - The claim columns stay on their tables (D4), so there are no per-kind claim tables.
   - `ClaimOut` is the one output, built only by `claim_outs()`.
   - `evidence_link` and `claim_history` carry one nullable composite FK per kind with `CHECK (num_nonnulls(...) = 1)` and `ON DELETE CASCADE` (D10).
   - **Badge plug-in (M1.7):** add `badge_assignment` to `ClaimKind`; add a `badge_assignment_id` arc to both tables (the CHECK is replaced); add a branch in `claim_outs` and in `effective_distribution` (container: the assigned node or relationship, plus `badge_def.distribution_default`).
2. **Claim input on create.**
   - `graph.create_node` and `graph.create_relationship` take an optional `claim: {claim_type, verification}`, defaulting to `fact` / `unverified`.
   - `origin` is never an input. It stays `manual` (the column default) until the Change Set engine sets `import`, `ai_extracted` or `ai_inferred` (M1.8, M3). Even when AI acts for the user, origin stays `manual`; the audit `actor_kind` records the AI (ADR-0003, DATA_MODEL §5.5).
   - Property values get their claim type through `graph.update_claim` after the save. A per-value claim input on `PropertyInput` would change the shared zod parity fixtures.
   - A superseding value keeps its predecessor's `claim_type`, resets `verification` to `unverified` (new content has not been checked), and leaves `last_confirmed_at` null.
3. **Changing dimensions: `graph.update_claim`.**
   - **Input:** `target: ClaimRef`, `expected_version` (the owner's version), and the optional fields `claim_type`, `verification`, `distribution` (Task 3) and `note`.
   - **Rules:**
     - `claim_type: "assessment"` gives 422 `assessment_not_allowed` at `["claim_type"]`.
     - `verification: "disputed"` needs a non-empty `note` (at most 1000 characters, multi-line), otherwise 422 `note_required` at `["body","note"]`. The note is stored only in `claim_history` and is audited as the key `note`.
     - A superseded or archived property value gives 422 `claim_not_current`. A value of an archived node, or an archived node, gives `node_archived`; an archived relationship gives `relationship_archived`.
   - **Effect:** the change is made in place. It writes one `claim_history` row (`change = 'dimension_change'`, `prior` = the changed fields' old values) and bumps the claim row's `version` and the owner's `version`. A no-op writes no audit event and no history.
   - **Policy:** editor, `confirmation`, `share` (§4.2: "Change verification or claim type": AI preview). Distribution upgrades ride on the same command, so for AI they are behind confirmation too, which is the conservative side.
   - **UI:** for manual users the change applies on click, with no extra confirmation (UI_DESIGN §3c). The dispute reason dialog is the only form.
4. **Reconfirm: `graph.reconfirm_claim`.**
   - It sets `last_confirmed_at = now()` and bumps versions like decision 3, audited as `last_confirmed_at`. It writes no history row; the audit event is the record.
   - **Policy:** editor, `confirmation` (it asserts the claim still holds, so it is never inferred), `share`.
   - Staleness ("needs reconfirmation", the `↻ Reconfirm` mark) is deferred (M3.2).
5. **Evidence (E01).**
   - **Tables (0019).** `evidence`:
     - `source_type` is `note | document_ref | meeting_record | link`;
     - `title` (at most 300), `body` (at most 20 000, multi-line) and `reference` (at most 2000), with at least one of the three present (`evidence_empty`);
     - `observed_on date` (optional), `distribution`, `origin` and `version`;
     - `created_by` is the author. There is no separate `author_user_id`; when AI acts for the user, the user is the author.

     `evidence_link` has `evidence_id` plus the arcs `node_id`, `relationship_id` and `property_value_id`.
   - **Attach.** `graph.attach_evidence` creates one evidence item and one link in one transaction.
     - The target must be current: decision 3's `claim_not_current` / `node_archived` / `relationship_archived`.
     - It takes `FOR KEY SHARE` on the owning node rows (the node; the property value's node; both endpoints of a relationship, in ID order) before inserting. A concurrent node delete therefore either sees the link in its fingerprint or runs after the attach has failed.
     - It does not bump the target's version, so attaching never conflicts with an edit.
     - Audit: `target_ids = [claim id, evidence id, link id]`, `field_keys = ["evidence"]`.
     - **Policy:** editor, `direct_eligible`, `share` (§4.2 lists evidence among add/fill actions; M2 taint rules stage it whenever the turn read free text).
   - **Distribution default:** the target's effective distribution at attach time, floored by the context (decision 8). A user may choose `standard` explicitly, because evidence only ever raises the target.
   - **Reads:**
     - `GET …/nodes/{id}/evidence` returns the node's links plus those on its property values of every lifecycle, each with `target.lifecycle`, so evidence on a previous value stays visible.
     - `GET …/relationships/{id}/evidence` returns the relationship's links.
     - Both are newest first, at most 200 items, with `truncated`.
   - **Deletion.** `octopus_delete_node` and `octopus_delete_relationship` are replaced in 0019 (`CREATE OR REPLACE`, the 0013 security properties restated).
     - They collect the evidence IDs linked to everything they delete, let the links cascade, then delete the collected evidence items that have no remaining link (§5.9: "evidence … deleted with it").
     - `node_impact` lists that evidence (at most 100) with the real `evidence_count`. The fingerprint also covers the sorted evidence link IDs, so evidence attached after the preview is `preview_stale`.
     - A relationship delete keeps its `confirm: true` contract, and its dialog states the evidence count.
   - **Deferred (M1.12):** detach, edit and delete of evidence. Removing or editing Internal Only evidence lowers or launders the effective classification, so it belongs with the governed downgrade path. Until then a wrong attachment is corrected by deleting its claim (error correction).
   - **Deferred (M3.0):** linking one existing evidence item to several claims (capture), and `span_start`/`span_end`.
   - **Deferred (M1.10):** full-text search over evidence (`body_tsv`).
6. **Effective classification (SEC04), one function.**
   - `effective_distribution(session, ws, refs) -> dict[ClaimRef, Effective]` in `graph/classification.py` is the only implementation.
     - Every read that returns a `ClaimOut` calls it, through `claim_outs`.
     - The M2 AI read tools (`distribution` = effective, `distribution_max`) and M4 egress will call it too.
     - It replaces the DATA_MODEL §12 per-kind SQL views, giving one source of truth and one test table.
     - It lives in `graph` because no `egress` module exists yet; M4 imports it.
   - **Rules** (`internal_only` wins; `ev(x)` = the most restrictive linked evidence):
     - node base = max(record, node type default, `ev(node)`);
     - node = max(node base, the node base of every **display-slot participant** of an association node, through participant relationships of any lifecycle);
     - property value = max(record, property definition default, `ev(value)`, owning node);
     - relationship = max(record, relationship type default, `ev(relationship)`, source node, target node, context node).
   - **Reasons:** `Effective.reasons` lists every contributing source that is Internal Only: `record`, `type_default`, `evidence`, `owner`, `endpoint`, `context` or `participant`. It is empty when the result is `standard`. A ref that is foreign or missing is absent from the result, and callers must never emit an absent ref.
   - **Containers fold upward only.** A node is not raised by its values or relationships; the container rule of DATA_MODEL §12 is folded into the contained element. Aliases are part of their node (M1.3 carry).
   - **Derived-name recompute (M1.4 carry)** is replaced by this read-time participant rule, so it can never go stale. Cost: an association with an Internal Only participant is Internal Only at egress even when its name was typed by hand.
7. **Record distribution on relationships and values (M1.3/M1.4 carries).**
   - `graph.create_relationship` takes `distribution` (`null` = type default; below it is `distribution_below_default`).
   - Relationships and property values are upgraded through `graph.update_claim`. Nodes keep their existing `update_node` path too. Both paths share one downgrade refusal (`DOWNGRADE_DETAIL`, 403).
   - The Connect dialog gets no distribution control in M1.6; users mark a relationship from its claim detail.
8. **Anti-laundering defaults.**
   - `WorkspaceContext` gains `derived_from: Distribution = "standard"`. It is set only by server code: the M1.8 Change Set `source_distribution` and the M2 turn's distribution ledger. Requests never set it.
   - `floor_distribution(requested, *, type_default, derived_from, loc)` is the single rule for every new row:
     - create node, create relationship, every inserted property-value row and attach evidence;
     - an explicit value below `derived_from` gives 422 `distribution_below_source` at `loc`;
     - below the type default stays `distribution_below_default`.
     - DATA_MODEL §12's "user-supplied lower value raises a confirmation" is deferred to M1.8, the first place a user reviews derived content.
   - **A superseding value** gets at least its predecessor's effective record classification, max(record, `ev(predecessor)`). Re-entering the same value can therefore never shed Internal Only evidence.
   - **A value re-entered after a clear** is floored the same way by the most recent archived or superseded row of that property on that node (record joined with its evidence).
   - **Accepted risk (carried to M1.12):** a generic hard delete and re-create of a node or relationship cannot be floored this way (nothing links the new record to the deleted one).
9. **Supersede history (G12).**
   - **Property values** keep CP2 row supersede (`superseded_by_id`), as D5 says.
   - **Nodes and relationships keep their stable IDs:** a content edit is made in place and writes a `claim_history` snapshot. This deviates from D5 for these two kinds. A new relationship row per edit would re-point evidence, participants, URLs, canvas selection and path state, against CLAUDE.md's stable IDs.
   - **Snapshot writers:**
     - `update_node` when `display_name` changes;
     - `update_relationship` for `validity` and `context_node_id`;
     - `end_relationship`.
   - **`change` value:**
     - `superseded` when the prior state had evidence links or a known validity bound (G12);
     - otherwise `corrected`;
     - `ended` for an end.

     The server decides; there is no user mode switch.
   - **Reads:**
     - `GET …/nodes/{id}/history` merges the node's and its values' `claim_history` rows with the node's superseded rows (successor = `superseded_by_id`) and archived property-value rows (`cleared`);
     - `GET …/relationships/{id}/history` returns the relationship's rows;
     - both are newest first, at most 200, with `truncated`, readable by every member (SEC08).
   - **Personal data:** `claim_history.prior` and `note` may hold personal data. They cascade with their claim, and redaction is M3.4. No feature depends on them after deletion (§5.4).
   - **Deferred:** "keep both" and several values over time (M3.2); undo through `claim_history` (M1.11); history of aliases, which are not claims.
10. **Assessments: the M1.6 minimum.**
    - **In M1.6:** `assessment_not_allowed` on every claim input (create node, create relationship, `update_claim`); the claim-type picker never offers Assessment ("Assessments are recorded separately and are not available here."); and the "write as if the person will read it" guidance in the evidence form (§9).
    - **Deferred (M3.3, C06):** the `assessment` table, dimensions, the evidence arc to assessments, and the workspace enablement flag (manual, admin-only governance setting, disabled by default, with an approval reference for `real` workspaces). No M1.6 criterion needs them, and a governance flag with nothing behind it would add surface without protection.
    - No AI tool for assessments exists or is added.
11. **Filters (G09).**
    - `GET …/nodes` takes `claim_type`, `verification`, `origin` and `distribution` (record value), each a single value, with 422 on an unknown value. The Entities page gets one select per dimension. Lifecycle is already `include_archived`.
    - **Deferred (M1.10, contributes to G09):** claim filters on relationships, values, the graph and perspectives, and filtering by effective distribution.
12. **UI.**
    - `ClaimMarks` (compact, UI_DESIGN §1.3) shows on Entities rows, the entity header, property rows and relationship rows.
    - `ClaimDetail` (full, opened with `[i]` "Claim details for <label>") shows the five dimensions, provenance, the effective-classification sentence, the claim's evidence and the actions.
    - The entity page gains **Evidence** and **History** sections. The graph node and relationship inspectors embed `ClaimDetail`, and the relationship inspector gets the Internal Only tag (M1.5 carry).
    - **Deferred:** canvas claim glyphs and their legend entry (M1.10, with claim filters); the `Pending` tag (M1.8: nothing is pending before Change Sets); staleness marks (M3.2); confidence (M3.3, for assumptions and assessments).
13. **Policies and the role matrix.** New rows, transcribed from §4.2; the PO must review them:
    - `graph.update_claim`: editor, `confirmation`;
    - `graph.reconfirm_claim`: editor, `confirmation`;
    - `graph.attach_evidence`: editor, `direct_eligible`.

    The rows for `graph.create_node` and `graph.create_relationship` are unchanged.
14. **Carried to M2 (AI-readiness).** Append these to the M2 carry list in `.superpowers/sdd/m1-run.md`:
    - an AI-origin create with `verification ≠ unverified` or a non-default `claim_type` is never direct (it is staged);
    - an `attach_evidence` whose text came from a tainted turn is staged;
    - AI outputs take `distribution_max` from `effective_distribution`;
    - the `update_claim` AI tool schema omits `distribution` values below the current one;
    - `WorkspaceContext.derived_from` is set from the turn's distribution ledger.

## Review Focus

1. **Laundering by re-entering a value.** Internal Only evidence sits on a standard value. The user re-saves the same value with a new validity (supersede). The successor must stay `internal_only`, and the old row keeps the evidence. → Task 3 `test_supersede_keeps_evidence_classification`.
2. **Evidence attached between the delete preview and the confirm.** The delete must answer `preview_stale` and delete nothing; after a fresh preview it deletes the node, the link and the orphaned evidence item. → Task 2 `test_delete_preview_stale_after_attach`, `test_delete_removes_orphan_evidence_only`.
3. **A claim edited from a page that is already stale.** Someone else superseded the value. `update_claim` with the old node version is 409 `version_conflict`; with the fresh version but the old value ID it is 422 `claim_not_current`. Nothing changes. → Task 1 `test_update_claim_on_stale_or_superseded_value`.
4. **A foreign workspace's IDs through the generic routes.** `/claims/{kind}/{id}` (PATCH and reconfirm), `POST /evidence` with a foreign target, and the evidence and history reads all return 404, identical to a random UUID. → Task 1 `test_claim_routes_hide_foreign_ids`, Task 2 `test_evidence_routes_hide_foreign_ids`, Task 4 `test_history_routes_hide_foreign_ids`.
5. **Markup in evidence and in history values.** An evidence body `<img src=x onerror=alert(1)>` and a `javascript:` reference render as literal text, with no link. → Task 2 vitest `evidence renders text and only http links`.

---

### Task 1: Claim dimensions on every claim kind, claim changes, reconfirm and filters (G09, G12 reconfirm)

**Files:**
- Create: `apps/api/migrations/versions/0018_m1_6_claims.py`, `apps/api/octopus/modules/graph/claims.py`, `apps/web/src/features/claims/{api.ts,labels.ts,ClaimMarks.tsx,ClaimDetail.tsx,DisputeDialog.tsx,ClaimTypeDialog.tsx}`
- Modify:
  - `apps/api/octopus/modules/graph/{schemas.py,queries.py,commands.py,api.py,models.py}`, `apps/api/octopus/modules/commands/policy.py`, `apps/api/tests/fixtures/role_matrix.yaml`, `apps/api/tests/test_role_matrix.py` (request table), `apps/api/tests/helpers.py` and `apps/api/tests/test_rls.py` (`TENANT_TABLES` += `claim_history`);
  - `apps/web/src/features/entities/{EntitiesPage.tsx,EntityPage.tsx,api.ts}`, `apps/web/src/features/relationships/RelationshipsSection.tsx`, `apps/web/src/features/graph/{GraphInspector.tsx,RelationshipInspector.tsx}`.
- Test: `apps/api/tests/test_claims.py`, `apps/api/tests/test_migration_0018.py`, `apps/web/src/features/claims/{ClaimMarks.test.tsx,ClaimDetail.test.tsx}`, `apps/web/src/features/entities/EntitiesPage.test.tsx`

**Interfaces:**
- Produces columns `last_confirmed_at timestamptz` on `node`, `relationship` and `property_value`, and the table `claim_history`:
  - columns: `workspace_id`, `id`, the arcs `node_id` / `relationship_id` / `property_value_id` (composite FKs, `ON DELETE CASCADE`, `CHECK num_nonnulls = 1`), `change text CHECK IN ('superseded','corrected','cleared','ended','dimension_change')`, `field_keys text[] NOT NULL`, `prior jsonb NOT NULL`, `note text CHECK (char_length(note) <= 1000)`, `target_version int NOT NULL`, `created_by` (user_account), `created_at`;
  - indexes `(workspace_id, <arc>, created_at DESC)` per arc;
  - `octopus_app` gets SELECT and INSERT only (append-only).
- Produces in `graph/claims.py`:
  - `ClaimKind = Literal["node","relationship","property_value"]`, `ClaimType = Literal["fact","observation","assessment","assumption","proposal"]`, `Verification = Literal["unverified","verified","disputed"]`, `Origin = Literal["manual","import","ai_extracted","ai_inferred"]`, `HistoryChange = Literal["superseded","corrected","cleared","ended","dimension_change"]`;
  - `class ClaimRef(BaseModel)` (frozen, hashable): `kind: ClaimKind`, `id: UUID`;
  - `Note = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000), NoControlMultiline]`;
  - `def check_claim_type(value: str, loc: list[str | int]) -> None`, which raises `ValidationFailed(code="assessment_not_allowed")` with the message "Assessments are recorded through the governed assessment feature, not as a claim type.";
  - `@dataclass class LockedClaim`: `ref`, `table: str`, `row: dict[str, Any]`, `owner_table: Literal["node","relationship"]`, `owner_id: UUID`;
  - `async def load_current_claim(session, ws: UUID, ref: ClaimRef) -> LockedClaim` takes no lock and checks no version. It raises `NotFound` for missing or foreign IDs and the decision 3 currency errors (`claim_not_current`, `node_archived`, `relationship_archived`);
  - `async def lock_claim(session, ws: UUID, ref: ClaimRef, expected_version: int) -> LockedClaim` locks the owner `FOR UPDATE`, checks its version (`VersionConflict(current_version=…)`), locks the claim row, then applies `load_current_claim`'s checks;
  - `async def bump_versions(session, ws: UUID, claim: LockedClaim, uid: UUID) -> int` returns the new owner version;
  - `async def record_history(session, ws: UUID, uid: UUID, ref: ClaimRef, *, change: HistoryChange, prior: dict[str, Any], field_keys: list[str], target_version: int, note: str | None = None) -> None`;
  - `async def claim_outs(session, ws: UUID, refs: Sequence[ClaimRef]) -> dict[ClaimRef, ClaimOut]` runs one query per kind present and joins `user_account` for `asserted_by_name`. It is the only builder of `ClaimOut`; existing reads switch to it;
  - commands `UpdateClaim` (`name = "graph.update_claim"`; `target: ClaimRef`, `expected_version: int`, `claim_type: ClaimType | None = None`, `verification: Verification | None = None`, `note: Note | None = None`) and `ReconfirmClaim` (`name = "graph.reconfirm_claim"`; `target`, `expected_version`), with `handle_update_claim` and `handle_reconfirm_claim` both returning `CommandResult(value=ClaimChangeOut)`.
- Produces in `graph/schemas.py`:
  - `ClaimIn(_In)`: `claim_type: ClaimType = "fact"`, `verification: Verification = "unverified"`;
  - `ClaimOut` gains `last_confirmed_at: datetime | None` and `asserted_by_name: str`, and its enums are typed with the Literals above;
  - `PropertyValueOut.claim: ClaimOut`, `NodeSummary.claim: ClaimOut`, `NodeRelationshipOut.claim: ClaimOut`;
  - `UpdateClaimIn(_In)`: `claim_type`, `verification`, `note` (optional, at least one of the first two);
  - `ClaimChangeOut`: `claim: ClaimOut`, `owner_version: int`;
  - `CreateNodeIn.claim: ClaimIn | None = None`, `CreateRelationshipIn.claim: ClaimIn | None = None`, with the same fields on the commands.
- Produces routes:
  - `PATCH /api/v1/workspaces/{ws}/claims/{kind}/{claim_id}` (`If-Match`, CSRF) → `ClaimChangeOut`;
  - `POST …/claims/{kind}/{claim_id}/reconfirm` (`If-Match`, CSRF) → `ClaimChangeOut`;
  - `GET …/nodes` + `claim_type`, `verification`, `origin`, `distribution` query params.
- Produces in web `features/claims`:
  - `labels.ts`: `CLAIM_TYPE_LABEL`, `VERIFICATION_LABEL`, `ORIGIN_LABEL`, `LIFECYCLE_LABEL`, `DISTRIBUTION_LABEL` (for example `proposal: "Proposal"`, `ai_extracted: "AI extracted"`, `internal_only: "Internal only"`);
  - `ClaimMarks({claim, density: "compact"})`;
  - `ClaimDetail({claimRef, claim, ownerVersion, label, canEdit})`, which later tasks extend with `evidence` and `history` slots;
  - `api.ts`: `useUpdateClaim()`, `useReconfirmClaim()`, which invalidate the node, relationship and node-list queries.

- [ ] **Step 1: Write the failing API tests** in `test_claims.py`:
  - `test_claim_shape_on_every_kind`: `GET` node, relationship and node-relationships, and the `with_properties` list item, each carry `claim` with `claim_type == "fact"`, `verification == "unverified"`, `origin == "manual"`, `lifecycle == "active"`, `last_confirmed_at is None` and `asserted_by_name` equal to the creator's display name. `PropertyValueOut.claim` is present for every value.
  - `test_create_with_claim`: `POST /nodes` with `claim: {"claim_type": "proposal"}` and `POST /relationships` with `claim: {"claim_type": "assumption", "verification": "verified"}` round-trip.
  - `test_assessment_rejected_everywhere`:
    - create node, create relationship and `PATCH /claims/property_value/{id}`, each with `claim_type: "assessment"`, give 422 `assessment_not_allowed` (loc ending in `"claim_type"`);
    - no row changed and no audit row was written;
    - a direct owner-role insert of `claim_type='assessment'` into `relationship` fails on the CHECK.
  - `test_update_claim_each_kind`. For node, relationship and property value:
    - `PATCH` with `verification: "verified"` and the owner's `If-Match` gives 200, `claim.verification == "verified"` and `owner_version == old + 1`;
    - the audit row has `command == "graph.update_claim"`, `field_keys == ["verification"]` and `target_ids == [claim id]`;
    - one `claim_history` row has `change == "dimension_change"` and `prior == {"verification": "unverified"}`.
  - `test_dispute_requires_note`:
    - `verification: "disputed"` without `note` gives 422 `note_required` at `["body","note"]`;
    - with `note: "Org chart of Dec 2026 says otherwise"` it gives 200, the history row's `note` equals that text, and the audit `field_keys == ["note","verification"]` (sorted) and no audit column contains the note text.
  - `test_update_claim_noop_writes_nothing`: setting the current values gives 200 with an unchanged `owner_version`, no audit and no history.
  - `test_update_claim_on_stale_or_superseded_value` (Review Focus 3): a stale `If-Match` gives 409 `version_conflict`; a superseded value ID with the fresh version gives 422 `claim_not_current`; the claim is unchanged.
  - `test_update_claim_archived_targets`: an archived node gives `node_archived`; an archived relationship gives `relationship_archived`.
  - `test_reconfirm`: `POST …/reconfirm` sets `last_confirmed_at` (not null, within the test's time window) and bumps `owner_version`; the audit `field_keys == ["last_confirmed_at"]`; no history row is written.
  - `test_superseding_value_keeps_claim_type_resets_verification`: a value set to `proposal` + `verified` and then changed gives a new value with `claim_type == "proposal"` and `verification == "unverified"`.
  - `test_node_list_claim_filters`: `?verification=disputed` returns only the disputed node; `?claim_type=proposal`, `?origin=manual` and `?distribution=internal_only` filter likewise; `?verification=bogus` is 422.
  - `test_viewer_cannot_change_claims`: a viewer's `PATCH` and reconfirm are 403; the viewer's `GET` still shows `claim`.
  - `test_claim_routes_hide_foreign_ids` (Review Focus 4): workspace B's node, relationship and property-value IDs through PATCH and reconfirm from workspace A give 404, with a body equal to the one for `uuid4()`; an unknown `kind` in the path is 422.
  - In `test_migration_0018.py`: upgrade from 0017 with seeded rows keeps them, with `last_confirmed_at` null; `claim_history` forces RLS and `octopus_app` lacks UPDATE and DELETE on it; downgrade, then upgrade again.
  - Role matrix: rows for `graph.update_claim` and `graph.reconfirm_claim` (editor, `ai: confirmation`).
- [ ] **Step 2: Run them.** Run `uv --directory apps/api run pytest tests/test_claims.py tests/test_migration_0018.py tests/test_role_matrix.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Migration 0018 in the 0017 style. The docstring states that it is additive and that the downgrade drops `claim_history` (history lost; claims kept) and the columns.
  - `claims.py` per Interfaces. `lock_claim` locks in owner-then-claim order, the same order as `update_node`.
  - `claim_outs` replaces the inline `ClaimOut(...)` construction in `queries.py`.
  - The node-list filters are AND-ed into the existing query, using the `node_lifecycle_idx`-style workspace prefix.
  - `check_claim_type` is called in `handle_create_node`, `handle_create_relationship` and `handle_update_claim`.
  - The superseding-value insert copies `claim_type`.
  - Add the policy rows and the matrix rows with the "PO must review" comment.
- [ ] **Step 4: Write the failing vitest cases:**
  - `ClaimMarks.test.tsx`:
    - fact + unverified + standard renders nothing;
    - `observation` renders "◔ Obs", `assumption` "◇ Assumption" and `proposal` "◈ Proposal";
    - `verified` renders "✓ Verified" and `disputed` "⚠ Disputed";
    - `ai_extracted` renders "✦ AI";
    - each mark's accessible name is the full label (for example "Claim type: Proposal").
  - `ClaimDetail.test.tsx`:
    - **Fields:** labelled values for Claim type, Origin, Verification, Lifecycle and Distribution, then "Recorded by <name> on <date>" and "Last confirmed: Never".
    - **Editor actions:**
      - Verify sends `PATCH …/claims/property_value/<id>` with `{verification: "verified"}` and `If-Match: "<node version>"`;
      - Dispute… opens a dialog whose Save stays disabled until Reason is filled, then sends `{verification: "disputed", note}`;
      - Change claim type… lists Fact, Observation, Assumption and Proposal with one-line descriptions from §5.3, plus the note "Assessments are recorded separately and are not available here.", and no Assessment option;
      - Reconfirm posts to `…/reconfirm`.
    - **Viewer:** every field is visible and there are no action buttons.
    - **Errors:** a 409 shows "This changed since you opened it. Reload to see the latest." and a 422 `claim_not_current` shows "This value was replaced. Reload to see the current value."
  - `EntitiesPage.test.tsx` `filters by claim dimensions`: the selects "Claim type", "Verification", "Origin" and "Distribution" add the matching query params, and rows show ClaimMarks in the Status column.
- [ ] **Step 5: Implement the UI.**
  - `ClaimMarks` and `ClaimDetail` with the existing shadcn components. `ClaimDetail` is a disclosure region under its row, toggled by an `[i]` button named "Claim details for <label>", with `aria-expanded`.
  - Wire them in:
    - `EntityPage`: a header `[i]` for the node claim, and one per property row (hidden when the value is unknown: an unknown value has no claim);
    - `RelationshipsSection`: one per row;
    - `GraphInspector`: the node;
    - `RelationshipInspector`: the relationship.
  - Version handling: property-value claims send the node version; relationship claims send the relationship version.
- [ ] **Step 6: Run** the full API suite, `make lint typecheck`, `make openapi && pnpm --dir apps/web gen:api`, and `pnpm --dir apps/web test src/features/claims src/features/entities src/features/relationships src/features/graph && pnpm --dir apps/web lint && pnpm --dir apps/web typecheck`. Expected: all pass.
- [ ] **Step 7: Commit** `feat(graph): claim dimensions on every claim kind, update_claim, reconfirm, claim filters`.

### Task 2: Evidence on nodes, relationships and property values (E01)

**Files:**
- Create: `apps/api/migrations/versions/0019_m1_6_evidence.py`, `apps/api/octopus/modules/graph/evidence.py`, `apps/web/src/features/claims/{EvidenceList.tsx,AttachEvidenceDialog.tsx}`
- Modify:
  - `apps/api/octopus/modules/graph/{claims.py,schemas.py,queries.py,commands.py,api.py}`, `apps/api/octopus/modules/commands/policy.py`, `apps/api/tests/fixtures/role_matrix.yaml`, `apps/api/tests/test_role_matrix.py`, `apps/api/tests/helpers.py` and `apps/api/tests/test_rls.py` (`TENANT_TABLES` += `evidence`, `evidence_link`);
  - `apps/web/src/features/claims/{api.ts,ClaimDetail.tsx}`, `apps/web/src/features/entities/{EntityPage.tsx,DeleteEntityDialog.tsx}`, `apps/web/src/features/relationships/DeleteRelationshipDialog.tsx`.
- Test: `apps/api/tests/test_evidence.py`, `apps/api/tests/test_migration_0019.py`, `apps/api/tests/test_node_archive_delete.py` (keep the `evidence_count == 0` assertion; adapt `impact_fingerprint` callers to the new signature), `apps/web/src/features/claims/EvidenceList.test.tsx`, `apps/web/src/features/entities/EntityPage.test.tsx`

**Interfaces:**
- Consumes `ClaimRef`, `load_current_claim` and `claim_outs` (Task 1).
- Produces the tables `evidence` and `evidence_link` per decision 5:
  - indexes `(workspace_id, evidence_id)` and `(workspace_id, <arc>)` per arc;
  - `octopus_app` gets SELECT and INSERT only;
  - `octopus_delete_node(uuid) RETURNS uuid[]` and `octopus_delete_relationship(uuid) RETURNS boolean` are replaced with orphan-evidence cleanup, and the downgrade restores the 0013 and 0016 bodies verbatim before dropping the tables.
- Produces in `graph/evidence.py`:
  - `SourceType = Literal["note","document_ref","meeting_record","link"]`;
  - `class AttachEvidence(Command)`: `name = "graph.attach_evidence"`, `target: ClaimRef`, `source_type: SourceType`, `title: str | None`, `body: str | None`, `reference: str | None`, `observed_on: date | None`, `distribution: Distribution | None = None`;
  - `handle_attach_evidence -> CommandResult(value=EvidenceOut)`;
  - `async def lock_owner_nodes(session, ws: UUID, ref: ClaimRef) -> None` (`FOR KEY SHARE`, ID order);
  - `async def list_evidence(ctx: WorkspaceContext, owner: ClaimRef) -> EvidenceList` (owner kind `node` or `relationship`; 404 for missing or foreign IDs);
  - `async def evidence_counts(session, ws: UUID, refs: Sequence[ClaimRef]) -> dict[ClaimRef, int]`.
- Produces in `schemas.py`:
  - `AttachEvidenceIn(_In)` with the command's fields; `title` is single-line (at most 300), `body` multi-line (at most 20 000) and `reference` single-line (at most 2000);
  - `EvidenceTarget`: `kind`, `id`, `property_key: str | None`, `lifecycle: str`;
  - `UserRef`: `id`, `display_name`;
  - `EvidenceOut`: `id`, `link_id`, `target: EvidenceTarget`, `source_type`, `title`, `body`, `reference`, `observed_on`, `distribution`, `author: UserRef`, `created_at`, `version`;
  - `EvidenceList`: `items: list[EvidenceOut]`, `truncated: bool`;
  - `EvidenceSummary`: `id`, `source_type`, `title: str | None`, `target: EvidenceTarget`;
  - `ClaimOut.evidence_count: int`;
  - `NodeImpact.evidence: list[EvidenceSummary]` (at most 100), with `evidence_count` now real.
- Produces `impact_fingerprint(node_id: UUID, node_version: int, rels: list[tuple[UUID, int]], evidence_link_ids: list[UUID]) -> str`, with the link IDs sorted and appended as lines.
- Produces routes: `POST …/evidence` (201, CSRF) → `EvidenceOut`; `GET …/nodes/{id}/evidence` and `GET …/relationships/{id}/evidence` → `EvidenceList`.
- Produces in web: `EvidenceList({items})`, `AttachEvidenceDialog({target, targetLabel, defaultDistribution})`, and `useEvidence(owner)` / `useAttachEvidence()` in `claims/api.ts`. `ClaimDetail` shows the claim's evidence (filtered by `target.id`) and an "Attach evidence…" action.

- [ ] **Step 1: Write the failing API tests** in `test_evidence.py`:
  - `test_attach_to_each_kind`. For node, relationship and property value:
    - `POST /evidence` with `source_type: "meeting_record"`, `title: "Steering committee 3"`, `observed_on: "2026-11-20"` gives 201;
    - `author.display_name` is the editor's name;
    - the list endpoint of the owner returns it with the right `target` (`property_key` set for a value);
    - `claim.evidence_count == 1` on the owner read;
    - the owner's `version` is unchanged;
    - the audit row has `field_keys == ["evidence"]`, `target_ids == [claim, evidence, link]` and no text.
  - `test_evidence_validation`:
    - title, body and reference all absent gives 422 `evidence_empty`;
    - `source_type: "rumour"` gives 422;
    - a control character in `title` gives `invalid_characters`;
    - a body of 20 001 characters gives 422;
    - a superseded value gives `claim_not_current`; an archived node gives `node_archived`.
  - `test_evidence_on_previous_value_stays_listed`: after the value is superseded, `GET /nodes/{id}/evidence` still lists the item, with `target.lifecycle == "superseded"`.
  - `test_evidence_distribution_default`: on an `internal_only` node, omitted `distribution` gives `internal_only`; on a standard node it gives `standard`; an explicit `standard` on the internal node is accepted.
  - `test_delete_preview_stale_after_attach` (Review Focus 2): take the impact preview; attach evidence to a property value of the node; `POST /nodes/{id}/delete` with the old fingerprint gives 409 `preview_stale` and nothing is deleted. A fresh preview has `evidence_count == 1` and lists the item; deleting with it gives 200.
  - `test_delete_removes_orphan_evidence_only`:
    - deleting a node removes its links and the evidence attached only to it;
    - an evidence row that an owner-role insert also links to another node survives;
    - deleting a relationship removes its own evidence;
    - a viewer calling `octopus_delete_node` directly still gets `insufficient_privilege` (0013 property kept).
  - `test_evidence_routes_hide_foreign_ids` (Review Focus 4): a target in workspace B gives 404 on `POST /evidence`; `GET` evidence for B's node or relationship from A gives 404; both bodies equal the `uuid4()` ones.
  - `test_viewer_reads_but_cannot_attach`: GET is 200 and POST is 403.
  - In `test_migration_0019.py`:
    - `evidence` and `evidence_link` force RLS;
    - `octopus_app` lacks UPDATE and DELETE on them;
    - both functions keep `SECURITY DEFINER`, the pinned `search_path` and EXECUTE for `octopus_app` only;
    - downgrade restores the 0013/0016 function bodies, then upgrade again.
  - Role matrix row: `graph.attach_evidence` (editor, `ai: direct_eligible`).
- [ ] **Step 2: Run them.** Run `uv --directory apps/api run pytest tests/test_evidence.py tests/test_migration_0019.py tests/test_node_archive_delete.py tests/test_role_matrix.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Migration 0019. In each function body, collect `ev uuid[]` before the deletes, then add after them: `DELETE FROM public.evidence e WHERE e.workspace_id = ws AND e.id = ANY(ev) AND NOT EXISTS (SELECT 1 FROM public.evidence_link l WHERE l.workspace_id = ws AND l.evidence_id = e.id)`.
  - `evidence.py` per Interfaces. The distribution default reads the target's record and type default for now; Task 3 swaps in `effective_distribution` and `floor_distribution`.
  - `claim_outs` gets `evidence_count` from `evidence_counts`.
  - `fetch_node_impact` collects the link IDs on the node, its values and its incident relationships, and the delete command recomputes the same fingerprint under the node lock.
- [ ] **Step 4: Write the failing vitest cases:**
  - `EvidenceList.test.tsx`:
    - `evidence renders text and only http links` (Review Focus 5): a body `<img src=x onerror=alert(1)>` appears as literal text with no `img` element; `reference: "javascript:alert(1)"` is plain text; `https://example.test/doc` is an `<a>` with `rel="noopener noreferrer"`.
    - Each item shows the source label (Note, Document reference, Meeting record, Link), the title, "Added by <name> on <date>", "Observed <date>" or "Observed date unknown", and `⊘ Internal only` when internal; "on a previous value" shows for superseded targets.
  - `EntityPage.test.tsx` `attach evidence from a property's claim detail`:
    - the dialog has Source (select), Title, Text (textarea), Reference, Observed on and an "Internal only" checkbox prefilled from the target;
    - the guidance "Write as if the person will read it. Don't record gossip, health, family, political, religious or union details, private life or personality judgments." is present;
    - Save is disabled while Title, Text and Reference are all empty;
    - the POST body targets `{kind: "property_value", id}`;
    - the Evidence section and the claim's count update.
  - `EntityPage.test.tsx` `delete dialog lists evidence`: "Evidence: 2 items, deleted with it" lists their titles; with none it reads "Evidence: none recorded".
  - The relationship delete dialog reads "Its 1 evidence item is deleted too." when `claim.evidence_count == 1`.
- [ ] **Step 5: Implement the UI.**
  - `EvidenceList` and `AttachEvidenceDialog`.
  - On the entity page, an **Evidence** section ("Evidence (N)") lists `useEvidence({kind:"node", id})` with the target label (entity name or property label).
  - `ClaimDetail` shows the claim's own items and "Attach evidence…" for editors. The relationship inspector's `ClaimDetail` uses the relationship list.
  - The delete dialogs show the evidence lines.
- [ ] **Step 6: Run** the full API suite, `make lint typecheck`, `make openapi && pnpm --dir apps/web gen:api`, and `pnpm --dir apps/web test src/features/claims src/features/entities src/features/relationships && pnpm --dir apps/web lint && pnpm --dir apps/web typecheck`. Expected: all pass.
- [ ] **Step 7: Commit** `feat(graph): evidence on nodes, relationships and property values`.

### Task 3: Effective classification, record distribution and anti-laundering (SEC04)

**Files:**
- Create: `apps/api/octopus/modules/graph/classification.py`
- Modify:
  - `apps/api/octopus/modules/commands/bus.py` (`WorkspaceContext.derived_from`), `apps/api/octopus/modules/graph/{claims.py,evidence.py,commands.py,schemas.py,api.py}`;
  - `apps/web/src/components/InternalOnlyTag.tsx`, `apps/web/src/features/claims/{ClaimMarks.tsx,ClaimDetail.tsx,labels.ts}`, `apps/web/src/features/entities/EntityPage.tsx`, `apps/web/src/features/graph/RelationshipInspector.tsx`.
- Test: `apps/api/tests/test_classification.py`, `apps/api/tests/test_node_distribution_table.py` (extend), `apps/web/src/features/claims/ClaimDetail.test.tsx`, `apps/web/src/features/graph/GraphPage.test.tsx`

**Interfaces:**
- Consumes `ClaimRef`, `claim_outs`, `UpdateClaim` (Task 1); `evidence_link` (Task 2).
- Produces in `graph/classification.py`:
  - reuses `schemas.Distribution` (`Literal["standard","internal_only"]`);
  - `EffectiveReason = Literal["record","type_default","evidence","owner","endpoint","context","participant"]`;
  - `@dataclass(frozen=True) class Effective`: `distribution: Distribution`, `reasons: tuple[EffectiveReason, ...]`;
  - `async def effective_distribution(session: AsyncSession, ws: UUID, refs: Iterable[ClaimRef]) -> dict[ClaimRef, Effective]` (decision 6). It is batched: one node query covering the requested nodes, every value owner, every relationship endpoint and context, and their slot participants; then one value query and one relationship query;
  - `def max_distribution(values: Iterable[Distribution]) -> Distribution`;
  - `def floor_distribution(requested: Distribution | None, *, type_default: Distribution, derived_from: Distribution, loc: list[str | int]) -> Distribution` (decision 8).
- Produces `WorkspaceContext.derived_from: Distribution = "standard"`, with a docstring saying it is server-set only (Change Sets, the AI runtime).
- Produces `ClaimOut.effective_distribution: Distribution` and `ClaimOut.effective_reasons: list[EffectiveReason]`, filled by `claim_outs`.
- Produces `UpdateClaim.distribution` / `UpdateClaimIn.distribution: Distribution | None` (upgrade only; a downgrade is 403 with `DOWNGRADE_DETAIL`), and `CreateRelationshipIn.distribution` / `CreateRelationship.distribution: Distribution | None`.
- Produces in web:
  - `InternalOnlyTag({reasons?: EffectiveReason[]})` renders "Internal only (from evidence)", joining several reasons with ", ". Reason copy: `evidence` "from evidence", `type_default` "from the type default", `owner` "from the entity", `endpoint` "from a connected entity", `context` "from its context", `participant` "from a participant". The suffix is omitted when `record` is the only reason.
  - `ClaimMarks` and the headers use `effective_distribution`.

- [x] **Step 1: Write the failing API tests** in `test_classification.py`:
  - `test_effective_classification_cases`, parametrized and calling `effective_distribution` directly inside a member session:
    | Case | Setup | Ref | Expected |
    |---|---|---|---|
    | plain | all standard | node | `standard`, `()` |
    | type default | node type default `internal_only` | node | `internal_only`, `("type_default",)` (plus `record`, since create stamps it) |
    | evidence on value | standard value + internal evidence | value / its node | `internal_only` `("evidence",)` / node `standard` |
    | owner | value on an `internal_only` node | value | `internal_only` incl. `"owner"` |
    | endpoint | relationship to an internal node | relationship | incl. `"endpoint"` |
    | context | context node internal | relationship | incl. `"context"` |
    | evidence on relationship | internal evidence on the relationship | relationship / both endpoints | `internal_only` / endpoints `standard` |
    | participant | association named by hand, slot-1 participant internal, participant relationship archived | association node | `internal_only` incl. `"participant"` |
    | foreign | workspace B's node | — | absent from the result |
  - `test_claim_out_carries_effective`: `GET` on a node, a value (via the node), a relationship and a node-relationships row shows `effective_distribution` and `effective_reasons` matching the table cases.
  - `test_relationship_record_distribution`:
    - create with `distribution: "internal_only"` gives it;
    - create with `standard` on an internal-default type gives `distribution_below_default`;
    - `PATCH /claims/relationship/{id}` with `distribution: "internal_only"` gives 200 and audit `["distribution"]`;
    - back to `standard` gives 403 `forbidden_action` for editor, admin, and an `origin="ai"` context calling the handler through `dispatch()`;
    - the row is unchanged afterwards.
  - `test_value_record_distribution_upgrade_only`: the same through `PATCH /claims/property_value/{id}`.
  - `test_supersede_keeps_evidence_classification` (Review Focus 1): a standard value with internal evidence; `PATCH /nodes/{id}` with the same value and a new `property_validity` gives a new row with record `distribution == "internal_only"`; the old row keeps the link.
  - `test_derived_from_floor`: with `ctx.derived_from = "internal_only"` (a test-built `WorkspaceContext` through `dispatch()`):
    - `graph.create_node`, `graph.create_relationship`, a new property value and `graph.attach_evidence` all store `internal_only`;
    - an explicit `distribution: "standard"` gives 422 `distribution_below_source` at `["distribution"]`.
  - `test_no_downgrade_path_for_ai`: every command that can change an existing record's distribution refuses `internal_only → standard` with 403 for `origin="ai"` and for an admin. These are `UpdateNode` and `UpdateClaim` on all three kinds. No `POLICY` key contains `downgrade`. Create commands are covered by `test_derived_from_floor`.
  - Extend `test_node_distribution_table.py`: list summaries carry `claim.effective_distribution`.
- [x] **Step 2: Run them.** Run `uv --directory apps/api run pytest tests/test_classification.py tests/test_node_distribution_table.py tests/test_claims.py tests/test_evidence.py -q`. Expected: FAIL.
- [x] **Step 3: Implement.**
  - `classification.py` per decision 6, using `GREATEST` over the `distribution` enum (its declared order makes `internal_only` the maximum) and collecting reasons in Python from the per-source columns.
  - `claim_outs` calls it once per request.
  - `floor_distribution` replaces the ad-hoc checks in `handle_create_node` (keeping the `distribution_below_default` code and loc), `_insert_value`, `_insert_relationship` and `handle_attach_evidence`.
  - `_apply`'s supersede floor becomes the predecessor's record joined with its evidence maximum.
  - `handle_update_claim` handles `distribution` with the existing `_RANK` and `DOWNGRADE_DETAIL`.
- [x] **Step 4: Write the failing vitest cases:**
  - `ClaimDetail.test.tsx`:
    - `effective classification sentence`: record `standard`, effective `internal_only`, reasons `["evidence"]` render "Distribution: Standard · Effective: Internal only (from evidence)";
    - "Mark Internal only" sends `{distribution: "internal_only"}`;
    - once the record is internal, the action is replaced by "Only an administrator can change this back to Standard."
  - `GraphPage.test.tsx` `relationship inspector shows the Internal only tag`: an effective `internal_only` relationship with reason `endpoint` shows "⊘ Internal only (from a connected entity)" with the standard tooltip "Visible to all workspace members. Excluded from exports, client handovers and templates."; a standard one shows no tag.
- [x] **Step 5: Implement the UI:** `InternalOnlyTag` reasons, `ClaimMarks` and the headers switched to effective, the `ClaimDetail` distribution row and action, and the `RelationshipInspector` tag beside the type tags.
- [x] **Step 6: Run** the full API suite, `make lint typecheck`, `make openapi && pnpm --dir apps/web gen:api`, and `pnpm --dir apps/web test && pnpm --dir apps/web lint && pnpm --dir apps/web typecheck`. Expected: all pass.
- [x] **Step 7: Commit** `feat(graph): effective classification, record distribution and anti-laundering`.

### Task 4: Supersede history for nodes, relationships and values (G12)

**Files:**
- Create: `apps/api/octopus/modules/graph/history.py`, `apps/web/src/features/claims/HistoryList.tsx`
- Modify: `apps/api/octopus/modules/graph/{commands.py,schemas.py,api.py}`, `apps/web/src/features/claims/{api.ts,ClaimDetail.tsx}`, `apps/web/src/features/entities/EntityPage.tsx`
- Test: `apps/api/tests/test_claim_history.py`, `apps/web/src/features/claims/HistoryList.test.tsx`

**Interfaces:**
- Consumes `record_history`, `ClaimRef`, `HistoryChange` (Task 1); `evidence_counts` (Task 2).
- Produces in `graph/history.py`:
  - `def change_kind(*, has_evidence: bool, validity: ValidityCols | None) -> Literal["superseded","corrected"]`, which returns `superseded` when evidence exists or either bound's status is `known`;
  - `async def claim_history(ctx: WorkspaceContext, owner: ClaimRef) -> ClaimHistory` (owner kind `node` or `relationship`; 404 for missing or foreign IDs; newest first; limit 200).
- Produces in `schemas.py`:
  - `HistoryTarget`: `kind`, `id`, `property_key: str | None`;
  - `HistoryEntry`: `at: datetime`, `actor: UserRef`, `target: HistoryTarget`, `change: HistoryChange`, `field_keys: list[str]`, `prior: dict[str, Any]`, `successor_id: UUID | None`, `note: str | None`;
  - `ClaimHistory`: `items: list[HistoryEntry]`, `truncated: bool`, `names: dict[UUID, str]` (display names of nodes referenced by `prior.context_node_id` that still exist).
- Produces the `prior` shapes:
  - node: `{"display_name": str}`;
  - relationship: `{"validity": <Validity JSON>}` and/or `{"context_node_id": str | None}`;
  - superseded or cleared value: `{"state", "value"?, "validity"?}` (the old row);
  - `dimension_change`: the changed dimension keys.

  For superseded and cleared value rows, the actor and time are the old row's `updated_by` and `updated_at`.
- Produces routes `GET …/nodes/{id}/history` and `GET …/relationships/{id}/history` → `ClaimHistory`.
- Produces in web: `HistoryList({history, propertyDefs?})` and `useHistory(owner)`. An entity-page **History** section loads on demand ("Show history"); the relationship `ClaimDetail` gets a "History" disclosure.

- [x] **Step 1: Write the failing API tests** in `test_claim_history.py`:
  - `test_relationship_edit_with_validity_is_superseded`:
    - a relationship with `from: Mar 2026`, edited to `from: Apr 2026`, gives one entry with `change == "superseded"`, `field_keys == ["validity"]` and `prior.validity.from == {"date": "2026-03-01", "precision": "month"}`;
    - the actor is the editor;
    - the relationship `id` is unchanged.
  - `test_relationship_edit_without_evidence_or_validity_is_corrected`: unknown → open, context changed, gives `change == "corrected"` and `prior == {"context_node_id": <old id>}`, with `names[<old id>]` the old context's name.
  - `test_relationship_with_evidence_is_superseded`: unknown validity plus one evidence link, context edit, gives `superseded`.
  - `test_end_writes_ended_entry`: `end_relationship` gives `change == "ended"` with the prior validity `to == {"status": "open"}`.
  - `test_node_rename_history`: renaming a node with evidence gives `superseded` with `prior == {"display_name": "Demo PM"}`; without evidence it gives `corrected`.
  - `test_value_supersede_chain`:
    - setting the value A → B → C gives two value entries, newest first;
    - each `successor_id` is the next row's ID, and the last successor is the current `PropertyValueOut.id`;
    - `prior.value` holds A and then B;
    - clearing the value adds `cleared`.
  - `test_dimension_changes_in_history`: the Task 1 verification change appears with its `note`.
  - `test_history_is_member_readable_and_isolated`: a viewer gets 200.
  - `test_history_routes_hide_foreign_ids` (Review Focus 4): workspace B's node or relationship from A gives 404, the same as `uuid4()`.
  - `test_history_cascades_on_delete`: after `graph.delete_relationship`, no `claim_history` row references it (owner-role count = 0).
  - `test_no_history_for_noop_edit`: `PATCH` relationship with the same validity writes no entry.
- [x] **Step 2: Run them.** Run `uv --directory apps/api run pytest tests/test_claim_history.py tests/test_relationship_edit_delete.py tests/test_relationship_time.py -q`. Expected: FAIL.
- [x] **Step 3: Implement.**
  - In `handle_update_node` (display-name change), `handle_update_relationship` and `handle_end_relationship`, call `record_history` with the prior values from the already-locked row and `change_kind` (or `"ended"`).
  - `claim_history()` unions the `claim_history` rows (node, its values, or the relationship) with the node's `superseded` and `archived` value rows, then resolves `names` in one query.
- [x] **Step 4: Write the failing vitest cases** in `HistoryList.test.tsx`:
  - `superseded` reads "Superseded by <name> · <date>" with "Before: Mar 2026 → open" (rendered by `ValidityText`);
  - `corrected` reads "Corrected …";
  - `ended` reads "Ended …";
  - `dimension_change` reads "Verification: Unverified → Disputed" and shows the reason;
  - a value entry renders the prior value through `PropertyValueView` (Unknown, Empty and None stay distinct);
  - a context entry shows the resolved name, or "a deleted entity";
  - `truncated` shows "Showing the latest 200 changes.";
  - the empty state reads "No changes recorded yet.";
  - all text is rendered as text.
- [x] **Step 5: Implement the UI:** the `HistoryList` and the entity-page "History" section (a button "Show history" with `aria-expanded`, then the list), plus the relationship `ClaimDetail` "History" disclosure.
- [x] **Step 6: Run** the full API suite, `make lint typecheck`, `make openapi && pnpm --dir apps/web gen:api`, and `pnpm --dir apps/web test src/features/claims src/features/entities && pnpm --dir apps/web lint && pnpm --dir apps/web typecheck`. Expected: all pass.
- [x] **Step 7: Commit** `feat(graph): supersede history for nodes, relationships and property values`.

### Task 5: M1.6 e2e, docs, ROADMAP status and ticks

**Files:**
- Create: `apps/web/e2e/m1-6.spec.ts`
- Modify: `docs/DATA_MODEL.md`, `docs/UI_DESIGN.md`, `docs/ROADMAP.md`, `docs/decisions/0002-internal-only-distribution-classification.md` (implementation note), `README.md`, `.superpowers/sdd/m1-run.md` (decision 14 carries), and this plan (tick the checkboxes)

**Interfaces:**
- Consumes every route from Tasks 1–4.

- [ ] **Step 1: Write the Playwright spec `m1-6.spec.ts`** (synthetic users `admin16-<stamp>`, `editor16-<stamp>`, `viewer16-<stamp>`), following the `m1-5.spec.ts` helpers.
  - **Claim dimensions:**
    - the editor creates a Person "Demo PM" with a Title, opens "Claim details for Title" and changes the claim type to Proposal; the row shows "◈ Proposal";
    - the editor disputes it with a reason; the row shows "⚠ Disputed";
    - the Entities page with Verification = Disputed lists Demo PM only.
  - **Evidence:** the editor attaches a Meeting record marked Internal only to Title, with the body `<b>not bold</b>`. The evidence shows "Added by …", the literal body text, and the value shows "Internal only (from evidence)".
  - **Supersede:** the editor changes Title. History shows "Superseded" with the old value, and the new value still shows Internal only.
  - **Relationship:** the editor connects Demo PM — leads → "Education Ontology" (Mar 2026 → open), attaches a Note and edits the start to Apr 2026. The relationship history shows "Superseded". On the graph, after marking Demo PM Internal only, the relationship inspector shows "Internal only (from a connected entity)".
  - **Reconfirm:** "Last confirmed" changes from "Never" to today.
  - **Delete:** the delete dialog for a scratch entity with one evidence item lists it; after deletion the entity is Not found.
  - **Viewer:** claim details, evidence and history are visible, with no action buttons; a forced `PATCH …/claims/property_value/<id>` returns 403.
  - **Isolation:** `GET …/nodes/<id from another workspace>/evidence` returns 404.
  - **Accessibility:** axe on the entity page with a claim detail and the history open, in light and dark themes, with zero serious or critical violations.
- [ ] **Step 2: Run all checks:**
  - `make test lint typecheck`;
  - `pnpm --dir apps/web test`, `lint`, `typecheck`, `build` and `test:build`;
  - the e2e: `OCTOPUS_CI_E2E=1 ./scripts/ci.sh`, or start the stack and run `pnpm --dir apps/web exec playwright test`.
  - Expected: all pass, including every earlier spec. Copy updates are allowed; no assertion may be weakened. If a check fails for a product reason, fix it in the owning task's files and say so in the commit.
- [ ] **Step 3: Update the docs:**
  - `docs/DATA_MODEL.md`:
    - §0: D5 amended (nodes and relationships keep their IDs, with `claim_history` snapshots; values keep row supersede);
    - §5.1: `last_confirmed_at` built, with `accepted_by` and `confidence` still deferred (M1.8 and M3.3);
    - §5.4: `evidence` and `evidence_link` as built (no `author_user_id`, no `body_tsv`, no spans, no assessment arc), the orphan cleanup in both delete functions, and the extended fingerprint;
    - §5.6: `claim_history` as built (the `change` values, the server-decided superseded/corrected rule, reads), with "As built in M1.6" notes replacing the M1.4 "still M1.6" sentences;
    - §12: replace the SQL view sketch with `effective_distribution` (rules, reasons, participants, upward-only folding), `floor_distribution` and `derived_from`;
    - §14: `claim` input and output, `/claims/{kind}/{id}`, evidence and history shapes;
    - §15: the new indexes;
    - "Issues for the lead": add the M1.6 provisional choices (decisions 1–14) and mark the M1.3 "record distribution" entry done.
  - `docs/UI_DESIGN.md`:
    - §1.3: ClaimMarks as built, and the effective-reason copy;
    - §3c: ClaimDetail, Evidence and History as built (copy from Tasks 1–4), and the relationship inspector tag; the "Deferred" lines updated (canvas marks M1.10, Pending M1.8, staleness M3.2, evidence edit and detach M1.12);
    - §3d: the Evidence and History sections, and the delete-dialog evidence lines.
  - ADR-0002: an "M1.6" implementation note covering effective classification, the record distribution on relationships and values, and anti-laundering.
  - `docs/ROADMAP.md`: add an "M1.6 status (2026-12-xx)" line in the M1.5 style, listing what is done, the verification actually run, and "Out of scope and carried":
    - evidence edit, detach and delete, and the record downgrade (M1.12);
    - evidence reuse and spans (M3.0);
    - evidence search and claim filters beyond the Entities list (M1.10);
    - canvas claim marks (M1.10);
    - the Pending tag and the user confirmation for a value below `derived_from` (M1.8);
    - staleness (M3.2);
    - several values over time (M3.2);
    - assessments and their enablement flag (M3.3);
    - `accepted_by` (M1.8);
    - confidence (M3.3);
    - undo through history (M1.11);
    - redaction of history and evidence (M3.4);
    - display-name templates (M1.9).
  - `README.md`: an "M1.6 (claims, evidence, classification)" bullet after M1.5.
  - `.superpowers/sdd/m1-run.md`: append the decision 14 carries to the M2 list.
  - Tick every checkbox in this plan.
- [ ] **Step 4: Commit** `feat: M1.6 e2e and docs`.

## Self-review notes

- **G09:**
  - every claim shows its five dimensions (T1 `claim_outs` on node, value and relationship; ClaimDetail);
  - users can filter by them (T1 node list and Entities filters; M1.10 widens);
  - changing verification is audited (T1 audit keys plus a history row).
- **E01:**
  - attach to a node, relationship or property value (T2);
  - badge assignment plugs in at M1.7 (decision 1);
  - author, date and source shown (T2 `EvidenceList`).
- **G12:**
  - a change to a claim with evidence or validity creates a superseded entry linked to its successor: T4 for nodes and relationships (in place, `target_version`, same ID), values via `superseded_by_id`;
  - reconfirm updates `last_confirmed_at` and is audited (T1).
- **SEC04 (M1 owner):**
  - defaults on types (M1.2, existing);
  - records on nodes (M1.3), relationships and values (T3);
  - effective = the most restrictive of type, record and evidence, plus containers (T3);
  - no laundering: derived names, supersede, `derived_from` (T3);
  - downgrade admin-only and absent for AI: 403 everywhere until M1.12 (T3 `test_no_downgrade_path_for_ai`);
  - egress paths at M1.6: none exists yet (exports, handovers, template export and AI arrive in M1.9, M2 and M4), so the single function is what they will call.
- **ROADMAP key tests:**
  - `assessment` rejected outside assessments (T1 `test_assessment_rejected_everywhere`);
  - the supersede chain (T4 `test_value_supersede_chain`);
  - the effective classification cases (T3 table).
- **Carried items:**
  - effective classification (T3);
  - value and relationship record distribution (T3);
  - `claim_history`/supersede for relationships (T4);
  - derived-name recompute (T3, read-time participant rule);
  - claim marks (T1; canvas M1.10);
  - the Pending tag (M1.8);
  - the relationship Internal Only tag (T3);
  - several values over time (M3.2).
- **AI-readiness:**
  - new commands `graph.update_claim`, `graph.reconfirm_claim` and `graph.attach_evidence`, each with a policy row, typed input and key-only audit;
  - claim-type and verification changes are `confirmation`;
  - the downgrade stays absent and 403;
  - `effective_distribution` and `max_distribution` are reusable reads;
  - `derived_from` is the server-only hook for Change Sets and the AI.
- **Type consistency:** `ClaimRef`, `ClaimKind`, `ClaimOut`, `LockedClaim`, `HistoryChange`, `Effective`, `EffectiveReason`, `EvidenceOut`, `EvidenceTarget`, `UserRef` and `impact_fingerprint(…, evidence_link_ids)` are defined once (T1–T4 Interfaces) and used under the same names afterwards.
- **Out of scope:** decisions 5 (deferred parts), 9 (deferred parts), 10, 11 (M1.10), 12 (deferred parts) and 14, and the Task 5 ROADMAP line.
