# Octopus backlog

This is the engineering backlog for deferred functionality, known bugs, UX improvements, and technical debt. See the [product roadmap](../apps/web/src/features/roadmap/ROADMAP.md) for the user-facing priorities and current pilot scope. The **Target** column says when to pick up each item:
- **post-feedback:** after the pilot shows it matters.
- **pre-real-data:** before any real client data.
- **with Mx.y:** together with that slice.

## Deferred M1 scope (re-sequenced for AI first)

| Item | Requirement | Why it can wait | Target |
|---|---|---|---|
| Badges, bulk group management, per-type strength scales, legend mapping (M1.7) | S02, S04, G03 | Workspace group definitions, entity membership and graph layout are available. Bulk reassignment and filtering are deferred. Strength must never be inferred by AI. | post-feedback |
| Relationship properties | — | No vertical-slice journey needs them. | post-feedback |
| CSV import with mapping (part of M1.8) | I01 | The synthetic engagement loads from bundled fixtures, and meeting-note capture (M3) is the main way knowledge comes in. | post-feedback |
| Schema evolution: compatibility table, migration previews, type change, conformance job (M1.9) | S05, S06 | The pilot ontology is fixed from the DGE template. Existing loosen-only rules already prevent silent data loss. | post-feedback |
| Template management: copy/version UI, template export (M1.9) | S09 | An admin can load the bundled DGE demo from Home. | post-feedback |
| Perspectives (personal/shared), advanced filters, command palette, deterministic quick-add (M1.10) | G05 (part), G06 | The graph has search and clickable legend filters. The AI panel supports reviewed creation for supported records. | post-feedback |
| SSE live updates, remote layout stability (M1.11) | G10 | A small pilot can refresh. If-Match version checks already prevent lost updates. | post-feedback |
| Workspace-scoped undo tokens for manual edits (M1.11) | G08 (part) | The graph supports undo for view changes, and applied Change Sets can be reverted. General undo for manual data edits and direct AI execution remain pending. | with M2.2 |
| Full home page (M1.12) | H01 | Home is owned by M4. A minimal "recent changes" view is optional. | M4 |
| Admin Internal Only downgrade flow (M1.12) | SEC08 (part) | It is manual only, and the downgrade stays 403 for everyone until then, so it is safe. | pre-real-data |
| Full admin audit controls and member per-record views (M1.12) | SEC08 (part) | The admin audit list already shows append-only events. | pre-real-data |
| Accessibility pass (canvas key for relationship details, canvas contrast, screen-reader check) | U01 | The basics already pass axe. | post-feedback |
| Performance validation beyond the M1.5 bench | — | The pilot is small. | post-feedback |
| Production CSP header served by the app | — | Dev and local pilot only. | pre-real-data |

## Workspace bootstrap follow-ups (ADR-0015)

| Item | Why it can wait | Target |
|---|---|---|
| Schema items in the Change Set engine, with undo of a schema import as one step | The administrator's fingerprinted confirmation meets ADR-0006; unwanted types can be archived in the ontology pages. | post-feedback |
| PO review of `graph.create_group` (manual only → confirmation) and `bootstrap.apply_schema` | Groups are created only through an administrator's confirmation; there is no direct AI path. | pre-real-data |
| Manual column mapping: choose the name column, map a column to an existing property, add a property during review, merge two proposed types | Labels, datatypes, options, endpoints and inclusion are editable; inference covers common sales sheets. | post-feedback |
| Server-side background processing for long Claude imports | The browser drives one section per request with progress, pause and resume. | post-feedback |
| Share an import run with other members | Runs are private like chat history; the staged Change Sets are visible to every member. | post-feedback |
| Show differing values per record and let the importer choose | The first value is kept, the difference is counted, and nothing is overwritten. | post-feedback |
| Relationship validity dates and properties from the file | Relationship properties are not modeled yet (M1.7). | with M1.7 |
| OCR for scanned PDFs, .xls and .ppt legacy formats | Text PDFs and current Office formats are supported. | post-feedback |
| Live Anthropic evaluation of the bootstrap prompts (scan, consolidation, extraction) | The flow is tested with a mocked provider and local tables. | with Claude pilot evaluation |
| Tune inference on pilot files (name column, grouping columns, select detection, relationship labels from headers) | Heuristics are conservative and every proposal is reviewed. | post-feedback |
| A record preview beyond the first 200 records and search within it | Progress counts cover the whole file. | post-feedback |
| Retention for stored import runs (the full document text is kept until the importer deletes the run) | Synthetic data only; runs are private and deletable. | pre-real-data |
| Hand an editor's import to an administrator when it needs new types (runs are private, so an administrator re-imports today) | Administrators can run the import themselves. | post-feedback |
| Guard concurrent `advance` calls so one section is not sent to the provider twice | Versions keep only one result; the cost is a duplicate provider call. | post-feedback |
| Reject a reused request ID with a different file instead of returning the earlier run | The browser generates a new ID per upload. | post-feedback |
| Cache the staging plan instead of recomputing it with a graph snapshot on every view | Resolution of 3,000 records takes about 0.2 s. | post-feedback |
| A parse that exceeds its time limit keeps running in its worker thread until it finishes | The request returns, the event loop stays free, and archives are bounded. | pre-real-data |

## Change Set follow-ups

