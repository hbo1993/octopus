# Octopus — Data model

> **Update 2026-12-15:** the Internal Only classification (distribution, effective classification, egress filtering, anti-laundering) was removed from the product by [ADR-0017](decisions/0017-remove-internal-only.md). References to it below describe the superseded design and no longer apply.

**Status:** Accepted (product owner, 2026-12-08), with Phase 2 approval refinements
**Date:** 2026-12-08
**Inputs:** `PRODUCT_SPEC.md` v0.2 (approved), ADR-0001…0006 (accepted), `ARCHITECTURE.md` (proposed: PostgreSQL 17 only, FastAPI/Pydantic v2/SQLAlchemy 2, command layer as the only write path, RLS by `workspace_id`, UUIDv4)
**Scope:** Logical and physical persistence design. The DDL and JSON below are illustrative sketches, not migrations. Examples use the synthetic DGE scenario only (spec Appendix A).

---

## 0. Design decisions at a glance

| # | Decision | Why |
|---|---|---|
| D1 | **PostgreSQL only**, adjacency tables for nodes and relationships, no graph store | Workload is small (≤5k nodes per workspace) and transaction-heavy. RLS gives one security model. See §7.4 |
| D2 | Every table has `workspace_id`. PK is `(workspace_id, id)`. Every FK is **composite** `(workspace_id, x_id)` | The schema itself prevents relationships, evidence, group members and change-set references from crossing workspaces |
| D3 | **Property values live in their own table, one row per claim (`property_value`), not in a JSONB envelope on `node`** | Each value needs all five claim dimensions, its own evidence FK, validity, supersede chain, version and conformance flag, plus row-level deletion (§5.2) |
| D4 | Claim dimensions are **real columns** on every claim table (node, property_value, relationship, badge_assignment, assessment) | Uniform filtering (G09), CHECK constraints and indexes |
| D5 | **Superseded claims stay in their own table** (`lifecycle='superseded'`, `superseded_by_id`). `claim_history` holds snapshots of in-place edits only | History stays queryable with the same code. Undo (G10) has a value store, and audit stays value-free |
| D6 | `pending` is **not materialised** in canonical tables. Pending claims exist only as `change_set_item`s, which every member can read, and are shown through an overlay | Approval-free writes never touch canonical tables, and rejected Change Sets need no cleanup (L1, accepted) |
| D7 | Cardinality, endpoint, self-loop and duplicate rules are enforced in the **command handler under a transaction-scoped advisory lock**, not by exclusion constraints | Rules are configurable data and may be tightened later, and non-conforming legacy rows must be kept and flagged, which a hard constraint would forbid |
| D8 | Business validity is stored as date + precision + status per bound, with a **generated `daterange`** for GiST "as of" queries | Keeps unknown and open-ended distinct, and gives fast overlap queries |
| D9 | Ontology definitions are workspace data with stable immutable keys, a `version` and revision snapshots. User schema changes never run DDL | Spec §5.7, ARCHITECTURE §15 |
| D10 | Polymorphic targets (evidence links, badges, assessments) use **exclusive arcs**: nullable composite FKs plus `CHECK (num_nonnulls(...) = 1)` | Real referential integrity and `ON DELETE CASCADE`, which a `target_kind/target_id` pair cannot give |

---

## 1. Entity-relationship overview

```mermaid
erDiagram
  workspace ||--o{ membership : has
  user_account ||--o{ membership : holds
  workspace ||--o{ node_type : defines
  workspace ||--o{ relationship_type : defines
  node_type ||--o{ property_def : owns
  relationship_type ||--o{ property_def : owns
  node_type ||--o{ association_participant_def : declares
  association_participant_def }o--|| relationship_type : "bound to"
  workspace ||--o{ badge_def : defines
  workspace ||--o{ assessment_dimension : defines
  workspace ||--o{ template_source : "copied from"
  node_type ||--o{ node : types
  node ||--o{ node_alias : has
  node ||--o{ property_value : "has values"
  relationship ||--o{ property_value : "has values"
  property_def ||--o{ property_value : defines
  relationship_type ||--o{ relationship : types
  node ||--o{ relationship : "source"
  node ||--o{ relationship : "target"
  node |o--o{ relationship : "context"
  badge_def ||--o{ badge_assignment : assigned
  node |o--o{ badge_assignment : on
  relationship |o--o{ badge_assignment : on
  group ||--o{ group_member : contains
  node ||--o{ group_member : "member of"
  evidence ||--o{ evidence_link : supports
  evidence_link }o--o| node : target
  evidence_link }o--o| relationship : target
  evidence_link }o--o| property_value : target
  evidence_link }o--o| badge_assignment : target
  evidence_link }o--o| assessment : target
  assessment_dimension ||--o{ assessment : kind
  node |o--o{ assessment : "target / context"
  node ||--o| node_redirect : "merged into"
  merge_record ||--o{ node_redirect : creates
  change_set ||--o{ change_set_item : contains
  change_set_item ||--o{ change_set_approval : "approved by"
  workspace ||--o{ perspective : saves
  workspace ||--o{ audit_event : logs
  workspace ||--o{ tombstone : records
  workspace ||--o{ claim_history : snapshots
  workspace ||--o{ ai_conversation : holds
  ai_conversation ||--o{ ai_message : contains
  workspace ||--o{ egress_event : logs
```

Module ownership follows ARCHITECTURE §4.1, and this document is authoritative for table names. Platform tables (session, jobs, idempotency, undo, AI conversation, egress, retention) are in §2.4.

---

## 2. Tenancy and isolation

### 2.1 Keys and composite foreign keys
```sql
CREATE TABLE node (
  workspace_id uuid NOT NULL REFERENCES workspace(id),
  id           uuid NOT NULL DEFAULT gen_random_uuid(),   -- UUIDv4
  node_type_id uuid NOT NULL,
  ...
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, node_type_id) REFERENCES node_type(workspace_id, id)
);
-- every child references (workspace_id, parent_id); e.g. relationship.source_id:
FOREIGN KEY (workspace_id, source_id) REFERENCES node(workspace_id, id) ON DELETE CASCADE
```
A relationship whose `workspace_id` differs from its endpoints' `workspace_id` cannot be inserted. The same holds for evidence links, group members, aliases, badge assignments, assessments, redirects, change-set items, perspectives' owner rows and audit references to `change_set`. The only cross-workspace tables are `user_account` (identity) and `workspace`/`membership`. Users are referenced by plain `user_account(id)` FKs, and handlers check membership at write time.

### 2.2 Roles and RLS (canonical names per ARCHITECTURE §1a)
| DB role | Attributes | Use |
|---|---|---|
| `octopus_owner` | NOLOGIN; owns schema, tables, views and `SECURITY DEFINER` functions | Never used by running services |
| `octopus_migrator` | LOGIN; `SET ROLE octopus_owner` for DDL | Release jobs only (Alembic) |
| `octopus_app` | LOGIN, **NOBYPASSRLS**, not owner; DML only | API and worker, including governance and retention jobs |
| `octopus_maint` | LOGIN, `BYPASSRLS`; audited | Release-time data migrations with asserted row counts, and break-glass only |

```sql
ALTER TABLE node ENABLE ROW LEVEL SECURITY;
ALTER TABLE node FORCE ROW LEVEL SECURITY;
CREATE POLICY ws_isolation ON node
  USING      (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
```
- The same policy is applied to every workspace-scoped table, generated by a migration helper. A CI test fails if any table with a `workspace_id` column has no policy or has `relforcerowsecurity = false`.
- An unset setting gives NULL, so **no rows** are returned (fail closed).
- Every transaction, including reads, runs `SELECT set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)` with bound parameters, never string-built `SET`. This is transaction-local and safe with transaction pooling.
- **All views are created `WITH (security_invoker = true)`**, so RLS is evaluated as `octopus_app`, not as the view owner. A CI test checks `pg_class.reloptions` for every view.
- **Data migrations** either loop over workspaces as `octopus_app`, calling `set_config('app.workspace_id', ws, true)` per workspace transaction, or run as `octopus_maint`. In the `octopus_maint` case the migration asserts expected row counts before commit and is audited.
- Defence in depth: repositories still filter by `workspace_id` explicitly. RLS is the backstop.

**Membership and identity policies (split per command):**
```sql
CREATE POLICY m_select ON membership FOR SELECT
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
         OR workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
CREATE POLICY m_insert ON membership FOR INSERT
  WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
CREATE POLICY m_update ON membership FOR UPDATE
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
CREATE POLICY m_delete ON membership FOR DELETE
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
```
- The `SELECT` branch on `user_id` lets the server list a user's workspaces before one is selected.
- Writes require the workspace context. The handler also requires the actor to be an admin of that workspace, and applies the reason, notification and last-admin rules (SEC07).
- **Workspace creation** goes through the `SECURITY DEFINER` function `create_workspace(name, data_flag, creator)`. It checks the org-level permission flag on `user_account`, then inserts the workspace, the first admin membership and the audit partition (§2.3) atomically.
- `user_account` is visible only to co-members (user pickers, SEC03). Its columns are `id, oidc_subject, display_name, email, org_can_create_workspace, created_at`.
- Test: a user who is a member of A, running with `app.workspace_id = A`, tries to insert a membership row for workspace B (themself or anyone). RLS `WITH CHECK` rejects it. The same insert with `app.workspace_id = B` but no membership in B is refused by the handler, because membership is resolved before `set_config`.

### 2.3 Append-only audit, partitioned per workspace
```sql
CREATE TABLE audit_event (
  workspace_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id uuid NOT NULL,                                  -- always the human user
  actor_kind text NOT NULL CHECK (actor_kind IN ('user','ai_for_user')),
  ai_conversation_id uuid, ai_tool_call_id text, model_version text,
  approver_id uuid, source text NOT NULL,                  -- manual, ai_command, capture_text, ...
  change_set_id uuid, command_name text NOT NULL, operation text NOT NULL,
  targets jsonb NOT NULL,                                  -- [{"kind":"relationship","id":"..."}]  IDs only
  field_keys text[] NOT NULL DEFAULT '{}',                 -- stable definition keys only, never values
  request_id uuid, PRIMARY KEY (workspace_id, id)
) PARTITION BY LIST (workspace_id);
-- one partition per workspace, created by create_workspace(): audit_event_w_<hex> FOR VALUES IN (<ws>)
REVOKE UPDATE, DELETE, TRUNCATE ON audit_event FROM octopus_app, octopus_maint;
GRANT INSERT, SELECT ON audit_event TO octopus_app;
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON audit_event
  FOR EACH ROW EXECUTE FUNCTION raise_immutable();         -- also blocks octopus_maint (BYPASSRLS ≠ bypass trigger)
```
- Scheduled jobs record the human who configured or initiated them as `actor_id`, with `source='retention'` etc. There is no `system` actor kind.
- SEC02 test: fixture values containing sentinel strings run through every command, then the test asserts that no sentinel appears in `audit_event::text`.
- **Close-out:** after the retention timer, the approved owner procedure `closeout_drop_workspace_audit(ws, approval_ref)` runs in a release job as `octopus_migrator` → `octopus_owner`. It writes a content-free `closeout_record` (workspace ID, approval reference, operator, row count, time), then `DETACH PARTITION` + `DROP`. No admin path exists in the application.

### 2.4 Platform tables (all workspace-scoped unless noted)
```sql
CREATE TABLE session (id uuid PK, user_id uuid NOT NULL, created_at, last_seen_at, expires_at, revoked_at,
  user_agent_hash bytea);                         -- cross-workspace (identity); RLS: user_id = app.user_id
CREATE TABLE workspace_member_state (workspace_id, user_id, last_seen_at timestamptz,   -- home "since last visit"
  PRIMARY KEY (workspace_id, user_id));
CREATE TABLE idempotency_key (workspace_id, actor_id uuid, key text, request_hash bytea NOT NULL,
  response_status int, response_ref jsonb,        -- result IDs only, no bodies
  created_at timestamptz, expires_at timestamptz NOT NULL,      -- TTL 24 h
  PRIMARY KEY (workspace_id, actor_id, key));     -- same key + different hash ⇒ 422
CREATE TABLE undo_token (workspace_id, id, actor_id, session_id, command_id uuid,
  inverse_command jsonb NOT NULL,                 -- may contain prior values ⇒ deletion scope
  target_versions jsonb NOT NULL, created_at, expires_at, used_at);   -- undo only, no redo
CREATE TABLE retention_policy (workspace_id, item_kind text CHECK (item_kind IN ('assessment',
  'ai_conversation','rejected_change_set','change_set_source_text','claim_history','idempotency_key',
  'undo_token','egress_artifact')), days int NOT NULL, PRIMARY KEY (workspace_id, item_kind));
CREATE TABLE ai_conversation (workspace_id, id, user_id uuid NOT NULL, title text, created_at, last_activity_at,
  distribution distribution NOT NULL DEFAULT 'standard');   -- taint: max of inputs used
CREATE TABLE ai_message (workspace_id, id, conversation_id, user_id uuid NOT NULL, role text, seq int,
  content jsonb,                                  -- text and tool calls; personal data likely
  cited_ids uuid[], distribution distribution, created_at);
CREATE TABLE ai_usage (workspace_id, id, user_id, conversation_id, model text, input_tokens int,
  output_tokens int, cost_micros bigint, created_at);   -- no content
CREATE TABLE egress_event (workspace_id, id, kind text CHECK (kind IN ('export','client_handover',
  'external_disclosure','template_export','subject_access')), actor_id, reason text,
  process_reference text, selection jsonb,        -- IDs and filters only
  artifact_uri text, artifact_expires_at timestamptz, artifact_deleted_at timestamptz, created_at);
```
**AI conversation RLS:** conversations are per user, so the policy is stricter than workspace isolation.
```sql
CREATE POLICY ai_conv_owner ON ai_conversation FOR ALL
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid
         AND (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
              OR current_setting('app.subject_rights', true) = 'on'))
  WITH CHECK (... same ...);                      -- ai_message identical
```
`app.subject_rights` is set only by the `governance.personal_data_*` handlers, after an admin role check, and the use is audited.

