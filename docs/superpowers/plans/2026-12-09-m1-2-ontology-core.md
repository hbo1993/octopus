# M1.2 Ontology core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish acceptance criterion S01 on top of CP2. This covers four things:
- an explicit active-vs-draft save, so that saving an active record with a required property missing is rejected in both the UI and the API;
- all twelve MVP property types, adding money, date range and workspace-user reference;
- distribution defaults on types and property definitions;
- property defaults and constraints in the ontology UI, with Pydantic/zod parity proven by the shared fixtures;
- node type icons: chosen from a curated set, checked by the server, picked in the ontology UI, and shown in lists, on entity pages and on the graph.

**Architecture:** Extend the existing `ontology` and `graph` modules; no new commands, services or dependencies.
- `octopus/modules/ontology/compiler.py` stays the single authoritative validator. Its JSON Schema output and the web `compileSchema.ts` (zod) are checked against `fixtures/validation/property_cases.json`.
- `graph.create_node` and `graph.update_node` gain a `mode` field.
- Migration 0008 adds the two missing `property_def` columns; migration 0009 adds `node.saved_as_draft` (Task 3 fix round 1).

**Tech Stack:** Unchanged: Python 3.13, FastAPI, Pydantic v2, SQLAlchemy 2 async, Alembic, PostgreSQL 17 RLS; React 19, TanStack Query/Router, zod, Vitest, Playwright.

**Spec:**
- `docs/PRODUCT_SPEC.md`: §5.1 table rows "Node type" and "Property definition", the "Property types (MVP)" paragraph, and S01.
- `docs/DATA_MODEL.md` §3.1 and §4. §4 is the value encodings, unknown/empty/none and write hygiene.
- `docs/ROADMAP.md`: the M1.2 row.
- ADR-0002 (Internal Only).
- CP2 plan (decisions 1–7): `docs/superpowers/plans/2026-12-09-m1-cp2-node-types-entities.md`.

## Global Constraints

- **Data and access:**
  - Synthetic data only, with `@synthetic.test` users.
  - Every write goes through `dispatch()`.
  - Every read uses `workspace_session`.
  - Foreign or missing IDs return `404 not_found`, identically.
- **Error types** come only from ARCHITECTURE §1a: `validation_failed`, `version_conflict`, `forbidden_action`, `not_found`, `confirmation_required`, `unauthenticated`.
- **Validation error codes** are the existing per-field codes in the `ValidationFailed` error list, plus the new codes defined in this plan.
- **Audit:** `field_keys` holds keys only, never values. This includes `default_value` and `distribution_default`: the audit records the key, not the value.
- **Unknown ≠ zero.** Unknown means no active row. The server never inserts a value the caller did not send, so `default_value` only prefills forms (decision 3).
- **Encodings:** value encodings are exactly as DATA_MODEL §4:
  - money: `{"amount":"<decimal>","currency":"<ISO 4217>"}`;
  - date_range: `{"from":{date,precision}|{"status":"unknown"},"to":{date,precision}|{"status":"open"|"unknown"}}` with from ≤ to;
  - user_ref: `"<user uuid>"`, which must be a member at write time; former members are retained on read.
- **Drafts:** `required_for_complete` never blocks a draft save.
- **Concurrency:** existing `If-Match` rules apply to node type, property def and node updates.
- **Dependencies:** none new. The role matrix is unchanged, because no new commands are added.

## Decisions taken in this plan (provisional; the product owner may challenge)

1. **Save mode.** `mode: "active" | "draft"`, default `"active"`, on `graph.create_node` and `graph.update_node`.
   - Active save: properties missing for `complete` give `422 validation_failed`, with one error per missing key: `loc ["properties", <key>]`, code `missing_required`, message `"<Label> is required for an active record. Fill it in or save as draft."`.
   - Draft save: always accepted.
   - Stored `is_draft = (mode == "draft") OR NOT complete`. A complete record saved as a draft stays a draft until it is saved active.
   - (Fix round 1, ruling R-a) The intent is stored as `node.saved_as_draft` (migration 0009, backfilled from `is_draft`); every write sets it to `mode == "draft"`, and `is_draft = saved_as_draft OR NOT complete` on writes and in the ontology recompute (both ways). `saved_as_draft` is exposed on node responses.
   - This changes CP2's lenient behaviour. Existing incomplete nodes keep `is_draft=true` and are still editable as drafts.
