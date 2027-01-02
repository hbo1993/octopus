# Octopus backlog

This is the engineering backlog for deferred functionality, known bugs, UX improvements, and technical debt. See the [product roadmap](../apps/web/src/features/roadmap/ROADMAP.md) for the user-facing priorities and current pilot scope. The **Target** column says when to pick up each item:
- **post-feedback:** after the pilot shows it matters.
- **before production use:** before any real client data.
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
| Full admin audit controls and member per-record views (M1.12) | SEC08 (part) | The admin audit list already shows append-only events. | before production use |
| Accessibility pass (canvas key for relationship details, canvas contrast, screen-reader check) | U01 | The basics already pass axe. | post-feedback |
| Performance validation beyond the M1.5 bench | — | The pilot is small. | post-feedback |
| Production CSP header served by the app | — | Dev and local pilot only. | before production use |
| DPIA, legal basis and transparency notice cover relationship-building assessments and shared interests (ADR-0017); set short retention defaults for them | §9 | Assessments are not built yet. | before production use |

## Deployment follow-ups (ADR-0024)

| Item | Requirement | Why it can wait | Target |
|---|---|---|---|
| Private networking | Apps and PostgreSQL in a virtual network; database without public access | The firewall admits only Azure-hosted services and needs TLS and strong passwords; a VNet adds cost and setup | Before more teams or clients use it |
| Custom domain and certificate | A company domain instead of the `azurecontainerapps.io` address | The default address works with HTTPS | When the pilot is announced |
| Staging environment | Deploy to staging first, promote to production | One environment is enough for the pilot | When more people depend on it |
| Key Vault for secrets | Secrets in Key Vault with rotation, referenced by the apps | GitHub environment secrets reach only the production environment | With private networking |
| Browser tests in CI | Run Playwright against a CI instance | Unit, integration and build checks run on every push | After pilot feedback |
| Toast style CSP warning | Sonner still tries to inject its stylesheet inline, which the CSP blocks and logs once per page | The same styles load from `sonner/dist/styles.css`, so toasts look right | When Sonner offers an option to skip injection |
| Monitoring and alerts | Alerts on errors, failed migrations and database load | Logs go to Log Analytics; the workflow fails visibly | After the first weeks of use |
| Pin actions and base images by digest | GitHub actions by commit SHA, Docker base images by digest | Pinned by version tag; only maintained official actions and images are used | Before more people can merge to main |
| Workspace creators by identity | Match creators on issuer and subject, not e-mail | A tenant admin could give a user a creator's e-mail address; sign-in is single-tenant | Before multi-tenant or guest sign-in |
| Trusted proxy before any IP-based control | Configure which proxy's X-Forwarded-For to trust | The API does not use client IPs today | With rate limiting or IP rules |
| Stale accounts after a UPN is reused | Entra accounts without a mailbox sign in with their UPN. If a UPN is renamed or reused, the old account keeps the old address until it signs in again, so adding a member by that address finds two accounts and is refused (fail-closed). Add an admin way to retire stale accounts. | Low; rare, never grants the wrong person |

## Client entries follow-ups (ADR-0022)

| Item | Requirement | Why it can wait | Target |
|---|---|---|---|
| Show an entry's earlier versions | Edits keep the original text | Revisions are stored (`client_entry_revision`) but not shown yet | After pilot feedback |
| Restore a removed entry | Entry lifecycle | Removing archives the entry; there is no restore button yet | After pilot feedback |
| Drag-and-drop ordering | Ordered list | Move up and move down cover the pilot | After pilot feedback |
| Entries in Time travel | Replay | Replay shows the graph only; entries are workspace context | With replay follow-ups |
| Entries in graph search and pasted-text capture | Capture and search | Claude reads entries through its own tool; capture still proposes graph changes only | M3 |
| Entries in client exports and handovers | Exports | No export exists yet; decide inclusion with the export process | With exports |
| More negative tests from the security review | Security review | Covered paths: foreign entry in staging, foreign title lookup, roles; still to add: a viewer applying a client-entry Change Set, revision table append-only at the database level, an edit item staged then archived, concurrent adds at the limit | After pilot feedback |
| Entry text in AI evidence is untrusted | Security review L5 | Same exposure as notes; the prompt marks it as data and AI changes are reviewed | Ongoing |
| Lost unsaved draft at creation | UX | Text typed in the creation step but not added with "Add entry" is dropped on create | After pilot feedback |
| Client entries from the local (non-Claude) import | Start from a document | Only Claude reads prose; tables have no general client information | After pilot feedback |
| Check that an imported entry's text matches its passage | Grounding, security review M1 | The passage is shown in review and kept at the end of the entry's text, and nothing is written until a person applies it; the text itself is not compared with the passage | With Claude pilot evaluation |
| Propose a change to an existing entry from an import | Start from a document | An entry whose title already exists is skipped, not updated | After pilot feedback |
| Mark imported and AI-proposed entries with their AI origin | Security review M1 (2026-12-16) | The entry text ends with the source passage and file name, and every entry was approved by a person; the author shown is the person who applied it | After pilot feedback |
| A large import can reach the 50-entry limit at apply | Security review L2 | An import proposes at most 10 entries per section, and titles that exist are skipped | After pilot feedback |
| Negative tests for imported entries: viewer staging or applying, another member's run, another workspace's run, a redacted-thinking echo, the entry limit at apply | Security review | Covered by the existing import access tests and the provider tests for the same paths | After pilot feedback |

