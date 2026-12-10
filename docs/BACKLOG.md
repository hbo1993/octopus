# Octopus backlog

This is the single list of deferred functionality, known bugs, UX improvements and technical debt (Lean MVP mode, CLAUDE.md, PO decision 2026-12-10). Every item says why it can wait. The **Target** column says when to pick it up:
- **post-feedback:** after the pilot shows it matters.
- **pre-real-data:** before any real client data.
- **with Mx.y:** together with that slice.

## Deferred M1 scope (re-sequenced for AI first)

| Item | Requirement | Why it can wait | Target |
|---|---|---|---|
| Badges, groups, per-type strength scales, legend mapping (M1.7) | S02, S04, G03 | The AI needs none of them to answer or to write facts. Strength must never be inferred by AI anyway. | post-feedback |
| Relationship properties | — | No vertical-slice journey needs them. | post-feedback |
| CSV import with mapping (part of M1.8) | I01 | The synthetic engagement is seeded from fixtures, and meeting-note capture (M3) is the main way knowledge comes in. | post-feedback |
| Schema evolution: compatibility table, migration previews, type change, conformance job (M1.9) | S05, S06 | The pilot ontology is fixed from the DGE template. Existing loosen-only rules already prevent silent data loss. | post-feedback |
| Template management: copy/version UI, template export (M1.9) | S09 | The DGE template is loaded by a seed command. | post-feedback |
| Perspectives (personal/shared), advanced filters, command palette, deterministic quick-add (M1.10) | G05 (part), G06 | The AI panel replaces quick-add for creating knowledge. Basic search ships in M1.10-lite. | post-feedback |
| SSE live updates, remote layout stability (M1.11) | G10 | A small pilot can refresh. If-Match version checks already prevent lost updates. | post-feedback |
| Workspace-scoped undo tokens for manual edits (M1.11) | G08 (part) | Undo for AI direct execution is built in M2.2, where it is mandatory. | with M2.2 |
| Full home page (M1.12) | H01 | Home is owned by M4. A minimal "recent changes" view is optional. | M4 |
| Admin Internal Only downgrade flow (M1.12) | SEC08 (part) | It is manual only, and the downgrade stays 403 for everyone until then, so it is safe. | pre-real-data |
| Audit views: admin full, member per-record (M1.12) | SEC08 (part) | Audit is written; only the viewing UI waits. | pre-real-data |
| Accessibility pass (canvas key for relationship details, canvas contrast, screen-reader check) | U01 | The basics already pass axe. | post-feedback |
| Performance validation beyond the M1.5 bench | — | The pilot is small. | post-feedback |
| Production CSP header served by the app | — | Dev and local pilot only. | pre-real-data |

## AI-readiness carries (must land with M2)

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
- **Claims (product):** reconfirming a disputed claim should be refused with `claim_disputed`. This was ruled; not yet built.

## History (M1.6 Task 4)

- The new value of a claim dimension change isn't stored. The UI works it out from the next newer entry, and shows "?" when there isn't one.
- An open history list may not refresh after a relationship edit made from the relationship screens.
- Value rows archived for reasons other than a user clearing them show as "cleared".
- The 200-row history limit is applied before value and history rows are merged.
- The graph relationship inspector has no history panel.