2. **Distribution defaults:**
   - `node_type`, `relationship_type` and `property_def` expose `distribution_default` on create, update and read. It is admin-only, through the existing `ontology.*` commands.
   - Changing a default from `internal_only` to `standard` requires `confirm: true`; otherwise `409 confirmation_required`. It affects new records only and is audited as the key `distribution_default`.
   - New writes stamp the default:
     - `node.distribution` = the node type's default;
     - `property_value.distribution` = `max(property_def default, node_type default)`;
     - `relationship.distribution` = the relationship type's default.
   - Effective classification and record-level overrides remain M1.6/M1.3.
3. **`default_value`:**
   - Stored as a property input (`{"state":"value","value":…}` or `{"state":"empty"|"none"}`) and validated by the compiler against the definition at write time; an invalid default gives `422` with code `invalid_default`.
   - It prefills the create form only. The server never applies it.
   - Number defaults are never implicitly 0.
4. **Constraints editable in the UI:**
   - short and long text: `max_length`;
   - number and percentage: `min`, `max`, `step`;
   - money: `currencies`, an allowlist of ISO 4217 codes, at most 20; empty means any;
   - date: `precisions`, the allowed subset; default all.
   - Constraints are validated when the definition is written: unknown key gives `invalid_constraint`, and `min > max` gives `invalid_constraint`.
   - Tightening a constraint on an existing definition is still not allowed (M1.9 migrations). Loosening is allowed.
5. **Currency list:** one committed source, `fixtures/validation/currencies.json` (`[{"code":"CHF","minor_units":2},…]`, the ISO 4217 active codes). `octopus/platform/currencies.py` loads it at import, and `apps/web/src/lib/currencies.ts` imports it. There is no second copy to drift.
6. **Node type icons:**
   - One committed source, `fixtures/validation/icon_keys.json`, holds the 19 lucide keys currently in `apps/web/src/graph/iconSet.ts`.
   - `iconSet.ts` imports `GRAPH_ICON_KEYS` from it. The API loads it as `octopus/platform/icons.py` `ICON_KEYS: Final[frozenset[str]]`. `bench/graphIcons.ts` keeps generating the same-origin SVGs from the same list; its drift test still guards the files.
   - `node_type.icon` must be `null` (no icon) or one of those keys. Anything else gives `422` code `unknown_icon`.
   - Existing rows with a non-listed value are kept, never rewritten. They render as no icon and are reported by the API as `icon: null` plus `icon_unrecognised: true`. Re-saving the type without touching the icon succeeds.
   - Growing the set later means adding to the JSON and running `pnpm --dir apps/web bench:icons`.
7. **user_ref on read:**
   - A value pointing at a former member is returned with `former_member: true` and no name; the UI shows 'Former member'. Revisit with M3.4 personal-data work.
   - Writing a former member's ID anew gives `not_a_member`.
   - Re-saving the node without touching that property succeeds, using the same "unchanged existing value passes" rule as deprecated options.

## Review Focus

1. **Active save of a node created as a draft under CP2.** Opening an old incomplete entity and clicking Save must show the missing-field messages, not lose input. "Save as draft" must still work. → Task 3 `test_update_active_rejects_missing_required_keeps_draft_path`; Task 5 vitest `shows missing required on save and offers save as draft`.
2. **Money amount edge cases.** `"1e3"`, `"1,5"`, a JSON number, negative amounts when `min` is 0, more than 2 decimals for CHF, a lowercase currency code, a currency outside the allowlist. Expect field-located 422 codes, never a coerced value. → Task 2 fixture cases.
3. **Date range with unknown and open bounds plus mixed precisions.** For example, from `2026-03` (month) and to `2026-03-15` (day). Order is compared on the earliest day of `from` and the latest day of `to`, so a month containing the day is valid. from > to is rejected with `range_order`. → Task 2 fixture cases.
4. **user_ref after offboarding.** The member is removed and the value is kept and shown as 'Former member' (`former_member: true`, no name). Re-picking is rejected, and an unrelated edit succeeds. → Task 3 `test_user_ref_former_member_retained`.
5. **Internal Only default downgrade by accident.** An admin switches a type's default from Internal Only to Standard. The change needs confirmation, the UI shows what it means ("new records will no longer default to Internal Only"), and existing records keep their stored distribution. → Task 1 `test_distribution_default_downgrade_requires_confirmation`; Task 4 vitest `confirms internal only downgrade`.