| Item | Why it can wait | Target |
|---|---|---|
| Stage property edits on existing entities, broader relationship edits and more commands | The first AI journey can create entities and links, rename entities, and update relationship dates. Extend the typed operation list and compensation as AI tools need it. | with M2.2 |
| AI source spans, matching and contradiction proposals, and verified source evidence | Manual staging supplies the review and application path. Capture and AI will attach provenance when they generate proposals. | with M2.3 / M3.0 |
| Apply independent dependency groups separately and support larger batches | Small proposals are capped at 20 items and apply in one transaction. A failed item rolls back all approved items. | with CSV import / post-feedback |
| Broader proposal editing and refresh after a graph version conflict | The review UI edits names, dates and duplicate acknowledgments. A producer can restage a proposal after newer graph edits. | with M2.3 |
| Retention for rejected and abandoned proposals | The local environment uses synthetic records. Retention and redaction must cover staged text and compensation snapshots before real data. | pre-real-data |

## AI-readiness carries (must land with M2)

- **Live evaluation:** provision the synthetic-only Anthropic account and Sonnet model ID, then run the full model-scored suites against the release targets in `evals/thresholds.yaml`. The DGE and project kickoff smokes run in local mode. The kickoff prose cases still need a live Claude run.
- **Project kickoff:** add PDF and Word extraction, larger reviewed batches, and broader evaluation of long briefs. The pilot accepts pasted text and text or Markdown files and stages up to 20 compatible graph records for review. Large files and schema setup now go through workspace bootstrap (ADR-0015), which covers these formats and batch staging; decide whether kickoff should stay for short briefs.
- **Broader Q&A:** add open-ended questions across workspace records, access to full evidence notes through chat, opportunity- and project-specific timeline recaps, streaming progress, and durable usage metering. The preview already supports opportunity briefings, task and attribute lookups, evidence metadata, graph citations, and workspace-wide changes since sign-in. It saves the latest 50 turns per user and workspace and caps Anthropic calls per process.
- **AI writes:** support more typed commands and implement the direct-execution policy and cumulative bulk limits before enabling direct execution. The preview stages supported entity, relationship, opportunity, and task changes for human review. Broader action coverage remains pending.
- **Advice and capture:** extend the advisor beyond its cited follow-up template. The synthetic pilot stages supported decisions, role and relationship changes, assigned tasks, and MEDPICC updates from notes. It keeps source excerpts with each item, surfaces competing statements during review, and proposes follow-up opportunities from a recorded pain and a potential sponsor or upcoming decision. Claude can extract roles, assigned tasks, MEDPICC updates, and opportunity signals when local capture finds no changes and the user opts in. Ambiguous matches and retention of complete source notes remain open.
- **AI tool schema:** omit the distribution downgrade and confirm fields. `ctx.origin` is required and fails closed.
- **Confirmation tier:** dispatch enforces the `ai_exposure` confirmation tier, and delete requires a human-confirmation token.
- **Changes that are always staged, never direct:**
  - `update_node` alias replace or remove;
  - a `property_validity`-only update;
  - `acknowledge_duplicates=true`;
  - claim-type and verification changes.
- **Bulk threshold:** participants count toward it.
- **Distribution in AI outputs:** they inherit `effective_distribution()` from their context and participant nodes.
- **Read tools:**
  - reuse `incident_relationships`, `as_of_certainty`, `association_collapse` and `find_paths`;
  - report "possible" as unknown;
  - add a whole-request deadline or rate limit for graph reads before AI loops call them.
- **Change Set apply:** use the lock order plus `check_relationship_rules`. Staged relationship creates flag `flag_overlapping` duplicates.

## Known limitations and risks (accepted for MVP)

- **`find_paths` recall:** it can miss a path when a hub sits midway along an expanding side. `truncated` is then true, so it never reports "not connected".
- **Recreate to launder:** deliberately deleting and recreating a node or relationship sheds Internal Only. This is policy, not a control (ADR-0002).
- **Association classification drop:** a hard delete of an association participant, or removing a `display_slot`, lowers the association's effective classification. Changing a relationship's context away from an Internal Only node drops that reason.
- **Late evidence lost:** a relationship delete does not fingerprint evidence attached after the dialog opened (target: with Change Set or concurrency work).
- **Delete preview:** it counts evidence links, not items. Shared evidence arrives in M3.0, which then needs an orphan-only count and FOR UPDATE before the orphan check.
- **Re-dispute note:** an `update_claim` that changes nothing but carries a note returns 200 and does not record the note.

## Technical debt

- **Classification module:**
  - the `ev()` SQL is duplicated in `commands.py` and `classification.py`;
  - `max_distribution`, `check_no_downgrade` and `RANK` are loosely typed;
  - `create_node` and `create_relationship` audit `distribution` inconsistently.
- **API client generation:** `gen:api --default-non-nullable` remains a tooling chore.
- **Graph page:** the `window.__octopusCanvas` dev hook breaks if two canvases are mounted.
- **Large web chunk:** the build warns about chunk size.
- **Fixture packaging:** fixtures are not packaged for deployment.
- **Currency validation:** currency codes are not checked against ISO 4217 (pre-real-data).

## Small fixes and tests not yet done (low risk)

- **Evidence tests:**
  - a foreign `property_value` POST returns 404;
  - a forged `created_by` on `evidence_link` is rejected;
  - `node_evidence` should load only link IDs for the fingerprint, with `LIMIT 100` summaries.
- **Claim tests:**
  - a note over 1000 characters or with control characters;
  - create-audit `field_keys` with a non-default claim;
  - a missing or malformed If-Match on `/claims`;
  - role-matrix cells for the relationship and property_value kinds.
- **Paths:**
  - the OpenAPI `truncated` description still says "well-connected entity";
  - the path panel and inspector open together crowd laptop screens.

## History (M1.6 Task 4)

- The new value of a claim dimension change isn't stored. The UI works it out from the next newer entry, and shows "?" when there isn't one.
- An open history list may not refresh after a relationship edit made from the relationship screens.
- Value rows archived for reasons other than a user clearing them show as "cleared".
- The 200-row history limit is applied before value and history rows are merged.
- The graph relationship inspector has no history panel.