**Jobs** live in a separate schema, `jobs`. The table holds IDs only, no tenant content:
```sql
CREATE TABLE jobs.job (id uuid PK, workspace_id uuid NOT NULL, kind text NOT NULL, initiator_id uuid NOT NULL,
  args jsonb NOT NULL,                            -- IDs, keys, counters only (validated per kind)
  state text, attempts int, run_after timestamptz, locked_until timestamptz,
  progress jsonb,                                 -- e.g. {"cursor":"<uuid>","done":1200}
  completed_at timestamptz, created_at);
-- octopus_app has no direct grants on jobs.job; only these SECURITY DEFINER functions (owner = octopus_owner):
--   jobs.enqueue(kind, workspace_id, initiator_id, args) (checks workspace_id = app.workspace_id)
--   jobs.dequeue(worker_id, kinds[]) → (id, workspace_id, kind, initiator_id, args)  -- FOR UPDATE SKIP LOCKED
--   jobs.heartbeat(id, progress), jobs.complete(id), jobs.fail(id, error_code)
```
- Each job runs in a **new transaction** with `set_config('app.workspace_id', job.workspace_id, true)` and `app.user_id = initiator_id`.
- At job start, the initiator's current membership and role are rechecked against what the job kind requires. If the check fails, the job ends as `cancelled_unauthorized`.
- Job args go through retention and personal-data deletion (§13).

**Change feed (SSE):**
- `NOTIFY ws_<workspace hex>` with payload `{"seq":<audit seq>,"kind":"node","ids":[…]}` (IDs + sequence only).
- The API holds **one dedicated direct (non-pooled) connection** for `LISTEN`, with one channel per workspace that has active subscribers.
- Clients resume with `Last-Event-ID = <workspace_id>:<seq>`. The server rejects any ID whose workspace differs from the stream's workspace, and replays from `audit_event.seq` within that workspace only.
- Membership is rechecked on delivery, per ARCHITECTURE §1a.

---

## 3. Ontology metadata

All definition tables share `workspace_id, id, key, label, description, version, archived_at, template_source_id, template_key, created_*/updated_*`. **`key` is immutable** (`UNIQUE (workspace_id, key)`, lowercase snake). Labels are free to change.

### 3.1 Tables
```sql
CREATE TYPE distribution AS ENUM ('standard','internal_only');   -- declared order: max() = most restrictive

CREATE TABLE node_type (
  ..., icon text, color text,
  display_name_rule jsonb NOT NULL DEFAULT '{"kind":"manual"}',  -- or {"kind":"template","template":"{assignee} – {project}"}
  is_association boolean NOT NULL DEFAULT false,
  is_context_capable boolean NOT NULL DEFAULT false,
  staleness_days int,                    -- NULL → workspace default
  distribution_default distribution NOT NULL DEFAULT 'standard',
  match_keys text[] NOT NULL DEFAULT '{}' -- property keys used for entity matching (opt-in)
);

CREATE TABLE relationship_type (
  ..., forward_label text NOT NULL, inverse_label text NOT NULL,
  is_symmetric boolean NOT NULL DEFAULT false,      -- inverse_label = forward_label when true
  source_types uuid[],                    -- NULL = any node type
  target_types uuid[],                    -- NULL = any node type
  context_types uuid[],                   -- NULL = context not allowed; must be context-capable types
  max_per_source int, max_per_target int, -- NULL = unbounded
  cardinality_scope text NOT NULL DEFAULT 'global'
      CHECK (cardinality_scope IN ('global','per_active_period','per_context_node')),
  allow_self_loop boolean NOT NULL DEFAULT false,
  duplicate_policy text NOT NULL DEFAULT 'flag_overlapping'
      CHECK (duplicate_policy IN ('allow','flag_overlapping','reject_overlapping')),
  strength_scale text NOT NULL DEFAULT 'none' CHECK (strength_scale IN ('none','ordinal','numeric')),
  strength_config jsonb,                  -- ordinal: {"levels":[{"key":"low","label":"Low","rank":1},...]}
                                          -- numeric: {"min":0,"max":10,"step":1}
  strength_meaning text,                  -- shown in legend/inspector
  expected_for jsonb NOT NULL DEFAULT '[]', -- [{"node_type_id":"…","side":"target","min":1}]  insights only
  staleness_days int, distribution_default distribution NOT NULL DEFAULT 'standard',
  CHECK ((strength_scale = 'none') = (strength_config IS NULL))
);

CREATE TABLE property_def (
  ..., node_type_id uuid, relationship_type_id uuid,          -- exclusive arc: owner
  datatype text NOT NULL CHECK (datatype IN ('short_text','long_text','number','percentage','money',
           'boolean','date','date_range','single_select','multi_select','url','user_ref')),
  required_for_complete boolean NOT NULL DEFAULT false,      -- never blocks drafts
  default_value jsonb,                                         -- never 0 for numbers unless explicit
  options jsonb,          -- [{"key":"fde","label":"FDE","order":1,"deprecated":false}]
  constraints jsonb NOT NULL DEFAULT '{}',  -- {"max_length":200} {"min":0,"max":100} {"currencies":["CHF","EUR"]}
  is_temporal boolean NOT NULL DEFAULT false,                  -- values carry business validity
  is_personal_data boolean NOT NULL DEFAULT false,
  distribution_default distribution NOT NULL DEFAULT 'standard',
  deprecated_at timestamptz, display_order int,
  CHECK (num_nonnulls(node_type_id, relationship_type_id) = 1),
  UNIQUE (workspace_id, node_type_id, key), UNIQUE (workspace_id, relationship_type_id, key)
);

-- As built in M1.4 (migration 0017). No min_count/max_count: `required` says whether a role must
-- have an active participant; the maximum is the bound relationship type's max_per_source.
CREATE TABLE association_participant_def (
  workspace_id, id, node_type_id uuid NOT NULL,          -- must be is_association
  role_key text NOT NULL CHECK (role_key ~ '^[a-z][a-z0-9_]{0,62}$'),   -- immutable
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 120),
  relationship_type_id uuid NOT NULL,                     -- association node is the source; immutable
  required boolean NOT NULL DEFAULT true,
  display_slot smallint CHECK (display_slot IN (1,2)),    -- collapsed-edge ends and derived-name order
  version int NOT NULL DEFAULT 1, created_*, updated_*,
  UNIQUE (workspace_id, node_type_id, role_key), UNIQUE (workspace_id, node_type_id, display_slot),
  UNIQUE (workspace_id, node_type_id, relationship_type_id)   -- one role per relationship type
);
-- distribution_default (template export, §12) is not built yet; it arrives with templates.

CREATE TABLE badge_def (..., icon, color, distribution_default distribution NOT NULL DEFAULT 'standard',
  applies_to_node_types uuid[], applies_to_relationship_types uuid[]);  -- NULL = all

CREATE TABLE assessment_dimension (..., scale jsonb NOT NULL,     -- ordered options with stable keys
  target_node_types uuid[], target_relationship_types uuid[],
  context_node_types uuid[], context_relationship_allowed boolean NOT NULL DEFAULT false,
  default_expiry_days int NOT NULL, guidance text);

CREATE TABLE template_source (workspace_id, id, template_key text, template_version text,
  applied_at timestamptz, applied_by uuid,
  schema_manifest jsonb,       -- definition IDs created
  sample_manifest jsonb,       -- node/relationship IDs of synthetic sample data
  sample_removed_at timestamptz);

CREATE TABLE ontology_revision (workspace_id, id, revision bigint,  -- monotonic per workspace
  def_kind text, def_id uuid, def_version int, snapshot jsonb, change_set_id uuid,
  created_by uuid, created_at timestamptz,
  conformance_completed_at timestamptz);   -- set by the post-apply conformance job (§10)
```
Endpoint lists are stored as `uuid[]` and validated in the handler against `node_type` in the same workspace. Arrays are used here because these are small metadata lists that are read with the type.

**As built in M1.4 (migrations 0014 and 0017; plan M1.4 decisions 1, 2 and 10).**
- **Node type flags.** `node_type.is_context_capable` and `node_type.is_association` (`boolean NOT NULL DEFAULT false`) are set by administrators on create and update. Turning `is_context_capable` off while a relationship type lists the type as a context gives 422 `context_type_in_use`, with `conflicting_ids` naming those relationship types. Turning `is_association` off while participant roles exist gives 422 `association_has_participants`. `display_name_rule`, `staleness_days` and `match_keys` are not built (display-name templates M1.9, staleness M3.2, match keys M3.1).
- **Relationship type rule columns.** `context_types uuid[]` (`NULL` = context not allowed, otherwise 1–100 IDs; each must be an active, context-capable node type, else 422 `context_type_not_capable` at `["body","context_type_ids",i]`); `max_per_source` and `max_per_target` (1–1000, `NULL` = unbounded); `cardinality_scope` (default `global`); `duplicate_policy` (default `flag_overlapping`). CHECKs: `per_context_node` needs `context_types` (422 `scope_requires_context`), and a symmetric type takes no max (422 `cardinality_not_supported_for_symmetric`). The API takes `context_type_ids` and returns `context_types` as `{id, key, label}` refs. Migration 0014 backfilled existing types with `duplicate_policy='reject_overlapping'`, the CP3 behaviour, without an UPDATE (column default, then the default switched). `strength_*`, `expected_for` and `staleness_days` are not built (M1.7, M4.0, M3.2).
- **Rule edits loosen only (§10, spec §5.7).** Adding context types, raising or clearing a max, moving the scope `global → per_active_period → per_context_node` and the policy `reject_overlapping → flag_overlapping → allow` are allowed. Anything else is 422 `tightening_requires_migration` (M1.9 migration previews).
- **`property_def.is_temporal`** (`boolean NOT NULL DEFAULT false`) is set on create only. It is not a field of the update payload, so an attempt to change it is `extra_forbidden`; changing it later is an M1.9 migration. Values of a temporal property carry validity (§6.1).
- **Participant roles** (`POST …/node-types/{id}/participants`, `PATCH …/node-types/{id}/participants/{participant_id}`; commands `ontology.add_participant_def` and `ontology.update_participant_def`, admin, `confirmation`). The node type must be an association (422 `not_an_association`); the relationship type must be active and not symmetric (`participant_type_symmetric`), its source must be "any" or include the association type (`participant_source_mismatch`), and no other role of the type may use it (`participant_type_in_use`). At most 20 roles per type (`too_many_participants`). Label, `required` and `display_slot` are editable; role key and relationship type are not. Removing a role or changing its relationship type is an M1.9 migration (`octopus_app` has no DELETE on the table). `NodeTypeOut.participants` lists the roles.

**M1.2 definition rules (implemented; plan decisions 2–6).**
- **`node_type.icon`** is `null` (no icon) or one of the curated keys in `fixtures/validation/icon_keys.json` (loaded by the API as `octopus/platform/icons.py` and by the web as `GRAPH_ICON_KEYS`); anything else is `422` code `unknown_icon`. A stored value outside the set is kept, never rewritten, and is read back as `icon: null` plus `icon_unrecognised: true`; re-saving the type without touching the icon succeeds. The icon is display only: entity lists, entity pages and the live graph draw it next to (never instead of) the type label.
- **`distribution_default`** on `node_type`, `relationship_type` and `property_def` is set by administrators through the existing `ontology.*` commands and returned on read. A **definition-default downgrade** (`internal_only` → `standard`) stays on the update commands (`ontology.update_node_type`, `ontology.update_property_def`, `ontology.update_relationship_type`) and is manual only (an AI-origin request gets `403 forbidden_action`, even with `confirm`). It needs `confirm: true` (otherwise `409 confirmation_required`) and a non-empty `reason` of at most 500 characters (otherwise `422 validation_failed`, `loc ["body","reason"]`, code `required`, or `too_short`/`too_long` from the shared `Reason` type; the same contract as `reason` on `membership.add`). The reason is stored in the append-only governance table `distribution_default_downgrade (workspace_id, id, definition_kind, definition_id, reason, actor_id, at)` (migration 0010; `octopus_app` has SELECT/INSERT only, RLS as `membership_change`), and every workspace administrator gets a notification of kind `ontology.distribution_downgraded` with the definition ID as subject, exactly as `membership.add` records `membership_change.reason` and notifies admins. The audit event records the field keys `distribution_default` and `reason`, never the reason text or the values. A `reason` sent with any other change is ignored. The downgrade affects new records only. The record-level downgrade flow (`governance.downgrade_distribution`, §12) remains M1.12.
- **Stamping.** New writes stamp `node.distribution` from the node type, `property_value.distribution = max(property_def default, node_type default)` and `relationship.distribution` from the relationship type. A write that supersedes an active value keeps that value's classification if it is more restrictive. A value that was cleared (set back to Unknown, so no active row remains) and is later set again is a new value: it is stamped with the defaults current at that time, which can be lower than the cleared value's classification after a definition-default downgrade. This is accepted for M1.2 (the downgrade itself was confirmed, reasoned and notified); record-level classification history and overrides come with M1.3/M1.6. Effective classification and record-level overrides stay M1.6/M1.3.
- **`property_def.default_value`** is stored as a property input (`{"state":"value","value":…}`, `{"state":"empty"}` or `{"state":"none"}`) and validated against the definition when the definition is written (`422` code `invalid_default`). It only prefills the create form; the server never applies it, so a record never gets a value its author did not send. `user_ref` defaults are limited to Empty or Not applicable.
- **`constraints`** editable in the UI: `max_length` (short and long text); `min`, `max`, `step` (number, percentage; `min`/`max` also on money); `currencies` (money, an ISO 4217 allowlist of at most 20; empty means any); `precisions` (date, the allowed subset; default all). An unknown key or `min > max` is `422` code `invalid_constraint`. Loosening a constraint on an existing definition is allowed; tightening stays an M1.9 migration.