---

### Task 1: Migration 0008, distribution defaults, `default_value` and icon validation on definitions

**Files:**
- Create: `apps/api/migrations/versions/0008_m1_2_ontology_core.py`, `fixtures/validation/icon_keys.json`, `apps/api/octopus/platform/icons.py`
- Modify: `apps/web/src/graph/iconSet.ts` (import the keys from the JSON; no behaviour change)
- Modify: `apps/api/octopus/modules/ontology/{models.py,schemas.py,commands.py,queries.py}`, `apps/api/octopus/modules/graph/commands.py` (stamp distribution on create)
- Test: `apps/api/tests/test_ontology_core.py`, `apps/api/tests/test_migration_0008.py`

**Interfaces:**
- Produces columns `property_def.distribution_default distribution NOT NULL DEFAULT 'standard'` and `property_def.default_value jsonb` (nullable).
- Produces fields on node type, relationship type and property def. The `*In` create/update models take `distribution_default: Literal["standard","internal_only"]` and `confirm: bool = False`; the `*Out` models return `distribution_default`.
- Produces on property def only: `default_value: PropertyInput | None` (in and out) and `constraints` (in and out, existing).
- Produces `compiler.validate_default(spec: PropertyDefSpec, default: dict) -> str | None`, returning an error code or None.
- Produces node type validation: `icon: Literal[<ICON_KEYS>] | None`. The response adds `icon_unrecognised: bool`.

- [x] **Step 1: Write the failing tests** in `test_ontology_core.py`:
  - `test_property_def_distribution_default_roundtrip`
  - `test_distribution_default_downgrade_requires_confirmation`: the update gets 409 `confirmation_required`; with `confirm: true` it gets 200; the audit `field_keys == ["distribution_default"]`.
  - `test_new_node_and_values_stamp_distribution_defaults`: node type `internal_only` gives `node.distribution == "internal_only"` and every value `internal_only`; a property def `internal_only` on a standard type gives that value `internal_only`.
  - `test_default_value_validated` (an invalid default gives 422 `invalid_default`)
  - `test_default_value_never_applied_by_server` (create without the key leaves the property unknown)
  - `test_constraints_validated` (`{"bogus":1}` and `{"min":"5","max":"1"}` both give `invalid_constraint`)
  - `test_audit_has_no_default_values` (no default value string appears in the audit rows)
  - `test_node_type_icon_must_be_known`: `"user"` is accepted, `null` is accepted, `"rocket-ship"` gives 422 `unknown_icon`.
  - `test_legacy_icon_value_kept`: write `icon='not-an-icon'` directly as owner; GET returns `icon: null` and `icon_unrecognised: true`; a label-only update gives 200 and the stored value is unchanged.
  - In `test_migration_0008.py`: upgrade then downgrade keeps existing rows; the new columns get their defaults.
- [x] **Step 2: Run them.** Run `uv --directory apps/api run pytest tests/test_ontology_core.py tests/test_migration_0008.py -q`. Expected: FAIL.
- [x] **Step 3: Implement.** Write migration 0008, following the 0005/0007 style with no new RLS. Then add the schema fields, handler logic (decision 2, decision 3, decision 4 constraint keys) and the distribution stamping in `handle_create_node` / `_insert_value` / `handle_create_relationship`. Bump `ontology_revision` as the existing commands do. Add the icon allowlist per decision 6; the web `iconSet.ts` test and `bench/graphIcons.test.ts` must still pass.
- [x] **Step 4: Run the tests and the full API suite.** Run `uv --directory apps/api run pytest -q`. Expected: all pass.
- [x] **Step 5: Regenerate the OpenAPI client.** Run `make openapi && pnpm --dir apps/web gen:api`, and commit `feat(ontology): distribution defaults, default values and constraint validation`.

### Task 2: money, date_range and user_ref in the authoritative compiler and the shared fixtures

**Files:**
- Modify: `apps/api/octopus/modules/ontology/compiler.py`, `apps/api/octopus/modules/ontology/schemas.py` (the `Datatype` literal gets all twelve)
- Create: `fixtures/validation/currencies.json` and `apps/api/octopus/platform/currencies.py` (loads it into `ISO_4217: Final[frozenset[str]]` and `MINOR_UNITS: Final[dict[str,int]]`)
- Modify: `fixtures/validation/property_cases.json`
- Test: `apps/api/tests/test_compiler.py` (fixture-driven; existing)