## Notes follow-ups (ADR-0021)

| Item | Requirement | Why it can wait | Target |
|---|---|---|---|
| Show a note's earlier versions | Notes request: edits keep the original text | Revisions are stored (`node_note_revision`) but not shown in the interface yet | After pilot feedback |
| Restore a removed note | Notes lifecycle | Removing archives the note and keeps its revisions; there is no restore button yet | After pilot feedback |
| Notes in Time travel | Replay | Replay doesn't read notes yet | With replay follow-ups |
| Notes on the entity page and table | Placement beyond the inspector | The inspector is the main place to read a record | After pilot feedback |
| Personal-data marker in retention and subject-access tooling | GDPR before production use | The marker is display-only in the pilot | Before production use |
| Check notes when a Change Set is staged | Security review L4 | Apply already refuses a note for a type with notes off or an archived record; staging could warn earlier | After pilot feedback |
| Index for note-text search | Security review L6 | A sequential scan is fine at pilot volumes | When search slows |
| Notes in as-of (Time travel) search | Security review L6 | Search matches current notes only | With replay follow-ups |
| Note text in AI evidence is untrusted | Security review L2 | Same exposure as other graph text; the system prompt marks it untrusted and AI changes are reviewed | Ongoing |
| Notes in pasted-text capture | Capture | Claude can propose notes in chat; capture still proposes entities and links only | M3 |

## Milestones follow-ups (ADR-0020)

| Item | Requirement | Why it can wait | Target |
|---|---|---|---|
| Turn "no cycles" or "names the owner" on or off for an existing relationship type (needs a check of existing links) | — | Set at creation; the demo types have them. | post-feedback |
| Show milestone status and progress in Time travel | — | The replay history trigger records a fixed set of node fields. | post-feedback |
| Filter the Milestones tab (by status, owner) and a timeline or Gantt view | — | Sorting by target date, status or name covers the pilot list. | post-feedback |
| Set the owner and dependencies from the create dialog and the inspector instead of as relationships | — | Relationships already do it, with validation and audit. | post-feedback |
| Warn before (not only after) marking a milestone achieved with open dependencies | — | The change succeeds and the warning shows right after it. | post-feedback |
| Show the milestone status on the graph node (badge) and in the grouped layout | — | The inspector and the Milestones tab show it. | post-feedback |
| Milestones on the entity page and table | — | The Milestones tab and the inspector cover the pilot journey. | post-feedback |
| Real Claude run for create_milestone / update_milestone (tests use a scripted agent) | — | The staging path is the same as other actions and is tested end to end. | pre-pilot |
| Show "former member" for a status changed by someone who has since left the workspace (security review, low) | — | It names the person who made the change, as audit attribution does; no other workspace's data is shown. | post-feedback |
| Negative tests: restoring a link that would close a cycle, and a Change Set whose links form a cycle (security review) | — | Restore and Change Set apply call the same rule check, which the create tests cover. | post-feedback |

## Event channels follow-ups (ADR-0026)

| Item | Requirement | Why it can wait | Target |
|---|---|---|---|
| Record an event's channel per revision, so time travel shows the channel it had then | — | Channels change rarely; replay shows the current channel. | post-feedback |
| Convert association-type "Interaction" types too | — | Their participants model differs; no workspace is known to have one, and the migration leaves them untouched. | post-feedback |
| Extend group categories that applied to a converted Interaction type to the event type | — | Records keep their stored group values; an administrator can add the Event type to the category. | post-feedback |
| Undo of a Change Set can't restore a channel that was archived after the change was applied | — | Archiving is rare and the event keeps a channel; the undo item reports the refusal. | post-feedback |
| Filter events by channel (graph legend, Entities table) | — | Channel events are visible by default and their icon shows the channel. | post-feedback |
| Channel icon edges and hubs in the React Flow benchmark canvas | — | That canvas is a prototype; Cytoscape is the production graph. | post-feedback |
| A third legend state for Events ("only with a channel") instead of the hidden pill with an explanatory title | — | The title explains it; one click shows all events. | post-feedback |
| Change Set review shows the proposed channel without the previous one | — | Proposal labels carry no previous channel; the inspector shows the current one. | post-feedback |
| Browser test for the inspector's + Event form sending the channel | — | Same dropdown and request as the tested create and edit forms. | post-feedback |
| Octopilot reads the channel name "none" as "remove the channel", so a channel named "None" can't be set through it | — | Security review (info); default names are fine and the inspector can set it. | post-feedback |
| Converted records keep group values whose category doesn't apply to the event type; a later group edit on them may be refused | — | Security review (low); nothing is lost and an administrator can add the Event type to the category. | post-feedback |

## Events and member nodes follow-ups (ADR-0019)