### 3.2 DGE example (synthetic)
`REPORTS_TO`: forward "reports to", inverse "manages", Person → Person, `context_types=[Project]`, `max_per_source=1`, `cardinality_scope='per_context_node'`, strength `none`.
`Assignment` node type: `is_association=true`. Participants: `assignee` via `ASSIGNED_PERSON` (required, slot 1) and `project` via `ASSIGNED_TO` (required, slot 2). Properties: `role` (single_select: fde, pm, super_user), `allocation` (percentage), `period` (date_range).
The committed synthetic fixture `fixtures/synthetic/dge/ontology.json` carries exactly these, plus `LEADS` (Person → Project or AI Use Case), `EMPLOYED_BY`, `CONTRIBUTES_TO` and the symmetric `COLLABORATES_WITH`; `apps/api/tests/test_dge_relationships_time.py` proves Appendix A scenario checks 1 and 2 on it (M1.4).

### 3.3 Versioning
Each definition row has `version` for optimistic concurrency. Every committed definition change writes an `ontology_revision` snapshot and bumps the workspace `ontology_revision` counter. Compiled validators (§4) are cached by `(workspace_id, ontology_revision)`. Values reference definitions by **ID**, never by label, and API payloads use the stable `key`.

---

## 4. Runtime validation

**Single source:** `property_def` rows. Three compilers derive from them, and a shared fixture suite in CI checks that they agree:

| Target | Produced by | Use |
|---|---|---|
| Pydantic v2 model (`create_model`) per (type, mode) | backend `ontology.compiler` | Authoritative validation in command handlers |
| JSON Schema (`model_json_schema()`) | from the Pydantic model | AI tool input (`describe_type` tool returns it; tool inputs stay generic `{type_key, values}`), API docs |
| zod schema | frontend compiler from the same `property_def` JSON | Form UX only. The backend stays authoritative |

- **Two modes per type:** `draft` (all optional) and `complete` (required properties enforced). A node or association is `is_draft=true` when it was saved in draft mode or fails `complete` (L2, accepted). Draft nodes are visible and usable. The UI labels a record saved as a draft "Draft" and a record that was saved active but is missing a required value (e.g. after a property became required) "Incomplete (missing: …)" (UI_DESIGN §4.5).
- **Save mode (M1.2, provisional decision 1).** `graph.create_node` / `graph.update_node` take `mode: "active" | "draft"` (default `active`). An active save that would leave a required property unknown is rejected before any write with `422 validation_failed`, one error per key: `loc ["properties", <key>]`, code `missing_required`, message `"<Label> is required for an active record. Fill it in or save as draft."`. A draft save is always accepted. Every write stores the intent `saved_as_draft = (mode == "draft")` and derives `is_draft = saved_as_draft OR NOT complete`; a complete record saved as a draft stays a draft until it is saved active (an active save with no other change clears the flags, audited as field keys `is_draft` / `saved_as_draft`, which are reserved property keys). Node responses carry `saved_as_draft` and `missing_required` (unanswered required keys in display order). Ontology changes recompute `is_draft` with the same formula, both ways: making a property optional returns nodes that were drafts only because they were incomplete to active, and never publishes a record saved as a draft.
- **Per-datatype value encoding** (`property_value.value`, JSONB):

| Datatype | Canonical JSON | Validation notes |
|---|---|---|
| short_text / long_text | `"text"` | max length; long_text marked for the personal-data reminder in UI |
| number | `"12.5"` (decimal string) | min/max/step; no implicit 0 |
| percentage | `"50"` (decimal string, 0–100) | |
| money | `{"amount":"1250000","currency":"CHF"}` (stored canonical; input `"1250000.00"` is accepted and stored as `"1250000"`) | ISO 4217 active code (`fixtures/validation/currencies.json`), optional `currencies` allowlist; amount is a decimal string stored canonical like `number`, with at most the currency's minor units; optional min/max |
| boolean | `true` | |
| date | `{"date":"2026-03-01","precision":"month"}` | precision ∈ day, month, quarter, year |
| date_range | `{"from":{date,precision}\|{"status":"unknown"}, "to":{…}\|{"status":"open"\|"unknown"}}` | from ≤ to, comparing the first day of `from`'s precision period with the last day of `to`'s (`range_order`); `open` only on `to` (`invalid_bound`) |
| single_select | `"fde"` (option key) | key must exist; deprecated keys accepted on read and flagged, rejected on new write |
| multi_select | `["fde","pm"]` | distinct keys |
| url | `"https://…"` | http/https only, no rendering of remote content |
| user_ref | `"<user uuid>"` | canonical lowercase UUID (uppercase is `invalid_format`); member at write time (`not_a_member`); former members retained (an unchanged value passes) and flagged `former_member: true` on read (membership of the active workspace only; no other user data is added) |

- **Validation error codes** (per field, in the `validation_failed` error list, `loc ["properties", <key>, …]`): the CP2 codes (`too_long`, `invalid_format`, `out_of_range`, `invalid_date`, `unknown_option`, `deprecated_option`, `duplicate_option`, `invalid_url`, `use_empty_state`, `invalid_characters`, `unknown_property`, `invalid_type`) plus, from M1.2, `step_mismatch`, `precision_not_allowed`, `invalid_currency`, `currency_not_allowed`, `too_many_decimals`, `invalid_bound`, `range_order`, `not_a_member` and `missing_required` (active save only). Definition writes add `invalid_default`, `invalid_constraint` and `unknown_icon`. The Pydantic compiler and the web zod compiler agree on every case in `fixtures/validation/property_cases.json` (validity, and the code for the M1.2 datatypes, steps and precisions).
- **Write hygiene (CP2 review).** `number`/`percentage` strings are stored canonical (no leading zeros, no trailing fractional zeros, `-0` becomes `0`), so `"1.0"` and `"1"` are the same value. A `value` state with `""`/whitespace-only text, an empty URL or `[]` is rejected with `use_empty_state` (send `empty`). Text values and labels reject C0 control characters and lone surrogates (`invalid_characters`); only `long_text` values and descriptions allow TAB, LF and CR. URLs with userinfo (`user:pass@`) are rejected.
- **Unknown, empty and explicit none** (`property_value.value_state`):
  - unknown = **no active row** (the default; never stored as a sentinel)
  - `empty` = known to be blank (for example, no selected options)
  - `none` = explicitly "none / not applicable" (for example, no budget)
  - `value` = `value` is not null
  - `CHECK ((value_state = 'value') = (value IS NOT NULL))`.
- **Non-conforming values are kept.** Validation on write rejects invalid *new* input. Existing values that stop conforming after a schema change get `conformance='non_conforming'` and `conformance_issues=[{"code":"datatype_mismatch"}]` (codes only, no values). They stay readable, editable and exportable under the normal rules.

---

## 5. Instance tables

### 5.1 Common claim columns
These appear on `node`, `property_value`, `relationship` and `badge_assignment`. `assessment` has a constrained variant.
```sql
claim_type   claim_type NOT NULL DEFAULT 'fact',      -- enum fact|observation|assessment|assumption|proposal
origin       claim_origin NOT NULL DEFAULT 'manual',  -- manual|import|ai_extracted|ai_inferred
verification claim_verification NOT NULL DEFAULT 'unverified',
lifecycle    claim_lifecycle NOT NULL DEFAULT 'active', -- enum incl. pending, but see CHECK
distribution distribution NOT NULL DEFAULT 'standard',
asserted_by uuid NOT NULL, accepted_by uuid, recorded_at timestamptz NOT NULL DEFAULT now(),
last_confirmed_at timestamptz, confidence numeric(3,2),
superseded_by_id uuid, version int NOT NULL DEFAULT 1,
conformance text NOT NULL DEFAULT 'ok' CHECK (conformance IN ('ok','non_conforming')),
conformance_issues jsonb NOT NULL DEFAULT '[]',
CHECK (claim_type <> 'assessment'),                       -- C06: governance cannot be bypassed
CHECK (lifecycle <> 'pending'),                           -- D6
CHECK (origin <> 'ai_inferred' OR accepted_by IS NOT NULL),
CHECK (confidence IS NULL OR claim_type = 'assumption'),
CHECK ((lifecycle = 'superseded') = (superseded_by_id IS NOT NULL))
```
Claim-dimension vocabularies come from the product (ADR-0003), so they are PG enums. Workspace vocabularies (options, scales) are data.

### 5.2 Why a claim table for property values (not a JSONB envelope)
A JSONB envelope on `node.properties` would put the claim dimensions in nested keys without CHECKs. Evidence would need a `(node_id, key)` pointer with no FK that breaks on supersede. Temporal values and "keep both" would become arrays inside JSON. Versioning would be per document, and deletion would mean rewriting the document and its history.

A row per value gives the shared claim columns and CHECKs, composite-FK evidence links, multiple validity rows with a GiST index, per-row `version` and `superseded_by_id` (G08/G12), cascading deletes, and indexed claim-dimension filters (G09).

Cost: table views pivot values with a join. At ≤50k active values per workspace this is cheap. A denormalised `node.props` projection is **deferred** until a benchmark shows a need, which avoids a second representation (it would need same-transaction maintenance and a rebuild check).

### 5.3 Core instance DDL (abridged)
```sql
CREATE TABLE node (
  workspace_id, id, node_type_id,
  display_name text NOT NULL, display_name_distribution distribution NOT NULL DEFAULT 'standard',
  is_draft boolean NOT NULL DEFAULT false,
  saved_as_draft boolean NOT NULL DEFAULT false,              -- last save used mode "draft" (0009)
  steward_user_id uuid, merged_into_id uuid,            -- set ⇒ behaves as redirect
  archive_batch_id uuid,                                 -- cascade unit for unarchive
  template_source_id uuid,                               -- synthetic sample data marker
  <claim columns>,                                       -- node existence claim
  created_at, created_by, updated_at, updated_by,
  FOREIGN KEY (workspace_id, merged_into_id) REFERENCES node(workspace_id, id)
);

CREATE TABLE node_alias (workspace_id, id, node_id, alias text NOT NULL, is_personal_data boolean DEFAULT true,
  FOREIGN KEY (workspace_id, node_id) REFERENCES node(workspace_id, id) ON DELETE CASCADE);
-- As built in M1.3 (migration 0012): node_alias(workspace_id, id, node_id, alias CHECK 1..300 chars,
--   created_at, created_by); no is_personal_data yet (M3.4). UNIQUE (workspace_id, node_id, octopus_name_key(alias)).

CREATE TABLE property_value (
  workspace_id, id, property_def_id uuid NOT NULL,
  node_id uuid, relationship_id uuid,                    -- exclusive arc: owner
  node_type_id uuid,                                     -- CP2 (migration 0005): NOT NULL while node_id is the only owner; composite FKs
                                                         -- (workspace_id, node_id, node_type_id) -> node and (workspace_id, property_def_id, node_type_id)
                                                         -- -> property_def keep a value's definition inside its node's type
  value_state text NOT NULL CHECK (value_state IN ('value','empty','none')), value jsonb,
  <validity columns §6.1>,                               -- only when property_def.is_temporal
  <claim columns>,
  CHECK (num_nonnulls(node_id, relationship_id) = 1),
  FOREIGN KEY (workspace_id, node_id) REFERENCES node(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, relationship_id) REFERENCES relationship(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE relationship (
  workspace_id, id, relationship_type_id,
  source_id uuid NOT NULL, target_id uuid NOT NULL,      -- immutable after creation
  context_node_id uuid,
  <validity columns §6.1>,
  strength_state text NOT NULL DEFAULT 'unknown' CHECK (strength_state IN ('unknown','known')),
  strength_ordinal_key text, strength_numeric numeric,
  strength_assessed_by uuid, strength_assessed_at timestamptz, strength_basis text,
  archive_batch_id uuid, <claim columns>, created_*, updated_*,
  CHECK ((strength_state = 'known') = (num_nonnulls(strength_ordinal_key, strength_numeric) = 1)),
  CHECK (strength_state = 'unknown' OR strength_assessed_by IS NOT NULL),
  FOREIGN KEY (workspace_id, source_id) REFERENCES node(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, target_id) REFERENCES node(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, context_node_id) REFERENCES node(workspace_id, id)
      -- As built in M1.4 (migration 0016): no ON DELETE action. graph.delete_node refuses first
      -- with 422 node_used_as_context, so a context never vanishes under a relationship.
);

CREATE TABLE badge_assignment (workspace_id, id, badge_def_id, node_id, relationship_id, <claim columns>,
  CHECK (num_nonnulls(node_id, relationship_id) = 1));
CREATE UNIQUE INDEX ON badge_assignment (workspace_id, badge_def_id, coalesce(node_id, relationship_id))
  WHERE lifecycle = 'active';

CREATE TABLE "group" (workspace_id, id, name text NOT NULL, description text,
  distribution distribution NOT NULL DEFAULT 'standard', version int);
CREATE TABLE group_member (workspace_id, group_id, node_id, added_by, added_at,
  PRIMARY KEY (workspace_id, group_id, node_id));          -- composite FKs to group and node, cascade
```
**Shared rule checker (as built in M1.4, `graph/rules.py`).** One checker validates every relationship write: create, update, individual restore, the `graph.restore_node` cascade and association create-with-participants. Future imports and Change Sets (ADR-0004) go through the same commands. Under the sorted advisory locks of §6.3 it checks, in order:
- endpoint types are in the allowed lists (`endpoint_not_allowed`);
- self-loop policy (`self_loop_not_allowed`);
- context: allowed only when the type has `context_types` and the context node's type is listed, otherwise 422 `context_not_allowed` at `["body","context_node_id"]`; a newly set context must be active (`node_archived`). Archiving a context node keeps existing references (the row shows "(archived)");
- cardinality (`cardinality_violation`, §6.3);
- duplicates under `reject_overlapping` (`duplicate_relationship`, §6.3).