**Interfaces:**
- Produces checkers for `money`, `date_range` and `user_ref`, plus JSON Schema fragments for each in `json_schema_for(spec)`.
- Changes `_Ctx` to `_Ctx(options, existing, member_ids: frozenset[UUID])`. `CompiledType.validate_inputs(raw, mode, existing=…, member_ids=…)` takes the current member IDs; the graph handlers pass them (Task 3).
- New error codes:
  - money: `invalid_currency`, `currency_not_allowed`, `too_many_decimals` (more than `MINOR_UNITS[currency]`).
  - date_range: `range_order`, `invalid_bound`.
  - user_ref: `not_a_member`.
  - The existing `invalid_type`/`invalid_format`/`below_min`/`above_max` codes are reused for amounts.

- [x] **Step 1: Write the failing fixture cases.** Append at least 12 cases per new datatype to `property_cases.json` with `"valid"` and, for invalid cases, `"code"`. Cover:
  - **money:**
    - valid `{"amount":"1250000.00","currency":"CHF"}`;
    - `{"amount":"1e3",…}` gives `invalid_format`;
    - a JSON number amount gives `invalid_type`;
    - `"chf"` gives `invalid_currency`;
    - `"JPY"` with `"1.5"` gives `too_many_decimals`;
    - `{"currencies":["EUR"]}` with CHF gives `currency_not_allowed`;
    - a negative amount with `{"min":"0"}` gives `below_min`;
    - extra keys give `invalid_type`.
  - **date_range:**
    - valid with from `{"status":"unknown"}` and to `{"status":"open"}`;
    - from `{"date":"2026-03-01","precision":"month"}` with to `{"date":"2026-03-15","precision":"day"}` is valid;
    - from after to gives `range_order`;
    - from `{"status":"open"}` gives `invalid_bound` (open is allowed only on `to`).
  - **user_ref:** the fixture carries `"member_ids"`; a member UUID is valid; a non-member gives `not_a_member`; a non-UUID gives `invalid_format`.
- [x] **Step 2: Run** `uv --directory apps/api run pytest tests/test_compiler.py -q`. Expected: FAIL on the new cases.
- [x] **Step 3: Implement the three checkers.**
  - Canonicalise the money amount like `number`.
  - Date-range ordering compares the first day of `from`'s precision period against the last day of `to`'s. Reuse the existing date/precision helpers.
  - For user_ref, an unchanged existing value passes via `ctx.existing`.
  - Extend `json_schema_for`.
  - Add `currencies.json` (the ISO 4217 active list with minor units) and `currencies.py`, which loads it.
- [x] **Step 4: Run** the compiler tests and the full API suite. Expected: PASS.
- [x] **Step 5: Commit** `feat(ontology): money, date range and user reference datatypes`.

### Task 3: Active vs draft save on nodes (S01 server side)

**Files:**
- Modify: `apps/api/octopus/modules/graph/{schemas.py,commands.py,api.py}`
- Test: `apps/api/tests/test_nodes_save_mode.py`

**Interfaces:**
- Consumes `CompiledType.validate_inputs(..., member_ids=…)` from Task 2.
- Produces `CreateNodeIn.mode` and `UpdateNodeIn.mode`, both `Literal["active","draft"] = "active"`, and the same field on the `CreateNode`/`UpdateNode` commands.
- Produces a `missing_required` error per decision 1. Node responses add `missing_required: list[str]` (property keys), empty when complete.

- [x] **Step 1: Write the failing tests:**
  - `test_create_active_missing_required_rejected`: 422; `errors` has `{"loc":["properties","budget"],"code":"missing_required"}`; the message contains the label; no node row exists.
  - `test_create_draft_missing_required_accepted_and_flagged`: `is_draft` is true and `missing_required == ["budget"]`.
  - `test_update_active_rejects_missing_required_keeps_draft_path`: a CP2-style incomplete node with `mode` active gets 422 and stays unchanged at the same version; the same patch with `mode` draft gets 200.
  - `test_complete_saved_as_draft_stays_draft` and `test_saving_active_clears_draft`.
  - `test_user_ref_former_member_retained`: the value is set, the member is removed, the node GET still returns the value with `former_member: true`; re-setting the same ID on another node gives `not_a_member`; an unrelated edit of the first node gives 200.
  - `test_save_mode_parity_ai_category_unchanged`: the policy row for `graph.create_node` is still `direct_eligible`, and mode does not alter authorization.