| Item | Requirement | Why it can wait | Target |
|---|---|---|---|
| Reminders and notifications for planned events beyond the automatic Confirm task (email, in-app alerts, digest) | — | The Confirm task on the Tasks page is the reminder for the pilot. | post-feedback |
| Show events and their planned or confirmed status in Time travel | — | The replay history trigger records a fixed set of node fields; `event_status` needs a trigger change and backfill. | post-feedback |
| Recurring events (weekly steering, monthly review) | — | One-off events cover the pilot journeys. | post-feedback |
| Archiving or deleting an event leaves its Confirm task open (the task loses its link on delete) | — | The user can close the task by hand; no data is lost. | post-feedback |
| Renaming an event does not rename its "Confirm: …" task | — | The task keeps its link to the event, which shows the current name. | post-feedback |
| Undo of an event date change cannot restore an empty date | — | Events always need a date, so the empty case only affects types turned into events later. | post-feedback |
| Store "events hidden" in saved views instead of resetting on each visit | — | Saved views (perspectives) do not exist yet; the legend toggle shows them in one click. | with perspectives |
| A type turned into an event type later gets no Confirm tasks for existing records until each is edited | — | Turning the flag on is rare; editing the record creates the task. | post-feedback |
| Show events on the entity page and table, and a filter for planned versus confirmed | — | The graph inspector and the create dialog cover the pilot journey. | post-feedback |
| Let a member change or clear the node that represents them from the account menu | — | The first-visit dialog and the API (`PUT /me/node`) support it; "Later" hides the dialog for the session. | post-feedback |
| Assign tasks to members who have not picked their node (the Confirm task is unassigned for them) | — | The first-visit dialog asks every member to pick one. | post-feedback |
| Draw dotted planned-event links in the grouped (column) layout and the React Flow benchmark adapter | — | The free graph layout is the main view. | post-feedback |
| Admin command to unlink a member from a node they claimed by mistake | — | Security review L1: claims are limited to people types and the member can change their own; an admin override needs a manual-only command. | post-feedback |
| Picking your node takes the workspace write lock (all `membership.*` commands do); consider a lighter lock with the unique index guarding races | — | Security review L2: the command is short and writes one row; contention needs repeated calls by a signed-in member. | post-feedback |
| Audit the link removed when a node is deleted permanently (the member's link cascades away) | — | Permanent deletion is administrator-only and already audited for the node. | post-feedback |

## Power / interest follow-ups (ADR-0018)

| Item | Requirement | Why it can wait | Target |
|---|---|---|---|
| Rename the four power / interest labels and the "Power / interest" name per workspace | — | Fixed labels cover the pilot; keys are stable, so renaming later loses nothing. | post-feedback |
| Filter the graph and entity table by power / interest | G05 | The legend explains the badge; nodes can be found by search. | post-feedback |
| Store the badge toggle in saved views instead of this browser only | — | Saved views (perspectives) do not exist yet. | with perspectives |
| Show power / interest in Time travel | — | The replay history trigger records a fixed set of node fields; adding one needs a trigger change and backfill. | post-feedback |
| Show and edit power / interest on the entity page and table | — | Graph inspector, create dialog and Change Set review cover the pilot journey. | post-feedback |
| Draw the badge in the grouped (column) layout and the React Flow benchmark adapter | — | The free graph layout is the main view. | post-feedback |
| Browser test for the Power / interest checkbox in the import review | — | The API test covers proposing, editing and applying the flag; the import page has no component tests yet. | post-feedback |
| Decide whether power / interest needs the assessments setting before production use (ADR-0017) | §5.6 | It is a plain node field. | Before production use |
| Undoing a power / interest change after the flag was turned off is refused (`power_interest_not_enabled`); decide whether undo may restore it anyway | — | Safe failure with a clear error; no data is lost. | post-feedback |

## Workspace bootstrap follow-ups (ADR-0015)

| Item | Why it can wait | Target |
|---|---|---|
| Schema items in the Change Set engine, with undo of a schema import as one step | The administrator's fingerprinted confirmation meets ADR-0006; unwanted types can be archived in the ontology pages. | post-feedback |
| Manual column mapping: choose the name column, map a column to an existing property, add a property during review, merge two proposed types | Labels, datatypes, options, endpoints and inclusion are editable; inference covers common sales sheets. | post-feedback |
| Server-side background processing for long Claude imports | The browser drives one section per request with progress, pause and resume. | post-feedback |
| Ask about near matches before creating, instead of keeping them apart with a "Check whether …" task | One-step import: near matches stay separate records and the importer gets a task; merging them is manual today | post-feedback |
| Let an editor create a graph whose file needs new types (they must ask an administrator) | Schema changes stay administrator-only | post-feedback |
| Long imports run in one request at Create graph (records are applied batch by batch in that request) | Fine for who's-who files; move to background processing if a large file times out | post-feedback |
| One-step import: the review shows note and property counts, not their text, and only the first 200 records, yet Create graph applies them all (security review M2, 2026-12-18) | The product owner chose one smooth step over batch review; every item quotes the file and stays in Change sets with undo. Show note text in the review, or keep notes as a draft change set, if pilots find unwanted notes | After pilot feedback |
| One-step import: the graph can change between the review and Create graph, so a record reviewed as new may merge into one added meanwhile (review L2) | Merging only reuses existing records; nothing is overwritten | post-feedback |
| Task titles for refused import items include the refusal message (review L3) | Refusal messages name fields and rules, not values; tasks are workspace content, not audit entries | post-feedback |
| A spreadsheet read locally is staged with AI origin, so its records show as AI-extracted (review, pre-existing) | Same as before the one-step import | post-feedback |
| Regression test for tasks created for items blocked by a refused record | Hard to provoke a refusal now that undated events and missing fields are handled before creating; the code path reads the change set's blocked list | post-feedback |
| Share an import run with other members | Runs are private like chat history; the staged Change Sets are visible to every member. | post-feedback |
| Show differing values per record and let the importer choose | The first value is kept, the difference is counted, and nothing is overwritten. | post-feedback |
| Relationship validity dates and properties from the file | Relationship properties are not modeled yet (M1.7). | with M1.7 |
| OCR for scanned PDFs, .xls and .ppt legacy formats | Text PDFs and current Office formats are supported. | post-feedback |
| Live Anthropic evaluation of the bootstrap prompts (scan, consolidation, extraction) | The flow is tested with a mocked provider and local tables. | with Claude pilot evaluation |
| Tune inference on pilot files (name column, grouping columns, select detection, relationship labels from headers) | Heuristics are conservative and every proposal is reviewed. | post-feedback |
| A record preview beyond the first 200 records and search within it | Progress counts cover the whole file. | post-feedback |
| Retention for stored import runs (the full document text is kept until the importer deletes the run) | Runs are private and deletable. | Before production use |
| Hand an editor's import to an administrator when it needs new types (runs are private, so an administrator re-imports today) | Administrators can run the import themselves. | post-feedback |
| The import note "No tables or Entity lines were found. Use Claude to analyze prose." shows even when Claude read the file | Misleading but harmless; the proposals below it come from Claude. | post-feedback |
| Octopus AI's suggested questions name DGE demo records in every workspace, including a new empty one | The questions are examples; a question about a missing record gets a "not found" answer. | post-feedback |
| The record extraction prompt still tells Claude to leave out opinions and family details, which ADR-0021 now allows in notes | Import creates records, not notes; notes are added by people or proposed in chat. | With notes follow-ups |
| Some Claude quotes from PDFs still miss the exact text (6 of 32 proposals in a pilot who's-who PDF) and are left out | Each section is read and most proposals keep their passage; likely spacing or accent differences to match more loosely | post-feedback |
| Proposed node and relationship types still vary between imports of the same file (17 to 21 relationship types before merging in a pilot PDF) | Records and links are now stable to within a few; the schema review lets the administrator merge or untick types. A second schema reading or a fixed starter schema would narrow it | post-feedback |
| A Claude import now makes about three calls per 4,000 characters of prose, so a 100,000-character document uses about 76 of the pilot's 240 daily calls | Reading twice in smaller sections found about twice as many records in a pilot who's-who PDF; raise the budget or skip the second reading for long files if it bites | post-feedback |
| Imports started before the smaller sections resume with a different section split | Harmless (a part may be read twice), but re-uploading gives the cleanest result | post-feedback |
| Save default import instructions per workspace, so users don't paste them each time | The default ships in the app; users edit it per import | post-feedback |
| Imported note text is not checked against its quoted line; claim type and the personal marker come from Claude | Notes are staged for review with their source passage; consider forcing imported notes to observation, unverified (security review, low) | post-feedback |
| Import instructions are user text that can steer Claude, for example towards over-extracting personal details | Grounding and review still apply; instructions stay on the run until it is deleted and are visible only to its owner (security review, low) | post-feedback |
| Missing negative tests for import instructions: a viewer or outsider sending instructions, an editor applying a proposal that only sets notes or a second line on a new type | Existing role checks cover these paths; add explicit tests (security review) | post-feedback |
| Milestones from an import don't get their owner yet: the relationship type isn't marked as naming the owner | Claude can link "has owner"; an administrator marks the type as naming the owner afterwards | post-feedback |
| Every planned event from an import creates a "Confirm: …" task for the person who applies it | The event rule applies to imports too; a large import may create many tasks | post-feedback |
| Reject a reused request ID with a different file instead of returning the earlier run | The browser generates a new ID per upload. | post-feedback |
| Cache the staging plan instead of recomputing it with a graph snapshot on every view | Resolution of 3,000 records takes about 0.2 s. | post-feedback |
| A parse that exceeds its time limit keeps running in its worker thread until it finishes | The request returns, the event loop stays free, and archives are bounded. | before production use |

## Change Set follow-ups

| Item | Why it can wait | Target |
|---|---|---|
| Stage property edits on existing entities, broader relationship edits and more commands | The first AI journey can create entities and links, rename entities, and update relationship dates. Extend the typed operation list and compensation as AI tools need it. | with M2.2 |
| AI source spans, matching and contradiction proposals, and verified source evidence | Manual staging supplies the review and application path. Capture and AI will attach provenance when they generate proposals. | with M2.3 / M3.0 |
| Apply independent dependency groups separately and support larger batches | Small proposals are capped at 20 items and apply in one transaction. A failed item rolls back all approved items. | with CSV import / post-feedback |
| Broader proposal editing and refresh after a graph version conflict | The review UI edits names, dates and duplicate acknowledgments. A producer can restage a proposal after newer graph edits. | with M2.3 |
| Retention for rejected and abandoned proposals | Retention and redaction must cover staged text and compensation snapshots before production use. | before production use |

## AI-readiness carries (must land with M2)

- **Live evaluation:** provision the Anthropic account and model ID, then evaluate the single agent (ADR-0016) on synthetic cases for grounding, name resolution, change accuracy, latency, and cost. The earlier fixed-route smokes (`evaluate_ai.py`, `evaluate_kickoff.py`) were removed with the routes they exercised; the release targets remain in `evals/thresholds.yaml`.
- **Single agent follow-ups (ADR-0016):** add tools for full evidence notes, a recap of changes since the last sign-in (the chat route was removed; only the replay recap endpoint remains), opportunity MEDPICC edits, and archive/delete changes behind explicit confirmation; enforce inline source links after reads (an answer without them falls back to a Sources list); add streaming progress and durable usage metering; add an end-to-end test of applying an agent draft; remove the now-unused `change_set.revise_task_draft` command, the `capture_text` Change Set source, and the replay `since_login` helpers; old saved chat turns of removed kinds are skipped rather than migrated.
- **AI writes:** the agent stages every change for review (ADR-0016). Implement the direct-execution policy and cumulative bulk limits before ever enabling direct execution.
- **AI tool schema:** omit fields for manual-only actions. `ctx.origin` is required and fails closed.
- **Confirmation tier:** dispatch enforces the `ai_exposure` confirmation tier, and delete requires a human-confirmation token.
- **Changes that are always staged, never direct:**
  - `update_node` alias replace or remove;
  - a `property_validity`-only update;
  - `acknowledge_duplicates=true`;
  - claim-type and verification changes.
- **Bulk threshold:** participants count toward it.
- **Read tools:**
  - reuse `incident_relationships`, `as_of_certainty`, `association_collapse` and `find_paths`;
  - report "possible" as unknown;
  - add a whole-request deadline or rate limit for graph reads before AI loops call them.
- **Change Set apply:** use the lock order plus `check_relationship_rules`. Staged relationship creates flag `flag_overlapping` duplicates.

## Known limitations and risks (accepted for MVP)

- **`find_paths` recall:** it can miss a path when a hub sits midway along an expanding side. `truncated` is then true, so it never reports "not connected".
- **Late evidence lost:** a relationship delete does not fingerprint evidence attached after the dialog opened (target: with Change Set or concurrency work).
- **Delete preview:** it counts evidence links, not items. Shared evidence arrives in M3.0, which then needs an orphan-only count and FOR UPDATE before the orphan check.
- **Re-dispute note:** an `update_claim` that changes nothing but carries a note returns 200 and does not record the note.

- **Browser suite timing:** under parallel workers the full e2e run had two 30-second timeouts (`m1-2.spec.ts:79`, `m1-3.spec.ts:166`) that passed on a single-worker rerun. Run with fewer workers or raise the timeout.

## Exports and handovers

- **Exports, handovers and notifications:** before building any of them (and before real client data), decide what they must exclude. At minimum, stakeholder assessments (by claim type) must stay out of client-facing handovers. | before production use

## Technical debt

- **API client generation:** `gen:api --default-non-nullable` remains a tooling chore.
- **Graph page:** the `window.__octopusCanvas` dev hook breaks if two canvases are mounted.
- **Large web chunk:** the build warns about chunk size.
- **Fixture packaging:** fixtures are not packaged for deployment.
- **Currency validation:** currency codes are not checked against ISO 4217 (before production use).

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

- **Drag between columns: keyboard and touch.** Moving a card between grouped-graph columns uses native drag and drop, so it works with a mouse only. Keyboard and touch users change the same group, power / interest or MEDPICC tag from the inspector. Add a "Move to…" item in the node menu if pilots ask. Dragging by type is not offered, since changing a record's type is a schema-level change.

- **Inspector simplification follow-ups (2026-12-20).**
  - Evidence and history for a record are no longer in the graph inspector; they stay on the entity page. Bring a compact version back if pilots miss it.
  - **+ Event** links the new event with the first relationship type that allows event → record. If several fit, there is no picker yet. The event is created first and then linked, in two requests: if the link fails, the event exists unlinked and the error is shown.
  - Hidden columns and the grouped-graph zoom are kept for the open page only, not saved with views or across reloads.
  - **Summarize with Octopus AI** appears only when Claude is configured; it asks the chat agent each time and is not cached.

- **Octopilot dictation (2026-12-20, PO decision).** The microphone uses the browser's built-in speech recognition, so in Chrome and Edge the audio goes to Google's or Microsoft's speech service, which is not an approved processor for client data; the tooltip says so. Replace it with an approved speech service, or on-device recognition only, before real client use if that is required. The paperclip opens the Import page; attaching a file inside the chat conversation itself is not built.

- **Octopilot model picker (2026-12-20).** Auto uses the deployment's configured model (Sonnet 5.5 on Azure). Opus 5.5 and Haiku 5.5 are sent as-is: if the Anthropic account can't use one, the chat shows Claude's error (for example HTTP 404) rather than falling back. Opus costs about twice Sonnet per token and the pilot limits count calls, not cost. The inspector's summary always uses Auto. Auto does not yet route requests to different models by difficulty.

- **Group categories follow-ups (2026-12-20).**
  - Change-set staging (AI, capture, import) only checks group labels; the category rules (one value per category, category applies to the type) are checked when the change set is applied, so a staged change can fail at apply time.
  - Restoring an archived duplicate Event or Milestone type isn't checked against the one-built-in-type rule; only creating a new one is refused.
  - A category widened to more node types during an import stays widened if the import batch is declined.
  - docs/DATA_MODEL.md doesn't describe group categories yet.
  - Time travel's "By group" layout still uses each record's first group rather than a chosen category, and has no category picker.
  - The graph remembers the chosen "By <category>" layout for the open page only; undo of a layout change restores the layout but not the category.
  - Categories and values can't be archived or deleted, and a value can't be moved to another category from the Groups page (the API supports moving).
  - The node type dialog saves the type first, then each changed category; if a category update fails, the type is saved and a message names the category to fix.
  - The import review doesn't show which category a proposed group belongs to.
- **Group categories: security review follow-ups (2026-12-20).** (1) "Create graph" lets an administrator's import add record types to an existing category (for example Company) as part of the same click; it is audited as that administrator's manual action, without the import run's id. Consider showing these widenings on the review screen and tagging the audit with the import. A staged batch, which can still be declined, only gives types to categories that have none yet. (2) The command bus does not itself refuse `manual_only` commands from AI-origin contexts (only `dispatch_reviewed` does); staging uses that path legitimately, so a narrower guard is needed. (3) Missing negative tests: a real node type id from another workspace in a category's types, moving a value into another workspace's category, a non-member reading categories, an editor's import leaving category types unchanged, and database-level RLS on `group_category`.
- **Task merge ("Same") follow-ups (2026-12-20).** Backend: (1) links that use the duplicate as their context are not re-pointed, and evidence on the duplicate's claims and links is not copied; both stay on the archived duplicate. (2) Values that no longer validate, aliases over the 20 limit and links that were skipped stay only on the archived duplicate and are not reported to the user. (3) Merging into an incomplete record that wasn't a draft saves it as a draft. (4) The legacy same-name backfill treats the newer record as the imported one (a heuristic). Frontend: "Fill in" saves the record as a draft when other required fields are still unanswered, even if it wasn't saved as a draft before; "Confirm event" on an incomplete, non-draft event fails with the server's missing-fields message (same as the event panel); there is no Reopen for done tasks.

### Record merge (Tasks → Same) follow-ups (security review, 2026-12-20)
- Evidence attached to the duplicate's values and links is not copied to the kept record; it stays on the archived duplicate. Copied values and links keep their claim type, origin, verification and asserter.
- What stays only on the archived duplicate is not listed to the user: values where the kept record already has an answer, values no longer valid for the type, aliases over 20, groups in categories the kept record already fills, links skipped (type or context archived, equivalent link exists), notes, tasks, events and opportunity data pointing at the duplicate, and links where the duplicate is only the context.
- No unmerge: restoring the duplicate brings its links back while their copies stay on the kept record.
- Merging into an incomplete record that wasn't a draft saves it as a draft.
- Closing a task through Edit (status Done) skips the resolve checks (missing fields, Same/Different).
- One link that breaks a rule on the kept record (for example a single-valued link) blocks the whole merge; it rolls back fully but the message can be unclear.
- The legacy backfill guesses that the newer of two same-named records is the imported one.

### Actionable import tasks follow-ups (2026-12-20)
- A record created despite a possible duplicate is created only when the server names exactly one existing record; with several, the import keeps today's "Add … by hand" task and doesn't create it.
- A task change set item the graph refuses at the end of an import (for example an add_dated task whose type was archived meanwhile) is dropped silently, as for other import tasks.
- "Add event" refuses a name already used by an event (possible duplicate, 409) with a message; there is no "create anyway" in the dialog. Links whose rule refuses them are skipped without being listed to the user. The event's status (planned/confirmed) uses the server's date, not the user's time zone.
- Legacy "Add the event … with its date" tasks backfilled by 0044 have no links (the import's links were not kept), and a task whose title was cut at 200 characters stays general.
- Editing an add_dated task's draft (name, type, links) isn't possible; only the dialog's name can change when adding.

### Import task actions: security review follow-ups (2026-12-20)
- The import acknowledges a single-match possible duplicate on the importer's behalf (PO design: a Same / Different task follows); the change_set.edit audit has no marker that it was automatic.
- Add event: planned vs confirmed uses the server's date, not the user's time zone.
- The 0044 backfill can turn a hand-written task titled "Add the event X with its date (not in F)" into an Add event task (same workspace only).
- Items stamped before this change with acknowledge_duplicates show origin manual instead of ai_extracted.

### Workspace deletion follow-ups (ADR-0025, 2026-12-20)
- The delete is immediate and permanent: no grace period, soft delete or restore.
- Retained audit partitions of deleted workspaces have no UI and no retention or archival policy; they keep actor user IDs.
- Only the creating administrator can delete; there is no way to hand that right to another administrator, and a demoted or departed creator leaves the workspace undeletable.
- Other members are not told; their notifications go with the workspace and open tabs show "not found" on their next request.
- The delete runs in one transaction; a very large workspace may hold its locks for a while, and an import or Octopilot turn running at that moment fails.
- The option lives on the Members page (no separate workspace settings page yet).
- After a delete, the browser still keeps ID-only local/session storage for that workspace (recent focus, graph positions, the self-node "later" flag); no content, but not cleared.
- The cascade test covers what the demo seed creates; change sets, Octopilot chats and import runs are covered only by the FK catalog check (all ON DELETE CASCADE).
- Tasks: the Done section's open/closed state isn't remembered between visits.

### Client sections from an import (2026-12-21)
- A Client section the workspace already has (same title) is left as it is: a second import adds nothing to it. Appending new points to an existing section would need a merge of the texts.

### Property delete, reorder and team power / interest (2026-12-21)
- Deleting a property is permanent: no undo, no restore, and its values also leave time travel. The confirm dialog does not ask to type the property's name (kept simple; the count warning and a red button only).
- Open Change Sets or task drafts that name a deleted property key fail validation when applied (unknown property); they are not rewritten.
- Edit forms already open on another tab with the deleted property get a validation error on save until reloaded; node versions are not bumped by the delete.
- Deprecated properties are not listed in the reorder (they keep their old order) and have no delete button, since the page doesn't show them; the API accepts deleting them.
- The `import` origin is reserved (nothing records it); it is labelled "Imported" and is not offered in the Origin filter.
- Power / interest is hidden for the team's own people by display only: a value can still be set through the API or a drag in the "By power / interest" layout before the client knows the record joined the team group. The Groups page and Change Set previews still show any stored value.
- The team check uses the members list (now carrying each member's node); a large workspace fetches it on the graph and entity pages.

### Important flags, rewrite and event link dates (2026-12-21)
- Notes imported before this change keep their "Source: …" line; no migration rewrites existing texts.
- A link to an event dated in the future keeps an unknown start: a start in the future would hide the link from today's graph and Octopilot's "what's coming up". It is not moved to the event's date when the event happens. Only a request with no validity gets the event's date; an explicit unknown start is kept.
- Rewrite with Octopilot covers the note form and the + Event title; renaming an existing event (entity editor / inspector name) and other free-text fields have no rewrite button. In local (fake) mode the rewrite is a simple filler-word cleanup, not a model.
- Rewrite calls are not audited (an assist that writes nothing) and share the pilot AI budget with chat and import.
- Important markers are drawn only within the replay histogram's date range; items outside it (for example future events) only appear in "Around this date" when the current day is near them. The timeline endpoint returns at most 200 items; no paging. Important items are not yet on the Milestones page or a dedicated Timeline view.
- Changing only a note's Important flag bumps its version but keeps no text revision; the replay capture does not record the event flag (it is not part of the graph snapshot).
- Octopilot can mark a proposed note or event important only when the user says so; Change Set previews don't yet show the flag.

### Rewrite, important flags, event link dates: security review follow-ups (2026-12-21)
- Rewrite with Octopilot shares the process-wide AI budget (3 concurrent, 30/min, 240/day) with chat and import: heavy use in one workspace can make Octopilot return 429 for every workspace. Limit per user or workspace, or give rewrite its own allowance.
- Change Set and Octopilot proposal previews don't show the Important flag on proposed notes and events.
- A link staged without a start date (e.g. Octopilot create_event with involves) gets the event's date when applied; the review shows it as unknown.
- Missing negative tests: the important timeline excludes archived events/notes/records and types with notes off; Octopilot's important stays staged until applied; rewrite returns 429 when the budget is used up.
- GET /timeline/important doesn't set Cache-Control: no-store (the recap endpoint does).

### UI refresh (2026-12-21)
- The canvas doesn't refit when the window or the Octopilot panel is resized; press Fit (bottom-right) or 0.
- Node labels are one style: Cytoscape can't make the second line smaller or muted, so the type label is not visually secondary.
- On narrow canvases the toolbar hides the layout and opportunity names (icons and tooltips remain); below about 900px it can wrap to two rows.
- The legend card can cover a node in the bottom-left corner; it folds but doesn't move away from nodes.
- Other pages (Entities, Tasks, Milestones, Client, admin) got the new tokens, buttons, menus and page titles but no layout pass of their own.
- Brand fonts (Neue Montreal, Sharp Grotesk) now apply only to the logo wordmark; body and headings use Inter.
- Node shadows: Cytoscape has no drop shadow for nodes, so depth comes from the canvas-coloured ring and the hover halo only.
- The Octopilot ring marks Octopilot's context while its panel is open, even after "Clear selection" in the panel (the panel keeps that state to itself).
- Suggestion icons are chosen from the suggestion's wording (summarize, connections, counts, add); a new kind of suggestion falls back to the chat icon.

### Header search and inspector pass (2026-12-21)
- Find Path removed from the UI (toolbar, P key, path panel and dialog, `path`/`asOf` URL params). The `/graph/paths` endpoint and Octopilot's path tool stay. Old bookmarked links with `path=` open the plain graph.
- Octopilot's context still follows the graph selection (existing behaviour); "Clear context" keeps it cleared until the selection changes. Pinning a context independently of the selection is not built.
- Node second line is an HTML overlay: it can draw over a neighbouring node, lags one frame during fast pans, and a long second line is clipped rather than wrapped.
- Header search keeps the old matching (name or alias, 250 ms debounce); no recent searches or type filters.

### Panels, events and zoom pass (2026-12-21)
- Semantic zoom thresholds (far < 0.45/0.55, close ≥ 0.9/0.8 in Cytoscape zoom) are a first guess; tune with pilot feedback. A band change rebuilds the stylesheet once.
- A selected merged event shows its full description only on hover; keyboard users read it in the inspector. Screen-reader descriptions don't yet include the merge count.
- Octopilot suggestions follow built-in kinds (event, milestone, opportunity, other) and the type's events flag; they don't yet use the record's relationships or properties (would need a lightweight context summary, no extra AI call).
- Panel widths: a width saved earlier by dragging is respected; the old auto-saved 352 px default is treated as "not chosen".

### Header and toolbar consolidation (2026-12-21)
- The header nav decides what goes into "More" from an estimate of each label's width, not a measurement; a very long workspace name is capped at 14rem.
- Time travel keeps its own toolbar row and timeline at the bottom; its amber "As of" chip doesn't collapse to an icon on very narrow windows yet.
- Search lives only on the Graph page (as before); other pages don't have ⌘K.

### Time travel on the main graph (2026-12-21)
- Historical neighbourhoods, expansions, edges and search are computed in the browser from one snapshot per moment (`/graph/replay/snapshot`, server-capped at the display limit); a very large workspace shows a truncated past graph. A server-side `as_of` on `/graph/neighbourhood` would scale better.
- In Time travel: the relationship inspector, events, notes, milestone details, MEDPICC tags and the AI summary aren't shown (no historical data for them yet); opportunity scoping and the MEDPICC overview fall back to the plain neighbourhood.
- Change highlighting is one halo style for added and updated records; removed records disappear without a fade, and added relationships aren't emphasised separately.
- Octopilot answers from live data during Time travel (labelled "Live data"); historical AI querying is not built.
- Time travel starts from a focused graph; the start screen (no focus) doesn't offer it. The replay demo (Project Atlas) was removed from the interface.
- The timeline ticks are evenly spaced per recorded step, not proportional to time.

### Events, milestones and rewrite pass (2026-12-25)
- Event types show Association ticked and locked, but are not stored as association types (events link through ordinary relationships, not participant roles); the box states how they are drawn.
- The built-in Description can still be deleted or renamed by an administrator; nothing protects it yet.
- Import (Create graph from a file) does not yet fill event or milestone descriptions; only Octopilot does.
- Milestones drawn as markers are not affected by the Events filter or the merge-events option.
- Client entries typed while creating a workspace have no rewrite button (no workspace exists yet).
- Migration 0049 (event "no colour") never ran on existing workspaces because of row security; 0051 lifts row security for its own backfill only.

### Built-in Person, Company, pick task and layout (2026-12-26)
- Import maps a proposed "Person" (and its job title or role) onto the built-in Person; a people type with another label (Contact, Stakeholder) is still created separately.
- Import and Octopilot don't produce Text list values yet (responsibilities arrive as text only when typed).
- The pick-your-record task is computed, not stored: it can't be assigned to someone else, given a due date or archived.
- The centred layout runs only when some record has power / interest; otherwise the organic layout is used. Label widths are estimated, pinned records aren't avoided, only single-link markers sit beside their record, outer rings can be wide, and the layout seed is ignored.
- The team look replaces the type colour and icon for team members; it can't be configured yet.


### Relationship notes (2026-12-27)
- Relationship notes can be added and removed, not edited (no revision history yet), and have no Important flag or personal marker; Octopilot does not read or propose them yet. Add when pilots ask.
- Merging two records re-creates the duplicate's relationships on the kept record but leaves their notes on the archived relationships (nothing lost, but harder to find). Move them on merge.
- Deleting a record cascades the notes of its relationships; the record's delete preview counts relationships but not their notes.
- If relationship notes become editable, add an append-only revision table like node_note_revision.

### Octopilot web search (2026-12-31)
- Change Set items prepared from web facts are not marked unverified automatically, and their web source is only in the description or note text. Carry origin "web" and the URL as evidence when claims gain a source field.
- No web fetch (reading a full page): only search results. Add web_fetch if search snippets prove too thin.
- No per-workspace administrator switch to disable web search; the per-message opt-in is the only control.
- Residual risk (ADR-0028): injected text could make Octopilot put workspace content in a search query. A stronger control would offer only search and name-level read tools in web mode, or split web lookup and graph work into separate turns.
- A chat retry saved before the web flag existed now hashes differently and gets a version conflict; edge case for in-flight requests during the deploy only.

### Octopilot schema matching (2027-01-01)
- Close-name matching of types and fields picks the one clearly closest name (reviewed in the Change Set, never applied directly); a field whose label is far from the user's words ("number of objects" for "Objects count") relies on Octopilot reading describe_schema first. No synonym list.
- describe_schema output is capped at 12,000 characters; a very large schema is marked truncated and Octopilot should ask for one type in detail.


### Display labels (2027-01-01)
- Display 1 can be a short text field only; the record's name and the field are kept equal both ways. Clearing the field keeps the name (a record always has one). Records archived when Display 1 is chosen are synced too; records whose field is "empty" or "none" keep their name unsynced until edited.
- The one-time sync on choosing Display 1 does not re-check duplicates or aliases, and does not re-evaluate drafts.
- Octopilot's schema summary does not yet say which field is Display 1; it still works because names and the field stay in sync.

### Hide records with no links (2027-01-01)
- "No links" counts only relationships still shown after the other filters, so hiding a relationship type or node type can also hide the records it connected. Saved views made before this filter open with it off.

### Work channel (2027-01-02)
- Existing events that describe delivered work keep their channel (or none); nobody reclassifies them automatically. Set the Work channel by hand, or ask Octopilot, when needed.
- Work is a channel, not a separate built-in type: if work events later need their own fields (effort, outcome), revisit ADR-0026.
- Event subjects: the 60-character cap applies to Octopilot's proposals only. Imports are asked for short subjects but not held to it, and people can still type longer names by hand.

### Events panel and Octopilot on the Client tab (2027-01-02)
- Closing the workspace events panel with × hides it until Octopilot is opened and closed again, or the page reloads; there is no separate "show events" button.
- The workspace events list shows up to 500 events and has no add button (events are added from a record, the graph or Octopilot).
- Octopilot can't remove a whole Client section through a Change Set; it removes points inside a section. Removing a section stays manual on the Client page.