For symmetric types `source_id < target_id` (stored once and shown from both ends). Still to come: strength key or range against the scale, and strength rejected when the scale is `none` (S04, M1.7); for AI-origin writes, strength set only when the user stated it (ADR-0006), recorded through `strength_basis`.

**Association display (as built in M1.4, migration 0017).** An Assignment is a normal node with `ASSIGNED_PERSON` and `ASSIGNED_TO` edges (the association is the source).
- **Create.** `graph.create_node` takes `participants: [{role_key, node_id}]` (at most 20; association types only, else 422 `not_an_association` at `["participants"]`; an unknown role is `unknown_participant_role`). In one transaction it creates the node and one relationship per participant through the rule checker; a rule violation is reported at `["participants", i, "node_id"]` and nothing is written. The audit event lists the node and every relationship in `target_ids`, with `field_keys` including `participants`.
- **Incomplete flag.** `NodeOut.missing_participants` lists the required role keys without an *active* participant relationship (ended ones still count). It is computed at read time and never stored in `is_draft`, so it cannot go stale when a relationship is ended, deleted or archived. `NodeOut.participants` lists `{role_key, label, node, relationship_id}`.
- **Derived display name.** `display_name` is optional on create for association types only (others: 422 `required` at `["display_name"]`). When omitted it is derived once as `"<slot 1 name> – <slot 2 name>"` (en dash), which needs exactly one participant in each slot (otherwise 422 `display_name_required`). It is then an ordinary, editable name. **No laundering (§12):** if either slot participant is Internal Only, the association is created `internal_only`.
- **Collapsed edge.** `NeighbourhoodNode.collapse = {source_id, target_id, edge_ids}` (read function `association_collapse`) is set when the association has exactly one active participant in each display slot; otherwise `null` and it shows as a node. The client collapses only when both ends are in view and never the focused node.

**As built in M1.3 (migrations 0011 and 0012).**
- `node.archive_batch_id` and `relationship.archive_batch_id` name the cascade unit of one `graph.archive_node`. The node and every relationship that was active when it was archived share one fresh batch ID. A CHECK (`archive_batch_id IS NULL OR lifecycle = 'archived'`) keeps a batch on archived rows only. Relationships archived on their own (`graph.archive_relationship`) carry no batch, and `graph.restore_relationship` clears it. Restore semantics are in §5.6.
- `node_alias` is shipped without `is_personal_data` (deferred to M3.4 with the deletion ledger). Aliases are not claims: `octopus_app` has SELECT, INSERT and DELETE under member RLS. Aliases carry no distribution of their own: at egress (exports, notifications, handovers, AI context; M1.6/M2) an alias inherits its node's record distribution, so an Internal Only node's aliases are Internal Only too. Commands replace the whole list (at most 20, each 1–300 characters, no control characters); the replacement happens when the exact alias texts change, so a case- or spacing-only edit is saved, and an identical list is a no-op with no audit event. Two aliases with the same name key, or an alias whose key equals the node's display name, give 422 `duplicate_alias` at `["aliases", i]`. Reads order by `lower(alias), id`. Audit records the field key `aliases`, never alias text.
- `octopus_name_key(text) = lower(regexp_replace(btrim($1), '\s+', ' ', 'g'))` (`IMMUTABLE STRICT`) is the single name-normalisation rule. It backs `node_name_key_idx (workspace_id, node_type_id, octopus_name_key(display_name))`, `node_alias_key_idx`, the per-node alias uniqueness index, and the candidate query in §7.3. Python never re-implements it.
- Record-level distribution on nodes: create takes `distribution` (`null` = type default; below the default → 422 `distribution_below_default`); update may upgrade `standard → internal_only` (editor, audited as `distribution`), and any downgrade returns 403 `forbidden_action` for every role and origin until `governance.downgrade_distribution` (§12, M1.12).

### 5.4 Evidence
```sql
CREATE TABLE evidence (workspace_id, id,
  source_type text NOT NULL,          -- open list: note, document_ref, meeting_record, link, capture_text, import_file
  title text, body text,              -- body may contain personal data
  reference text,                     -- URL or document reference
  author_user_id uuid NOT NULL, observed_on date, observed_precision text,
  distribution distribution NOT NULL DEFAULT 'standard', origin claim_origin NOT NULL,
  body_tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(title,'')||' '||coalesce(body,''))) STORED,
  version int, created_at, created_by);

CREATE TABLE evidence_link (workspace_id, id, evidence_id uuid NOT NULL,
  node_id uuid, relationship_id uuid, property_value_id uuid, badge_assignment_id uuid, assessment_id uuid,
  span_start int, span_end int,        -- code-point offsets into evidence.body (capture)
  created_by, created_at,
  CHECK (num_nonnulls(node_id, relationship_id, property_value_id, badge_assignment_id, assessment_id) = 1)
  -- each arc: composite FK ON DELETE CASCADE
);
```

### 5.5 Assessment (C06)
```sql
CREATE TABLE assessment (workspace_id, id, dimension_id uuid NOT NULL,
  target_node_id uuid, target_relationship_id uuid,
  context_node_id uuid, context_relationship_id uuid,
  value_key text NOT NULL, confidence numeric(3,2) NOT NULL, basis text,
  author_user_id uuid NOT NULL, expires_on date NOT NULL, challenge_reason text,
  claim_type claim_type NOT NULL DEFAULT 'assessment' CHECK (claim_type = 'assessment'),
  distribution distribution NOT NULL DEFAULT 'internal_only' CHECK (distribution = 'internal_only'),
  origin claim_origin NOT NULL CHECK (origin IN ('manual','import')),   -- AI never authors (5.6)
  verification, lifecycle, superseded_by_id, recorded_at, version,
  CHECK (num_nonnulls(target_node_id, target_relationship_id) = 1),
  CHECK (num_nonnulls(context_node_id, context_relationship_id) = 1));  -- context mandatory
```
- **Evidence or basis is required.** This is a cross-table rule, enforced by a `DEFERRABLE INITIALLY DEFERRED` constraint trigger: `basis IS NOT NULL OR EXISTS evidence_link`. The handler checks the same rule first to give a friendly error.
- When AI records a statement the user explicitly made, it uses `origin='manual'` with `author_user_id` set to that user. The audit row carries `actor_kind='ai_for_user'`.
- When assessments are disabled, reads filter them out in the service layer and in the AI tool layer, and create commands are rejected.

### 5.6 History, merge and deletion support
```sql
CREATE TABLE claim_history (workspace_id, id, target_table text, target_id uuid, target_version int,
  snapshot jsonb NOT NULL,             -- prior row state for in-place edits (values may be personal data)
  reason text CHECK (reason IN ('correct_in_place','dimension_change','end','archive','merge_move')),
  command_id uuid, created_by, created_at);
CREATE TABLE node_redirect (workspace_id, from_node_id, to_node_id, merge_id, PRIMARY KEY (workspace_id, from_node_id));
CREATE TABLE merge_record (workspace_id, id, survivor_id, merged_id, manifest jsonb,   -- IDs only (§11)
  status text CHECK (status IN ('applied','reverted')), performed_by, performed_at, reverted_by, reverted_at);
CREATE TABLE tombstone (workspace_id, id, target_kind text, target_id uuid, reason text
  CHECK (reason IN ('error_correction','personal_data','retention','close_out')),
  field_keys text[], legal_reference text, requested_by uuid, deleted_at timestamptz);  -- no content
```
**Edit semantics (G12).** Changing a claim's *content* (value, validity, context, strength, display name) uses one of two modes:
- `supersede`: a new row is created and the old row becomes `superseded` with `superseded_by_id`. This is **mandatory** when the old claim has evidence links or known validity, and for any AI overwrite.
- `correct_in_place`: allowed only otherwise. The prior state goes to `claim_history`.

Dimension-only changes are in place with a snapshot:
- verification, reconfirm (`last_confirmed_at`) and distribution upgrade are in place
- claim type is in place but consequential for AI

End relationship = set `valid_to` in place with snapshot (`reason='end'`). Delete = hard delete + tombstone (§13).

**End, edit and delete relationships (as built in M1.4, migrations 0015 and 0016; plan decision 6).** All three are editor commands with `ai_exposure="confirmation"` and `lock="share"`, and require `If-Match`. `claim_history` and supersede for relationship edits are still M1.6 (G12); until then the audit event, which holds field keys only, is the record.
- **End** (`POST …/relationships/{id}/end`, `graph.end_relationship`) sets `valid_to` in place from a dated bound (`{date, precision}`); lifecycle stays `active`, so the relationship stays visible as of past dates. "Ended on an unknown date" is not representable. A known end already set gives 422 `relationship_already_ended` (correct it with edit); an end before `valid_from` gives `range_order` at `["body","valid_to"]`; an archived relationship gives `relationship_archived`. Audit `field_keys = ["valid_to"]`.
- **Edit** (`PATCH …/relationships/{id}`, `graph.update_relationship`) corrects `validity` and/or `context_node_id` in place. Fields not sent are kept, `context_node_id: null` clears the context and `validity: null` is 422. Type and endpoints stay immutable (retarget = delete + create). The rule checker reruns with the row itself excluded. Editing a relationship whose type is archived is allowed (a correction makes no new instance); create and individual restore still refuse an archived type. A no-op writes no audit event. It is `confirmation` because every field it changes overwrites a claim (ADR-0006).
- **Delete** (`POST …/relationships/{id}/delete`, `graph.delete_relationship`, error correction) needs `confirm: true`, otherwise 409 `confirmation_required`, code `preview_required`; the preview is the relationship as read at the `If-Match` version. The hard delete runs through `octopus_delete_relationship(uuid) RETURNS boolean`, a `SECURITY DEFINER` function in the 0013 style (member of the active workspace plus `editor`/`admin` role, pinned `search_path`, EXECUTE for `octopus_app` only); `octopus_app` still has no DELETE grant. Archived relationships can be deleted. The audit event has the relationship ID in `target_ids`. Tombstones are M3.4; undo is M1.11.
- **Node delete and contexts.** Deleting a node that is the context of any relationship gives 422 `node_used_as_context` with `conflicting_ids` (at most 10); nothing changes. `node_impact` carries `context_relationship_count` (outside the fingerprint) so the dialog can explain before the user confirms.

**Archive cascade and node delete (M1.3, migration 0011).**
- Archive: `graph.archive_node` gives the node a fresh `archive_batch_id` and archives every *active* incident relationship into it.
- Restore: `graph.restore_node` reactivates the batch's relationships whose other endpoint is active. A relationship whose other endpoint is still archived moves to that node's batch, so it returns exactly when both ends are active. A relationship never moves to a NULL batch: an archived neighbour without a batch first gets a fresh one. Batch reassignment changes no lifecycle, so it bumps no version and is not audited; the restore audit event lists only the node and the relationships it reactivated.
- Backfill (migration 0011): CP3-era archived nodes got batch IDs, and active relationships next to an archived node were archived into that node's batch. The backfill ran in the migration, outside `dispatch()`, so it wrote **no audit events**; affected relationships show `version` bumped and `archived_at` copied from the node.
- Relationships archived individually carry no batch and stay archived. A CHECK allows a batch only on archived rows.
- Delete: `graph.delete_node` needs the `node_impact` preview `fingerprint`. Without it the command answers `409 confirmation_required`, code `preview_required`; with a fingerprint that no longer matches, code `preview_stale`.
- The hard delete runs through `octopus_delete_node(uuid)`, a `SECURITY DEFINER` function that requires membership of the active workspace context and, since migration 0013 (defence in depth), the `editor` or `admin` membership role; a viewer's own session calling it directly gets `insufficient_privilege`. `octopus_app` has EXECUTE on it but still no DELETE grant.
- The preview `node_impact` (`GET …/nodes/{id}/impact`) lists every incident relationship in any lifecycle (capped at 100 rows), `relationship_count`, `active_relationship_count` and `evidence_count` (always 0 until evidence exists, M1.6). Its `fingerprint` is SHA-256 hex over the node ID, the node version and the sorted `(relationship id, version)` pairs. The command recomputes it under the node's `FOR UPDATE` lock, so a relationship created after the preview can never be deleted unseen. Nothing is deleted on a refusal.
- `octopus_delete_node` deletes the incident relationships, then the node (`property_value` and `node_alias` cascade), and returns the deleted relationship IDs. The audit event has `target_ids = [node_id, *relationship_ids]` and `field_keys = []`. Deleting an archived node is allowed. `graph.delete_node` is editor (§4.2 "Delete (error correction)"), `ai_exposure="confirmation"`, `lock="share"`.
- Until the tombstone arrives (M3.4), the `graph.delete_node` audit event (IDs only) is the deletion record. Undo of delete is not offered (M1.11 undo covers reversible commands only).