- [x] **Step 2: Run** `uv --directory apps/api run pytest tests/test_nodes_save_mode.py -q`. Expected: FAIL.
- [x] **Step 3: Implement.**
  - Validate in `"draft"` mode first for per-field errors.
  - If the mode is active, compute the missing keys with `compiled.is_complete`/missing and raise `ValidationFailed` before any write.
  - Pass `member_ids` (current members, one query per command).
  - The user_ref read decoration (`former_member`) goes in `queries.py`, joining membership.
- [x] **Step 4: Run the full API suite**, including the role matrix and isolation suites. Expected: PASS.
- [x] **Step 5: Regenerate the OpenAPI client** (`make openapi && pnpm --dir apps/web gen:api`) and commit `feat(graph): explicit active vs draft save (S01)`.

### Task 4: Ontology UI for distribution defaults, defaults, constraints and the new datatypes

**Files:**
- Modify: `apps/web/src/features/ontology/{datatypes.ts,PropertyDefDialog.tsx,NodeTypeDialog.tsx,RelationshipTypeDialog.tsx,api.ts}`
- Create: `apps/web/src/features/ontology/ConstraintsEditor.tsx`, `apps/web/src/features/ontology/DistributionDefaultField.tsx`, `apps/web/src/features/ontology/IconPicker.tsx`, `apps/web/src/components/TypeIcon.tsx`, `apps/web/src/lib/currencies.ts`
- Test: `apps/web/src/features/ontology/NodeTypesPage.test.tsx` (extend), `apps/web/src/lib/currencies.test.ts`

**Interfaces:**
- Consumes Task 1's API fields.
- Produces `TypeIcon({iconKey, className})`, which renders the lucide icon inline (`aria-hidden`) or nothing when the key is null or unknown. Later tasks reuse it.
- Produces `IconPicker({value, onChange})`: a searchable grid of `GRAPH_ICON_KEYS` plus a "No icon" choice, with arrow-key navigation, Enter to choose, and a visible label for each icon.
- Produces `DistributionDefaultField({value, onChange, initial})`. It renders a "Standard / Internal Only" radio, plus an inline confirm step when going from `internal_only` to `standard`. That step sends `confirm: true`, with the copy "New records will no longer default to Internal Only. Existing records keep their classification."

- [x] **Step 1: Write the failing vitest cases:**
  - `offers all twelve datatypes`
  - `picks an icon by keyboard`: open the picker, type "user", arrow to it, press Enter; the request body has `icon: "user"`; "No icon" sends `icon: null`.
  - `shows the type icon in the node types list`
  - `confirms internal only downgrade`: there is no request until confirmed, then the request body has `confirm: true`.
  - `edits money currencies allowlist`
  - `rejects min greater than max inline`
  - `default value uses the property field widget`
  - `viewer and editor see no ontology edit affordances` (extending the existing permission test)
  - In `currencies.test.ts`: the currency select offers exactly the codes in `fixtures/validation/currencies.json`.
- [x] **Step 2: Run** `pnpm --dir apps/web test src/features/ontology src/lib`. Expected: FAIL.
- [x] **Step 3: Implement** the dialogs and fields with the existing shadcn components. Make them keyboard-operable, with labels tied to inputs and loading, error and permission-denied states as the existing dialogs do.
- [x] **Step 4: Run** the web test, lint and typecheck. Expected: PASS.
- [x] **Step 5: Commit** `feat(web): ontology defaults, distribution defaults and constraints UI`.

### Task 5: Entity forms for the new datatypes, active vs draft save, and the zod parity extension