Relationship `source_id`, `target_id` and type are immutable. To retarget, use delete (error) or end + create.

---

## 6. Temporal model

### 6.1 Columns (relationships and temporal property values)
```sql
valid_from date, valid_from_precision date_precision,   -- day|month|quarter|year
valid_from_status text NOT NULL DEFAULT 'unknown' CHECK (valid_from_status IN ('known','unknown')),
valid_to date, valid_to_precision date_precision,
valid_to_status text NOT NULL DEFAULT 'open' CHECK (valid_to_status IN ('known','open','unknown')),
CHECK ((valid_from_status = 'known') = (valid_from IS NOT NULL)),
CHECK ((valid_to_status = 'known') = (valid_to IS NOT NULL)),
validity daterange GENERATED ALWAYS AS (daterange(
   CASE WHEN valid_from_status = 'known' THEN valid_from END,
   CASE WHEN valid_to_status = 'known' THEN valid_to + 1 END, '[)')) STORED
```
- **As built in M1.4 (migration 0015).** `relationship` and `property_value` both have the six columns, with precision as `text CHECK IN ('day','month','quarter','year')` and CHECKs that a status is `known` exactly when its date and precision are set and that a known start is not after a known end. Only `relationship` has the generated `validity` range; `property_value` has none (as-of on properties is M1.10). The existing rows were backfilled by the defaults as unknown → open, without an UPDATE. The API shape is the M1.2 `date_range` JSON (`{"from": {date, precision} | {"status":"unknown"}, "to": {date, precision} | {"status":"open"} | {"status":"unknown"}}`) with the same `invalid_date` and `range_order` rules; omitted on create it defaults to unknown → open.
- **Temporal property values.** `graph.create_node` and `graph.update_node` take `property_validity: {key: validity}`. A key that is not a temporal definition of the type gives 422 `not_temporal`, an unknown key `unknown_property` (both at `["property_validity", key]`), and a validity with no value written and no active value `validity_without_value`. On update an omitted validity is copied from the current row; a changed validity alone supersedes the row with the same value. One active value per property remains ("the current value with its validity"); several values over time wait for M1.6/M3.2. `PropertyValueOut.validity` is present only for temporal definitions.
- Imprecise dates are normalised: `valid_from` is stored as the first day of its period and `valid_to` as the last day. For example, "March 2026" is stored as 2026-03-01 to 2026-03-31. Output converts `valid_to` back to its period's first day, so input and output round-trip.
- Unknown and open bounds both become infinite in `validity`. The status columns keep them apart for display and for certainty.
- **System time** is `recorded_at`, `created_at` and `updated_at`, plus `claim_history` and `audit_event`. There is no bitemporal engine (ADR-0003), and no feature may depend on keeping deleted personal data.

### 6.2 "As of" pattern
```sql
-- "Who led the Education AI Use Case in March 2026?"
SELECT r.source_id, r.id,
       CASE WHEN (r.valid_from_status = 'known' AND r.valid_from <= :d_end)
             AND (r.valid_to_status = 'open' OR (r.valid_to_status='known' AND r.valid_to >= :d_start))
            THEN 'definite' ELSE 'possible' END AS certainty   -- 'possible' = relies on an unknown bound
FROM relationship r
WHERE r.workspace_id = :ws AND r.relationship_type_id = :leads AND r.target_id = :use_case
  AND r.lifecycle = 'active' AND r.validity && daterange(:d_start, :d_end, '[]');
```
Superseded rows are excluded from "as of" because of the lifecycle filter. "As of" works on business validity, not on system time. Rows that rely on an unknown bound come back as "possible", and the AI reports them as unknowns.

**As built in M1.4 (single day).** `GET …/nodes/{id}/relationships?as_of=YYYY-MM-DD` keeps `lifecycle='active'` rows with `validity @> as_of` and adds `as_of_certainty` to each row:
- `possible` when a bound is unknown, or when `as_of` falls inside a coarse bound's own period (for example "from March 2026" asked on 10 March);
- otherwise `definite`.

Rows with unknown bounds are included and marked, never dropped; the UI tags them "Uncertain on this day". `as_of` together with `include_archived=true` gives 422 `as_of_excludes_archived` at `["query","as_of"]`. **"Ended"** (`ended` on relationship rows) means `valid_to_status='known' AND valid_to < current_date`; the database session timezone is pinned to UTC, so a relationship ended on day D counts as ended from D+1 (UTC). The neighbourhood and edge-set queries hide ended relationships (the canvas shows the present). Period questions ("during March") are M2 read tools over the same predicate; as-of on the graph with an "include unknown validity" toggle is M1.10.

### 6.3 Cardinality and duplicate enforcement
**Choice: handler validation under `pg_advisory_xact_lock`** at READ COMMITTED, not exclusion constraints and not SERIALIZABLE.
- The lock key is `hashtextextended(workspace_id||':'||relationship_type_id||':'||anchor_node_id, 0)`, taken for the source anchor (for `max_per_source`) and the target anchor (for `max_per_target`) in sorted order to avoid deadlocks.
- After taking the lock, the handler counts conflicting active rows:

| Scope | Conflicting set |
|---|---|
| `global` | same type + anchor, `lifecycle='active'` |
| `per_active_period` | the above, and `validity && new.validity` |
| `per_context_node` | the above, same `context_node_id` (NULL is its own bucket), and `validity && new.validity` (L3, accepted) |

- A violation is rejected for direct commands (S08, with the conflicting IDs). In Change Sets it becomes a **contradiction** marker, offering supersede, keep both (requires non-overlapping validity) or reject.
- Duplicates: same type, endpoints and context with overlapping validity are flagged (`conformance_issues: duplicate_of:<id>`) or rejected, per `duplicate_policy`.
- Why not exclusion constraints: they only cover max = 1 and need type rules copied onto rows. They would also block keeping legacy rows after a cardinality is tightened (spec §5.7 requires keep and flag). SERIALIZABLE would add retry storms during Change Set apply, whereas advisory locks serialise only the affected anchor.

Example: REPORTS_TO(Demo FDE A → Demo PM, context Education Ontology). A second active REPORTS_TO from Demo FDE A with the same context and overlapping validity is rejected. One with context "Other Project" is accepted.

**As built in M1.4 (migration 0016; plan decision 8).**
- **Lock order.** Every relationship command locks the relationship row `FOR UPDATE` (when it targets one), then the node rows, then the advisory anchors. `archive_node` and `delete_node` lock nodes first, so a rare deadlock against them is detected by PostgreSQL and surfaces as 409 `version_conflict`.
- **Duplicate participants.** The same node may hold the same participant role twice only when that role's relationship type duplicate policy allows it (`allow` or `flag_overlapping`; `reject_overlapping` refuses it as `duplicate_relationship`).
- **Lock keys.** `rules.lock_relationship_anchors` takes `pg_advisory_xact_lock(hashtextextended(key, 0))` for every key in sorted order: the pair key `<ws>:<type>:<low id>:<high id>` always, `<ws>:<type>:src:<source id>` when `max_per_source` is set and `<ws>:<type>:tgt:<target id>` when `max_per_target` is set. Multi-row commands (restore cascade, association create) lock all keys first, then check rows in `id` order; any violation fails the whole command.
- **The 0007 unique index is gone.** Migration 0016 dropped `relationship_active_unique_idx` (one active relationship per type and pair), because S08 and Appendix A need several active same-pair rows (other periods, other contexts). The checker is the only enforcement; two concurrent writers on one anchor serialize on the lock (proven with two connections). The 0016 downgrade recreates the index and fails loudly if duplicates exist. Deadlocks and serialization failures answer 409 `version_conflict` in `dispatch()`.
- **Unknown bounds are infinite**, so they always overlap: a rule can never be bypassed by leaving dates unknown.
- **`global` counts ended rows too**: they are still `active` claims. A time-varying role should use `per_active_period`.
- **Errors.** A cardinality violation is 422 `cardinality_violation` with `conflicting_ids` and the extras `scope`, `side` (`source` | `target`) and `max`. A duplicate under `reject_overlapping` is 422 `duplicate_relationship` with `conflicting_ids`. A duplicate is the same type, the same (canonical) endpoints, the same context and overlapping validity.
- **Flag.** Under `flag_overlapping` the write succeeds and `RelationshipOut` / `NodeRelationshipOut` expose `possible_duplicate_ids` (at most 10), computed at read time, so the flag disappears by itself when the other row ends, moves or is deleted. No `conformance_issues` column is written.
- **Not yet:** cardinality on symmetric types; the contradiction marker in Change Sets (M1.8); keep-and-flag after tightening (M1.9 migrations).

---

## 7. Traversal and search

### 7.1 Neighborhood (depth ≤ 3, node cap, hub guard)
```sql
WITH RECURSIVE adj AS (                    -- undirected view over filtered edges
  SELECT r.id rel_id, r.source_id a, r.target_id b FROM relationship r
   WHERE r.workspace_id=:ws AND r.lifecycle='active'
     AND (:types::uuid[] IS NULL OR r.relationship_type_id = ANY(:types))
     AND (:as_of::date IS NULL OR r.validity @> :as_of)
  UNION ALL SELECT r.id, r.target_id, r.source_id FROM relationship r WHERE /* same filters */
), walk(node_id, depth) AS (
  SELECT :start::uuid, 0
  UNION                                     -- UNION (not ALL): each (node, depth) at most once ⇒ ≤ 3N rows
  SELECT adj.b, w.depth + 1 FROM walk w JOIN adj ON adj.a = w.node_id
   WHERE w.depth < :depth
     AND (w.depth = 0 OR (SELECT count(*) FROM relationship x WHERE x.workspace_id=:ws
          AND x.lifecycle='active' AND (x.source_id=w.node_id OR x.target_id=w.node_id)) <= :hub_limit)
)
SELECT n.id, min(w.depth) AS depth FROM walk w
JOIN node n ON n.workspace_id=:ws AND n.id=w.node_id AND n.lifecycle='active' AND n.merged_into_id IS NULL
GROUP BY n.id ORDER BY depth LIMIT :node_cap + 1;   -- +1 ⇒ response flags "truncated"
```
- The edges among the returned nodes are fetched in a second query.
- Defaults: depth 2 (max 3), `node_cap` 500, `hub_limit` 200. Hubs are returned but not expanded, and are flagged `expandable`.
- `statement_timeout` is 2 s per traversal.
- Archived and merged nodes and non-active edges are excluded unless `include_archived`. Pending items come from the Change Set overlay only when `include_pending`.

### 7.2 Path search (length ≤ 4)
```sql
WITH RECURSIVE p(node_id, depth, rels) AS (
  SELECT :a::uuid, 0, ARRAY[]::uuid[]
  UNION ALL
  SELECT adj.b, p.depth+1, p.rels || adj.rel_id FROM p JOIN adj ON adj.a = p.node_id
   WHERE p.depth < :max_len AND p.node_id <> :b
) CYCLE node_id SET is_cycle USING visited
SELECT rels FROM p WHERE node_id = :b AND NOT is_cycle ORDER BY depth LIMIT :k;   -- k ≤ 10
```
The service runs this as a **bidirectional** search (depth ≤ 2 from each end, joined on the meeting node) when either endpoint's degree is above `hub_limit`. This avoids branching^4 blow-up. Both variants are behind the `GraphQuery` interface. The §10 performance targets of ARCHITECTURE decide whether the plain CTE is enough.