**Files:**
- Modify: `apps/web/src/features/entities/{compileSchema.ts,PropertyField.tsx,PropertyValueView.tsx,draft.ts,CreateEntityDialog.tsx,EntityPage.tsx,EntitiesPage.tsx}`, `apps/web/src/features/graph/{view.ts,GraphPage.tsx}` (pass `iconKey` from the node's type into `CanvasNode`)
- Test: `apps/web/src/features/entities/compileSchema.test.ts` (fixture-driven; existing), `EntityPage.test.tsx`, `EntitiesPage.test.tsx`; `apps/web/e2e/m1-2.spec.ts`

**Interfaces:**
- Consumes the `mode` field and `missing_required` (Task 3), and `default_value` (Task 1).
- Produces zod for money, date_range and user_ref matching the Task 2 fixture codes. The `compileProperty` opts gain `memberIds?: Set<string>`.

- [x] **Step 1: Write the failing tests:**
  - **compileSchema.test.ts:** it already iterates `property_cases.json`, so the new cases must pass in zod with the same `valid`. Codes are compared where the existing test compares them.
  - **EntityPage.test.tsx:**
    - `shows missing required on save and offers save as draft`: on Save, the server's 422 `missing_required` shows a message beside each field; the "Save as draft" button sends `mode: "draft"`; the input is preserved.
    - `renders former member flag`
    - `date range shows unknown and open distinctly`
    - `money shows amount with currency code`
  - **Type icons:** `EntitiesPage.test.tsx` `shows the type icon beside each entity`; `EntityPage.test.tsx` `shows the type icon in the header`; graph `view.test`, or the existing GraphPage test: `maps the node type icon to CanvasNode.iconKey` (a type with `icon: null` gives no `iconKey`).
  - **CreateEntityDialog:** `prefills default_value but sends only what the user keeps`.
  - **Playwright `m1-2.spec.ts`:** an admin creates type "Initiative" (synthetic) with a required `budget` (money, CHF/EUR). An editor's Save without a budget gets the inline error; Save as draft creates it with an "Incomplete" badge; filling the budget and saving clears the badge. Viewer: no create button, and a forced POST returns 403. Also: the admin sets the type icon to `briefcase`; the entity list and the entity page show it; on the graph page the node's Cytoscape style has a `background-image` ending `briefcase-light.svg` or `briefcase-dark.svg`. Read it through the canvas test hook if one exists, or assert the request for that SVG succeeded with status 200.
- [x] **Step 2: Run** `pnpm --dir apps/web test src/features/entities`. Expected: FAIL.
- [x] **Step 3: Implement the widgets:**
  - money: an amount input plus a currency select limited by the allowlist;
  - date_range: from/to with the existing precision picker, plus "unknown" for both and "open" for `to` only;
  - user_ref: a member picker using the existing members API; former members are shown read-only with a flag.
  - **Save buttons:** a primary "Save" (active) and a secondary "Save as draft". Map server field errors to fields.
- [x] **Step 4: Run** the web test, lint, typecheck and build, then the e2e (`OCTOPUS_CI_E2E=1 ./scripts/ci.sh`, or start the stack and run `pnpm --dir apps/web exec playwright test`). Expected: all pass.
- [x] **Step 5: Update the docs and commit.**
  - `docs/DATA_MODEL.md`: add `property_def.distribution_default` and `default_value` to §3.1, and the new error codes and the save `mode` to §4.
  - `docs/ROADMAP.md`: M1.2 status.
  - `docs/UI_DESIGN.md`: the Save vs Save as draft behaviour, and node type icons now shown on the live graph (update the §4.2 spike note).
  - Commit `feat(web): new datatypes and active vs draft save in entity forms (S01)`.
  - There is no synthetic DGE seed yet (CP4), so no fixture update.

## Self-review notes

- **S01 coverage:**
  - Required property on an active record rejected, in the API (T3) and the UI (T5).
  - Draft accepted and flagged (T3/T5).
  - All MVP types validate (T2 parity suite, T5 zod).
  - Unknown, empty and none are distinguishable (existing; extended to the new types in the T2 fixtures).
- **ROADMAP M1.2 coverage:**
  - All MVP datatypes: T2, T5.
  - `is_draft` vs active: T3, T5.
  - Validation compiler (Pydantic + JSON Schema + zod): T2, T5.
  - Distribution defaults on types and property definitions: T1, T4.
  - Ontology UI: T4.
- **Node type icons:** server validation (T1), picker and list (T4), entity pages and the live graph (T5).
- **Out of scope:**
  - Display-name rules, staleness and match keys: M1.3/M3.
  - Association and context flags: M1.4.
  - Temporal properties (`is_temporal`): M1.4.
  - Effective classification and record-level distribution: M1.3/M1.6.
  - Datatype changes and constraint tightening: M1.9.
  - The synthetic DGE seed using the new types: CP4.
  - The ADR-0014 Cytoscape follow-ups: M1.5.