**As built in M1.5** (`graph/queries.py` `find_paths`, behind `GET …/graph/paths?from_id=&to_id=&max_length=4&limit=3&types=`; plan M1.5 decision 6). No schema change.
- **No recursive CTE.** It is a bidirectional breadth-first search in Python: one indexed query per level (the neighbourhood's edge query with the relationship ID), always from the smaller frontier (ties: the shallower side), until the two depths sum to `max_length`. Simple paths are then enumerated in memory over the collected relationships, pruned by distance to the target.
- **Graph walked:** current relationships only (`_SHOWN`: active, not ended) between active nodes, followed in either direction, with an optional relationship-type filter by key. Length counts relationships. Parallel relationships give distinct paths. An **association node is an ordinary hop** (person → assignment → project has length 2); the response's nodes carry the association's `collapse` reference, and the canvas highlights the collapsed ⬡ edge.
- **Bounds:** `max_length` 1–4 (`MAX_PATH_LENGTH`), `limit` 1–5 (`MAX_PATHS`, default 3), enforced in the function for every caller; each level is bounded by `TOTAL_NODES_BOUND` (2000); a frontier node other than the two ends with degree above `HUB_LIMIT` (200) is reached but not expanded: the two searches may meet at a hub but never walk through one. A side whose frontier holds only hubs is exhausted and the other side keeps expanding while the depths sum to at most `max_length` (so A–H–Y–B is found, meeting at H; A–H1–H2–B is not). Enumeration stops after `limit` paths or `PATH_CANDIDATE_BOUND` (1000) partial paths; a length cut short by that bound is dropped, so every listed length is complete; the 2 s `statement_timeout` maps to 503 `traversal_timeout`.
- **Ordering:** shortest first, then by the node ID sequence, then by the relationship ID sequence (compared as strings), so results are deterministic.
- **`truncated`:** true when a hub was not expanded or a bound was hit. A path within `max_length` may then exist that is not listed; an empty, truncated result means "not found within the search limits", never "not connected" (unknown is not zero).
- **Known recall limit:** a side whose frontier empties (or that only had hubs left) stops expanding, so a path whose hub sits partway along one side (e.g. A–H–Y1–Y2–B at length 4) can be missed; `truncated` is then true. Improve only if pilot questions need it.
- **Errors:** a missing or foreign end is 404 `not_found`, byte-identical to a random ID; an archived end is 422 `node_archived`; equal ends are 422 `same_endpoints`; out-of-range bounds 422 `out_of_range`; an unknown type key 422 `unknown_relationship_type`. It is a member read: no policy row, no audit.
- **Response:** `GraphPaths{from_id, to_id, max_length, paths[{node_ids, relationship_ids}], nodes, edges, truncated}`, where `relationship_ids[i]` joins `node_ids[i]` and `node_ids[i+1]`, and `nodes`/`edges` cover every element on the paths so the canvas can add those outside the view.
- **Deferred:** `as_of` (M1.10); the 5k-node p95 measurement against ARCHITECTURE §10 (M1.12); a whole-request deadline or rate limit for graph reads (paths, neighbourhood), needed before M2 AI tools call them in loops (M1.12); the M2 tool's `steps[{node_id, rel_id, direction}]` shape and the association projection for AI (M2).

### 7.3 Search and entity matching
`node_search(workspace_id, node_id, term, term_norm, term_kind ∈ display_name|alias|match_key, is_personal_data)` is maintained by the same command handlers, in the same transaction, as the node, alias or match-key value. It is derived and rebuildable, and a consistency check runs in CI and nightly.
```sql
-- Required extensions (all used): pg_trgm (similarity), unaccent (normalisation),
-- btree_gist (uuid in GiST validity index), btree_gin (uuid in trigram GIN index)
CREATE EXTENSION pg_trgm; CREATE EXTENSION unaccent; CREATE EXTENSION btree_gist; CREATE EXTENSION btree_gin;
CREATE FUNCTION f_norm(text) RETURNS text IMMUTABLE PARALLEL SAFE LANGUAGE sql
  AS $$ SELECT lower(public.unaccent('public.unaccent', $1)) $$;
CREATE INDEX node_search_trgm ON node_search USING gin (workspace_id, term_norm gin_trgm_ops);  -- btree_gin for uuid
CREATE INDEX node_search_fts  ON node_search USING gin (to_tsvector('simple', term));

-- Candidate query (duplicate warning G11, capture matching C02)
SELECT set_config('pg_trgm.similarity_threshold', '0.4', true);
SELECT n.id, n.display_name, n.node_type_id,
       bool_or(s.term_norm = f_norm(:q)) AS exact, max(similarity(s.term_norm, f_norm(:q))) AS score
FROM node_search s JOIN node n ON n.workspace_id=s.workspace_id AND n.id=s.node_id
WHERE s.workspace_id=:ws AND s.term_norm % f_norm(:q) AND n.merged_into_id IS NULL
  AND (:type IS NULL OR n.node_type_id=:type)
GROUP BY n.id ORDER BY exact DESC, score DESC LIMIT 10;
```
- **As built in M1.3 (exact name key, no extensions).** `node_search` and the trigram query above arrive with M1.10 search. Until then the duplicate check (`find_possible_duplicates`, shared by `graph.create_node` and `GET …/nodes/possible-duplicates`) matches the candidate's display name and aliases against active nodes of the same type by equality of `octopus_name_key` (§5.3), on display name or alias, at most 10 candidates. Archived nodes are not candidates. The check runs on create only: a rename, an alias edit and a restore are not checked, so restoring an archived node whose name an active node now uses gives no warning (G11 is a create-time warning). M1.10 replaces the match with trigram/unaccent similarity behind the same signature. An empty result means "no match found", never "unique".
- Relationship-label search (G05) matches `forward_label` and `inverse_label` on the small `relationship_type` table.
- The 'simple' text-search config is language-agnostic, which suits multilingual names.

### 7.4 Relational vs graph store (workload tradeoff)
At this size, PostgreSQL handles a depth-2 ego network (≤500 nodes from a 5k-node graph) and paths of length ≤4 in the millisecond range with indexed adjacency. Neo4j's native traversal only pays off at depths and sizes we do not have.

PostgreSQL also covers what a graph store would complicate:
- **Change Set apply:** one ACID transaction including audit, instead of cross-store 2PC or an outbox with reconciliation.
- **Isolation:** RLS plus composite FKs, instead of a second security model that would double the SEC03 tests.
- **Personal-data deletion:** one store and its indexes, instead of two stores and their backups.
- **Operations:** one backup/restore and one migration tool.

Dual storage is rejected. The exit ramp is ARCHITECTURE §5.2 (`GraphQuery` interface, possibly Apache AGE). Any future read replica of the graph must be a rebuildable projection fed by the outbox of applied commands, with PostgreSQL as the system of record.

---

## 8. Change Sets

```sql
CREATE TABLE change_set (workspace_id, id,
  source text NOT NULL,          -- open list: manual, ai_command, ai_inference, capture_text, import_csv, schema_migration
  proposer_user_id uuid NOT NULL, ai_conversation_id uuid, rationale text,
  source_text text,              -- capture note / CSV rows; personal data; retention-bound
  source_distribution distribution NOT NULL DEFAULT 'standard',  -- anti-laundering input (§12)
  state text NOT NULL CHECK (state IN ('draft','in_review','applying','applied','partially_applied',
                                       'rejected','abandoned','reverted')),
  reverts_change_set_id uuid,    -- compensating Change Set
  expires_at timestamptz,        -- retention for rejected/abandoned
  version int, created_at, updated_at);

CREATE TABLE change_set_item (workspace_id, id, change_set_id, ordinal int NOT NULL,
  command_name text NOT NULL, command_schema_version int NOT NULL,
  payload jsonb NOT NULL,        -- command input; references as {"$ref":"tmp:n1"} or real IDs
  temp_id text,                  -- "tmp:n1" if the item creates an entity
  depends_on uuid[] NOT NULL DEFAULT '{}',   -- derived from $refs plus explicit
  claim jsonb NOT NULL,          -- {"claim_type":"fact","origin":"ai_extracted","verification":"unverified","distribution":"standard"}
  source_spans jsonb NOT NULL DEFAULT '[]',  -- [{"start":120,"end":168}] code points into source_text
  match_decision jsonb,          -- {"kind":"existing|new|ambiguous","node_id":…, "candidates":[{"node_id":…,"score":0.82}]}
  duplicate_refs jsonb NOT NULL DEFAULT '[]', contradiction_refs jsonb NOT NULL DEFAULT '[]',
  contradiction_resolution text CHECK (contradiction_resolution IN ('supersede','keep_both','reject')),
  rationale text, base_versions jsonb NOT NULL DEFAULT '{}',   -- {"<target id>": version | "absent"}
  state text NOT NULL CHECK (state IN ('proposed','approved','rejected','blocked','stale','applied','failed')),
  state_reason text,             -- e.g. "blocked: depends on rejected item #3"
  dependency_group int,          -- computed at apply (connected components of approved items)
  result jsonb,                  -- {"created":{"tmp:n1":"<uuid>"}}
  error jsonb, version int NOT NULL DEFAULT 1,
  UNIQUE (workspace_id, change_set_id, ordinal));

CREATE TABLE change_set_approval (workspace_id, id, change_set_item_id, item_version int,
  approver_id uuid, fingerprint bytea NOT NULL, approved_at timestamptz);
```
- **Fingerprint** = `sha256(JCS({item id, item version, command_name, command_schema_version, payload, claim, base_versions, contradiction_resolution}))`. Any edit bumps `version`, so the old approval no longer matches and is ignored.
- **Apply:**
  1. Take `SELECT … FOR UPDATE` on the change_set row.
  2. Recheck the approver's role (current membership).
  3. Recompute fingerprints.
  4. Resolve temp IDs in `ordinal` order.
  5. Revalidate against current state. Items whose base versions moved become `stale` and need re-review.
  6. Execute each dependency group in its own transaction through the **same command handlers**, with item `state→applied` written in that transaction. A retried or concurrent apply skips applied items, which makes apply exactly-once.
- **Dependency rule:** rejecting an item marks transitive dependents `blocked` with a reason.
- **Retention:** rejected or abandoned sets are hard-deleted after `retention_policy[rejected_change_set]` days, with the deletion recorded. Applied sets are kept with workspace retention for undo and provenance. Their `source_text` is purged after `retention_policy[change_set_source_text]` days unless the note became evidence.
- **Visibility:** all Change Sets, including pending items, are readable by every workspace member (shared visibility). Review actions follow the role matrix.
- **Evidence for capture:** applying a capture set auto-adds an `evidence.create` item (the note) and `evidence_link` items with spans to each applied claim (C01).

---

## 9. Perspectives

```sql
CREATE TABLE perspective (workspace_id, id, owner_user_id uuid NOT NULL,
  visibility text CHECK (visibility IN ('personal','shared')), name text NOT NULL,
  definition jsonb NOT NULL, definition_schema_version int NOT NULL, version int);
```
`definition` is validated by `PerspectiveDefinitionV1` (Pydantic, `extra='forbid'`). Its JSON Schema is exported so that AI can generate perspectives later. It holds **IDs, keys and settings only, never facts**:
```json
{
  "focus": {"node_ids": ["5b0e…"], "depth": 2},
  "filters": {
    "node_type_keys": ["person", "project", "assignment"],
    "relationship_type_keys": ["reports_to", "leads", "assigned_person", "assigned_to"],
    "badge_keys": [], "group_ids": ["c41d…"],
    "project": {"node_id": "9f2a…", "mode": "related_or_context"},
    "claim": {"claim_type": ["fact", "observation"], "verification": ["verified", "unverified"],
              "lifecycle": ["active"], "distribution": null},
    "as_of": "2026-03-15", "include_archived": false, "include_pending": false
  },
  "layout": {"algorithm": "fcose", "positions": {"5b0e…": {"x": 120.5, "y": -40, "pinned": true}}},
  "visual": {"collapse_associations": true, "strength_width": {"sponsors": {"low": 1, "medium": 2, "high": 4}},
             "color_by": "node_type", "label_mode": "display_name"}
}
```
Dangling IDs (deleted or merged) are resolved through `node_redirect` on read or ignored. Layout is never a fact, and deleting a perspective never touches the graph. **Unsaved canvas state lives in browser session storage only** (ARCHITECTURE §1a). Only explicitly saved perspectives are persisted, so `name` is `NOT NULL`.

---

## 10. Schema evolution

All ontology changes are commands. Safe changes apply directly (admin). Migration changes create a `schema_migration` Change Set whose preview lists affected counts and record IDs.

| Change | Mechanics |
|---|---|
| Add optional property, rename label, add option, widen endpoints | Update definition + revision; no data touched |
| Make required | Preview the count of non-draft nodes missing the value; on apply those nodes become `is_draft=true` with issue `missing_required:<key>`. Nothing is rejected retroactively. Making a property optional again recomputes `is_draft = saved_as_draft OR NOT complete` |
| Change datatype | Preview runs the coercion per value: convertible values are superseded with the coerced value (the original stays in the superseded row), and the rest stay as they are, `non_conforming:datatype_mismatch` |
| Narrow endpoints or cardinality | Violating relationships listed and kept, flagged `non_conforming:endpoint` / `cardinality` |
| Remove option or property in use | `deprecated=true` / `deprecated_at`; values readable and flagged `deprecated_option`; new writes rejected |
| Archive type | `archived_at`; no new instances; existing nodes readable and flagged |
| Change node type (S09) | Preview maps old→new property keys with compatible datatype; mapped values move by supersede, unmapped values stay attached and flagged `def_not_on_type` |
| Merge two types | = bulk type change Change Set |

**Conformance computation:** a pure function `check(value_row, current_defs) → issues[]` runs (1) on every write, and (2) after a migration applies, **not inside the apply transaction**:
- The migration Change Set's apply commits the definition change, and any supersede-based coercion or type moves, as its dependency groups. In the same transaction it enqueues a `conformance_recompute` job (args: workspace ID, ontology revision, definition IDs).
- The job scans the affected rows in keyset order (`id > cursor`) in batches of 500. Each batch commits its `conformance` updates together with the job's `progress.cursor`, so a crash resumes from the last cursor and re-running a batch is idempotent.
- On finish it writes a completion marker: `ontology_revision.conformance_completed_at`, plus a content-free audit event.
- Until the marker exists, the UI and insights show "conformance check in progress" for that revision instead of presenting flags as complete.
- Issue payloads are codes and keys only.

---

## 11. Merge and entity resolution

**Resolution:** the candidate query (§7.3) gives a match decision: an exact or strong match uses the existing node, an ambiguous match goes to the reviewer, and no match proposes a new node with a duplicate warning. The merge preview shows moved relationships, resulting self-loops, new duplicates and property conflicts.

**Merge `X → S`:** one admin command in one transaction:
1. Repoint X's relationships (`source_id`/`target_id`/`context_node_id`) to S, keeping relationship IDs. Relationships that become self-loops are archived unless the type allows them.
2. Move property values, evidence links, badge assignments, group memberships and aliases. X's display name becomes an alias of S.
3. For each single-valued property conflict, the preview offers: keep S's value (X's moves as `superseded` by S's), take X's, or keep both with validity. **Nothing is dropped.**
4. Set `X.merged_into_id = S`, insert `node_redirect(X→S)`, and path-compress older redirects that pointed to X.
5. Write `merge_record.manifest`: an ID-only list of each moved row with its original column (`{"relationship":[{"id":…,"side":"source"}], "property_value":[…], "conflicts":[{"key":"…","resolution":"keep_survivor"}]}`).
6. Write the audit event.

**Unmerge** replays the manifest in reverse for rows that still exist and clears the redirect. Rows created on S after the merge stay on S and are listed for review. Lookups by ID go through `node_redirect` within the workspace only; under RLS a foreign or deleted ID returns the same 404.

---

## 12. Distribution and effective classification

Effective classification is computed at **egress** by SQL views that the egress service uses, never by the UI:
```sql
CREATE VIEW v_effective_distribution_pv WITH (security_invoker = true) AS
SELECT pv.workspace_id, pv.id AS property_value_id,
       GREATEST(pv.distribution, pd.distribution_default,
                COALESCE(nt.distribution_default, rt.distribution_default),
                COALESCE(ev.max_dist, 'standard')) AS effective
FROM property_value pv JOIN property_def pd ON (pd.workspace_id, pd.id) = (pv.workspace_id, pv.property_def_id)
LEFT JOIN node_type nt ON (nt.workspace_id, nt.id) = (pd.workspace_id, pd.node_type_id)
LEFT JOIN relationship_type rt ON (rt.workspace_id, rt.id) = (pd.workspace_id, pd.relationship_type_id)
LEFT JOIN LATERAL (SELECT max(e.distribution) max_dist FROM evidence_link l
                   JOIN evidence e ON (e.workspace_id, e.id) = (l.workspace_id, l.evidence_id)
                   WHERE l.workspace_id = pv.workspace_id AND l.property_value_id = pv.id) ev ON true;
-- analogous views (all security_invoker) for node, relationship, badge_assignment, group, evidence;
-- assessment is constant 'internal_only'
```
Additional distribution sources (fix for derived and auxiliary content):
| Element | Effective classification |
|---|---|
| Node display name derived by a `display_name_rule` | `node.display_name_distribution` = max of the source property values' effective classification. The handler recomputes it whenever the name is recomputed. The node's effective classification includes it, so an Internal Only-derived name never leaves |
| Badge assignment | max(assignment record, `badge_def.distribution_default`, evidence, container) |
| Group and its membership list | `group.distribution` (name and description may be sensitive) and the members' own effective classification |
| Evidence | `evidence.distribution`. A link inherits nothing downward; the target's effective classification includes it |
| Collapsed association edge | max(association node, its participant relationships, both displayed endpoints) |
| Association participant definitions, assessment dimensions | `association_participant_def.distribution_default` is used for template export; **assessment dimensions are always excluded** from template export and client handover (hard rule) |
- **Container rule:** an element leaves only if it is `standard` itself and so are its container (the node or relationship) and both endpoint nodes of an exported relationship.
- **Anti-laundering defaults (command layer):**
  - every create command receives `derived_from_distribution` from its context: the Change Set `source_distribution`, the maximum over evidence attached in the same item group, or the AI-turn taint (any Internal Only input read in the turn)
  - the record's `distribution` defaults to that maximum and to the type default
  - a lower value supplied by AI is rejected, and one supplied by a user raises a confirmation
- **Downgrade:** the internal_only→standard change on a **record** is the separate admin command `governance.downgrade_distribution` (reason required, audited, admins notified; M1.12). It is not registered as an AI tool, and a test asserts this. A **definition-default** downgrade (node type, property definition, relationship type) goes through the `ontology.update_*` commands with `confirm: true`, a required `reason` (stored in `distribution_default_downgrade`, never in the audit log) and a notification to every administrator; it is manual only (AI gets `403`). See §3.1.

---

## 13. Personal-data deletion and redaction

| Where values live | Deletion or redaction action |
|---|---|
| `node.display_name`, `node_alias`, `node_search` | delete the node (cascade), or redact the field by superseding with a placeholder and purging the predecessors |
| `property_value` (active + superseded) | hard delete the rows; cascades to their `evidence_link` |
| `relationship` (+ its values, `strength_basis`) | hard delete (cascade) |
| `assessment.basis`, `value_key` | hard delete |
| `evidence.body/title` | delete evidence, or redact spans (body rewritten, `version+1`, links' spans recomputed or dropped) |
| `claim_history.snapshot` | delete rows where `target_id ∈ deleted set`; for free-text mentions, redact matching snapshot fields |
| `change_set.source_text`, `change_set_item.payload` | replace values with `{"$redacted":true,"tombstone_id":…}` (keys kept so the structure stays valid); delete rejected sets outright |
| `perspective.definition` | remove deleted IDs from positions and filters |
| `ai_message.content` (via the `app.subject_rights` path, §2.4) | delete or redact the messages; the conversation row stays if other content remains |
| `idempotency_key.response_ref`, `undo_token.inverse_command` | delete rows that reference the deleted targets (short TTL anyway) |
| `jobs.job.args` / `progress` | IDs only by design; cancel pending jobs that target deleted rows |
| Egress artifacts (`egress_event.artifact_uri`, files in export storage) | delete the artifact objects that contain the subject; set `artifact_deleted_at`; the `selection` (IDs) stays |
| `audit_event` | **untouched**: IDs and field keys only |

**Flow** (`governance.personal_data_search` → preview → `governance.personal_data_delete`, admin only, manual only):
1. Locate the subject: the node ID(s) including merged ones, incident relationships and assessments, and evidence linked to them.
2. Find mentions with full-text and trigram search over `evidence.body_tsv`, `claim_history`, `change_set.source_text`, `change_set_item.payload::text` and long-text property values.
3. The admin selects the targets.
4. In one transaction: delete or redact, and write a `tombstone` per deleted target (kind, ID, field keys, legal reference; no content).
5. After commit, a job runs `VACUUM` on the touched tables to bound physical retention, and evicts AI caches.

The same applies in a frozen workspace (the freeze blocks normal commands, but not the governance ones).

### 13.1 Deletion ledger and backup restore
The in-database `tombstone` table is lost when an older backup is restored, so every deletion is also written to an **external deletion ledger**. The ledger holds no content.
- **Store:** WORM object storage in the same approved region: a bucket with Object Lock in compliance mode, retention ≥ the backup window plus margin, versioned, and no delete permission for the app identity. Only the API's ledger writer can `PUT`.
- **Entry** (JSON, one object per entry): `entry_id, prev_hmac, phase ∈ {intent, confirm, abort}, tombstone_id, workspace_id, target_kind, row_ids[], field_keys[], redaction_spans[{table,row_id,column,start,end}], deleted_at, hmac`.
  - `hmac = HMAC-SHA256(k_ledger, canonical(entry without hmac) ‖ prev_hmac)`, chained per workspace. The key is in the platform secret manager.
  - There are no values, names or legal free text. The legal reference stays in the DB `tombstone`.
- **Write protocol:**
  1. Write the `intent` entry **before** the DB commit.
  2. Commit the deletion transaction, which includes the `tombstone` rows with the same `tombstone_id`.
  3. Write the `confirm` entry after the commit. If the commit fails, write `abort`.
  - A reconciler job resolves dangling `intent` entries by checking whether the `tombstone_id` exists in the DB.
- **Restore procedure (runbook):**
  1. Restore into an **isolated instance** with no app traffic.
  2. Verify the ledger chain.
  3. Replay every `intent`/`confirm` entry (without `abort`) newer than the backup's timestamp, idempotently: deleting already-missing rows is a no-op, and replayed span redactions are skipped when the row version already matches. **If a span redaction cannot be replayed exactly** (the text differs), delete the whole row or field and tombstone it.
  4. Rebuild the derived indexes (`node_search`).
  5. Only then reopen the instance to traffic.
- **PITR/WAL** retention is set within the documented backup window, so no restore point outlives it.
- Retention and close-out deletions use the same ledger.

---

## 14. API resource shapes

All resources use stable keys, show inverse labels from the viewer's side, and return `version` for `If-Match`.

```json
// GET /api/v1/workspaces/{ws}/nodes/5b0e…
{ "id": "5b0e…", "type": {"id": "…", "key": "person", "label": "Person"},
  "display_name": "Demo FDE A", "aliases": ["FDE A"], "is_draft": false, "version": 4,
  "claim": {"claim_type": "fact", "origin": "manual", "verification": "verified", "lifecycle": "active",
            "distribution": "standard", "effective_distribution": "standard",
            "asserted_by": "u-1…", "recorded_at": "2026-12-01T09:00:00Z", "last_confirmed_at": null, "stale": false},
  "properties": {
    "seniority": {"id": "pv-7…", "state": "value", "value": "senior", "version": 2, "conformance": "ok",
                  "claim": {"claim_type": "observation", "verification": "unverified", "...": "..."},
                  "evidence_count": 1}
  },
  "badges": [{"id": "ba-1…", "key": "synthetic"}], "groups": [{"id": "c41d…", "name": "Steering committee invitees"}] }
```
Properties are absent when unknown. `GET …/nodes/{id}/properties/{key}/history` lists the superseded rows.

```json
// POST …/commands/graph.create_relationship  (same payload as a Change Set item)
{ "relationship_type_key": "reports_to", "source_id": "5b0e…", "target_id": "a7c3…",
  "context_node_id": "9f2a…",
  "validity": {"from": {"date": "2026-03-01", "precision": "month"}, "to": {"date": "2026-06-30", "precision": "month"}},
  "strength": null,
  "claim": {"claim_type": "fact", "verification": "unverified"},
  "properties": {} }
// 201 → { "id": "r-91…", "label_from_source": "reports to", "label_from_target": "manages", "version": 1, ... }
// 422 → { "type": "validation_failed", "code": "cardinality_violation", "conflicting_ids": ["r-12…"],
//         "scope": "per_context_node", "side": "source", "max": 1 }   (as built in M1.4; ARCHITECTURE §1a error types)
// As built in M1.4 the HTTP routes are POST …/relationships (create), PATCH …/relationships/{id} (edit),
// POST …/relationships/{id}/end, …/delete, …/archive, …/restore, and GET …/nodes/{id}/relationships?as_of=YYYY-MM-DD.
// `strength`, `claim` and `properties` are not accepted yet (M1.7, M1.6).
```

```json
// change_set_item (capture of "Demo FDE A is an FDE on the Education Ontology at 50% from March to June")
{ "id": "csi-3…", "ordinal": 3, "command_name": "graph.create_node", "command_schema_version": 1,
  "temp_id": "tmp:asg1",
  "payload": {"node_type_key": "assignment", "properties": {"role": "fde", "allocation": "50",
              "period": {"from": {"date": "2026-03-01", "precision": "month"},
                         "to": {"date": "2026-06-30", "precision": "month"}}}},
  "claim": {"claim_type": "fact", "origin": "ai_extracted", "verification": "unverified", "distribution": "standard"},
  "source_spans": [{"start": 0, "end": 82}],
  "match_decision": {"kind": "new", "candidates": []},
  "depends_on": [], "duplicate_refs": [], "contradiction_refs": [],
  "state": "proposed", "version": 1 }
// item 4: graph.create_relationship {"relationship_type_key":"assigned_person","source_id":{"$ref":"tmp:asg1"},"target_id":"5b0e…"}
```

---

## 15. Sizing and indexes

**Assumptions (per workspace, to validate in M1 benchmarks):** 5k nodes (≤10% association nodes); 15k relationships (average degree 6, some hubs of 200+); 50k active property values (about 100k with superseded rows); 10k evidence and 30k evidence links; 3k Change Sets / 60k items over an engagement; 500k audit events; ≤200 definitions.

Deployment: ≤100 workspaces, so about 10M rows in the largest tables. All of it fits in RAM on a modest managed instance. No partitioning in the MVP. `audit_event` is the first candidate (by `occurred_at`).

**Index list** (all lead with `workspace_id`; partial on `lifecycle='active'` where noted):

| Table | Index |
|---|---|
| node | PK; `(ws, node_type_id) WHERE active AND merged_into_id IS NULL`; `(ws, updated_at DESC)` (recent changes); `(ws, coalesce(last_confirmed_at, recorded_at))` (staleness); `(ws, verification) WHERE verification <> 'verified'` |
| relationship | PK; `(ws, source_id, relationship_type_id) WHERE active`; `(ws, target_id, relationship_type_id) WHERE active`; `(ws, context_node_id) WHERE context_node_id IS NOT NULL`; GiST `(ws, relationship_type_id, validity)` (btree_gist); `(ws, updated_at DESC)`. **As built in M1.4:** no GiST index and no `btree_gist` yet; anchor queries use the existing `(ws, source_id)` / `(ws, target_id)` partial indexes and evaluate `validity &&` on that small set (GiST in the M1.12 performance pass, if measured). The 0007 `relationship_active_unique_idx` was dropped in 0016 (§6.3) |
| property_value | `(ws, node_id, property_def_id) WHERE active`; `(ws, relationship_id, property_def_id) WHERE active`; `(ws, property_def_id)` (migrations, conformance); `(ws, superseded_by_id)`; `(ws) WHERE conformance='non_conforming'` |
| node_alias / node_search | `(ws, node_id)`; GIN trgm on `term_norm`; GIN FTS on `term` |
| evidence / evidence_link | GIN `body_tsv`; one index per arc column `(ws, node_id)` … `(ws, assessment_id)`; `(ws, evidence_id)` |
| badge_assignment | unique active (see §5.3); `(ws, badge_def_id)` |
| group_member | PK; `(ws, node_id)` |
| assessment | `(ws, target_node_id)`, `(ws, target_relationship_id)`, `(ws, expires_on) WHERE active` |
| claim_history | `(ws, target_id, created_at DESC)` |
| change_set / item | `(ws, state, created_at)`; `(ws, expires_at) WHERE state IN ('rejected','abandoned')`; `(ws, change_set_id, ordinal)` unique |
| audit_event | `(ws, occurred_at DESC)`; GIN `(targets jsonb_path_ops)` for per-record history |
| tombstone / node_redirect | `(ws, target_id)`; PK `(ws, from_node_id)` |

---

## 16. Test cases (data layer, synthetic)

- **Isolation:** inserting a relationship whose endpoint is in workspace B from workspace A fails on the composite FK.
- **Membership:** a self-insert of a membership row into a foreign workspace is blocked, both by RLS `WITH CHECK` and by the handler. Another user's `ai_conversation` is invisible without the subject-rights path. Every view has `security_invoker=true`. A job whose initiator lost membership is cancelled at start. `Last-Event-ID` from another workspace is rejected. An idempotency key reused with a different request hash returns 422.
- **Audit:** update or delete as `octopus_app` or `octopus_maint` fails. The close-out procedure drops exactly one partition and writes a `closeout_record`.
- **Ledger:** a crash between intent and commit is reconciled. A restore drill on synthetic data replays ledger entries, and sentinel values deleted after the backup are absent before reopening. Tampering with an entry breaks the HMAC chain. A query with no `app.workspace_id` returns 0 rows. The policy coverage test passes. Under workspace B, a redirected ID from workspace A returns 404.
- **Claims:** `claim_type='assessment'` is rejected on node, value, relationship and badge. `ai_inferred` without `accepted_by` is rejected. `pending` is rejected in canonical tables. An assessment with `distribution='standard'` is rejected, and so is one without context. An assessment without basis or evidence is rejected at commit.
- **Values:** each datatype has valid and invalid fixtures, run through the Pydantic and zod parity suite. Unknown, empty and none round-trip distinctly. A number is never defaulted to 0.
- **Temporal:** month-precision ranges, and as-of queries returning definite and possible results. Ending a relationship keeps it visible as of past dates.
- **Cardinality:** each scope, with concurrent inserts from two connections (only one succeeds), tightened cardinality keeping and flagging legacy rows, and the REPORTS_TO per-project example.
- **Change Sets:** temp-ID resolution, blocked dependents, fingerprint invalidated by an edit, double apply (parallel) executing once, stale base version, and compensating revert.
- **Schema evolution:** a datatype change with mixed coercible and non-coercible values loses no rows (the row count is invariant). The conformance job resumes from its cursor after a kill, and the completion marker is set exactly once. Option deprecation. Type change preview.
- **Merge:** moved IDs are preserved, conflicts are kept, unmerge restores the original endpoints, and the manifest contains no values.
- **Deletion:** after personal-data deletion, sentinel strings are absent from every table, `audit_event` included (by construction), a tombstone exists, and the search index is clean.
- **Distribution:** an internal-only evidence item on a standard value makes it effectively internal-only. A capture from an internal-only note defaults its items to internal-only. A display name derived from an internal-only property makes the node effectively internal-only. No downgrade AI tool exists.

---

## Issues for the lead

**Resolved by the lead (2026-12-08), reflected above:**
- L1 (pending only in Change Sets, readable by all): D6, §8.
- L2 (`is_draft`): §4.
- L3 (cardinality semantics): §6.3.
- L4 (topic = configured node type; context = node or relationship): §5.5.
- L5 (WORM deletion ledger): §13.1.
- L6 (audit partition per workspace, owner procedure at close-out): §2.3.
- L7 (ARCHITECTURE updated; this doc is authoritative for names such as `merge_record`, `retention_policy`, `workspace_member_state`, `undo_token`).
- L9 (extensions `pg_trgm`, `unaccent`, `btree_gist`, `btree_gin`): §7.3, with availability to confirm under U4.

**Remaining:**
- **L8 (residual risk, accepted).** Mentions of a person inside other records' free text and evidence are found by search and redacted manually. Completeness cannot be guaranteed automatically, and the subject-rights process must say so.
- **L10.** The WORM ledger is a second, ID-only store. Its bucket, key management (`k_ledger` rotation) and restore drill cadence need an owner in `SECURITY.md` and the ops runbook.
- **L11.** Treating assessment dimensions as always excluded from template export is a conservative interpretation (spec §4.4 lists only "Internal Only definitions"). The product owner should confirm.
- **L12.** Per-workspace audit partitions mean a workspace's partition is created by a `SECURITY DEFINER` DDL function at workspace creation. Security review should confirm this narrow DDL path is acceptable at runtime, rather than only in release jobs.
- **CP2 implementation choice (provisional), datatypes.** CP2 supports `short_text, long_text, number, percentage, boolean, date, single_select, multi_select, url`; `money`, `date_range`, `user_ref` and temporal properties follow in M1.2/M1.4 (the CHECK already lists all twelve).
- **CP2 implementation choice (provisional), node version.** `node.version` increments on any change to the node or its property values and is the `If-Match` target; per-value `version` columns are not yet exposed.
- **CP2 implementation choice (provisional), overwrite.** A changed value inserts a new active row and marks the old one `superseded`; clearing to Unknown archives the old row; the history endpoint is deferred to M1.6.
- **CP2 implementation choice (provisional), archive.** Node archive sets `lifecycle='archived'` (read-only, hidden from lists by default, restorable); an archived node type rejects new nodes while existing nodes stay editable.
- **CP2 implementation choice (provisional), ontology revision.** `workspace.ontology_revision` is bumped by every ontology command; the `ontology_revision` snapshot table is deferred to M1.9.
- **CP2 implementation choice (provisional), property edits.** Only label, description, required-for-complete, display order, personal-data flag, adding and deprecating options are editable; datatype changes, option removal and constraint tightening wait for M1.9 migrations.
- **CP2 implementation choice (provisional), reserved keys.** Property keys `display_name` and `lifecycle` are reserved and unavailable as property keys.
- **CP2 implementation choice (provisional), ontology serialization.** `graph.*` commands take `FOR SHARE` on the workspace row so they serialize with ontology changes.
- **CP3 implementation choice (provisional), scope deferrals.** Done in M1.4: validity and as-of, the context node, cardinality scopes, duplicate policies, end versus delete and associations (§3.1, §5.3, §5.6, §6). Strength stays M1.7. Relationship properties and the exclusive-arc work on `property_value` moved to M1.7 with strength (M1.4 decision 11).
- **CP3 implementation choice (provisional), node archive.** Done in M1.3: archiving a node now archives its active relationships in one batch, and restoring brings them back (§5.3, §5.6). Migration 0011 backfilled CP3-era archived nodes into batches.
- **M1.3 implementation choice (provisional), archive cascade.** One `archive_batch_id` per node archive. Restore reactivates batch relationships whose other end is active and moves the rest into the other end's batch, so no relationship is orphaned. Relationships archived on their own stay archived. Batch reassignment on restore is not audited (no lifecycle change).
- **M1.3 implementation choice (provisional), delete with preview.** `graph.delete_node` requires the `node_impact` fingerprint (`preview_required` / `preview_stale`, both 409 `confirmation_required`). Hard delete via the `SECURITY DEFINER` `octopus_delete_node`; `octopus_app` keeps no DELETE grant on claim tables. The `graph.delete_node` = editor row was transcribed from spec §4.2 and awaits product-owner review. Tombstone deferred to M3.4.
- **M1.3 implementation choice (provisional), aliases.** `node_alias` without `is_personal_data` (M3.4); whole-list replace; `duplicate_alias` rejected rather than silently dropped. Alias search in the list `q` waits for M1.10.
- **M1.3 implementation choice (provisional), duplicate check.** Exact `octopus_name_key` equality, same type, active nodes only, on create only (not on rename or alias edit). 409 `confirmation_required`, code `possible_duplicate`, `conflicting_ids` (at most 10); `acknowledge_duplicates=true` proceeds. An AI call with `acknowledge_duplicates=true` must be staged by the M2 classifier. No `pg_trgm`/`unaccent` until M1.10.
- **M1.3 implementation choice (provisional), record distribution.** Nodes only; property-value and relationship record distribution and effective classification wait for M1.6. A downgrade is refused for everyone until the manual-only `governance.downgrade_distribution` (M1.12).
- **M1.3 implementation choice (provisional), table view.** `GET …/nodes?type=<key>&with_properties=true` returns each item's active `properties`; `with_properties` without `type` gives 422 `type_required`.
- **CP3 implementation choice (provisional), relationship-type edits.** Edits are loosening-only: label, description, colour, forward/inverse labels, adding allowed endpoint types and opening an end to any type. Tightening, and changing symmetric or self-loop, wait for M1.9 migrations.
- **CP3 implementation choice (provisional), API errors.** A neighbourhood traversal that exceeds its time budget returns 503 with error type `traversal_timeout` (the UI offers depth 1 or retry). An unknown relationship-type key in a filter returns 422. Restoring a relationship whose type is archived is rejected.
- **CP3 implementation choice (provisional), graph edge set.** `GET /graph/edges?ids=` (1–300 node IDs, member read) returns the active relationships whose both endpoints are listed and active, in the neighbourhood edge shape. The graph view calls it with every node in view so links between nodes from different neighbourhood responses are shown. Unknown and foreign IDs match nothing (no 404, no oracle). Neighbourhood and edge-set queries return at most 5,000 edges (`ORDER BY id LIMIT`). Depth (1–2), limit (1–300) and the ID count are enforced in the shared query layer as well as at HTTP.
- **CP3 implementation choice (provisional), integrity backstops (0007).** Done in M1.4: the partial unique index was dropped in migration 0016 and replaced by the shared rule checker under sorted advisory locks (§6.3), because several active same-pair rows are now legitimate. `superseded_by_id` still cannot reference its own row, and `relationship_type.key` and `is_symmetric` stay immutable (trigger).
- **M1.4 implementation choices (provisional; plan `docs/superpowers/plans/2026-12-10-m1-4-relationships-time.md`, decisions 1–12).**
  1. Relationship type rules: `context_types`, `max_per_source`/`max_per_target` (1–1000), `cardinality_scope`, `duplicate_policy` (default `flag_overlapping`; existing types backfilled `reject_overlapping`); edits loosen only (`tightening_requires_migration`). Cardinality on symmetric types, "expected for" (M4.0) and strength (M1.7) deferred.
  2. Node type flags `is_context_capable` and `is_association` (guarded by `context_type_in_use` and `association_has_participants`); `property_def.is_temporal` set on create only.
  3. Validity as six columns plus the generated range on `relationship`; API in the M1.2 `date_range` shape; `valid_to` stored as the period's last day; default unknown → open.
  4. No GiST index and no `btree_gist` (M1.12 if measured).
  5. Single-day `as_of` on the entity relationship list with `definite`/`possible` certainty; "Ended" against the UTC database date; graph and neighbourhood hide ended rows. Graph as-of, period queries (M2) and property as-of (M1.10) deferred.
  6. End sets `valid_to` in place; edit corrects validity/context in place (archived type allowed); delete needs `confirm: true` and runs through `octopus_delete_relationship`. All three editor, `confirmation`. `claim_history`/supersede for relationships (M1.6), undo (M1.11), tombstones (M3.4) deferred.
  7. Context node with a composite FK and no `ON DELETE`; node delete refuses with `node_used_as_context`.
  8. One rule checker for every write path; the 0007 unique index dropped; unknown bounds overlap; `global` counts ended rows; `possible_duplicate_ids` read-time.
  9. Temporal property values: validity columns on `property_value` without a range, `property_validity` map on create/update, one active value per property.
  10. Associations: `association_participant_def` (no min/max counts; `required` plus the type's max), atomic create-with-participants, read-time `missing_participants`, derived display names (exactly one participant per slot; Internal Only inherited), collapsed display (focused node never collapsed; toggle "Collapse associations" with `aria-pressed`). Participant removal, display-name templates (M1.9) and derived-name recompute (M1.6) deferred.
  11. Relationship properties deferred to M1.7.
  12. Also deferred: relationship record distribution (M1.6), relationship list paging, the `relationships:validate` dry run (M1.5) and list/canvas markers for possible duplicates and incomplete associations (M1.5/M1.10).
- **CP3 implementation choice (provisional), ontology revision on no-op edits.** A relationship-type PATCH that changes nothing still bumps `workspace.ontology_revision` by one. The bump runs first because it is the serialization lock, so ontology commands and `lock="share"` graph writes queue behind it. A no-op writes no audit event and leaves the type's `version` unchanged.
- **Deferred to CP4: relationship list paging.** `GET /nodes/{id}/relationships` is unpaged in CP3. It is bounded by a 2 s statement timeout, which returns 503 `traversal_timeout`.
- **Deferred after CP2 reviews.** AI overwrite/clear classification for `graph.update_node` before any AI tool (ADR-0006, M2); DB shape CHECKs, colour allowlist and frozen claim history (M1.6/M1.9); signed, filter-bound list cursors; proxy-level body limit and rate limits before any deployment; fixture error-code parity and axe accessibility checks (M1 hardening).
