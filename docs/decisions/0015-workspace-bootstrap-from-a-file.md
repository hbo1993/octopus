# ADR-0015: Workspace bootstrap from a file

- **Status:** Accepted (product owner, 2026-12-14, including the policy changes below)
- **Date:** 2026-12-14
- **Related:** PRODUCT_SPEC v0.2 §4.2, §7.2; ADR-0001, ADR-0004, ADR-0006, ADR-0011

## Context
A new engagement usually starts from a large file the sales team gathered: account lists, contacts, opportunities and narrative notes. That file defines what the graph should contain, so it should also define the schema. Project kickoff (§7, "Start a project") reads at most 60,000 characters of text, stages at most 20 records, does not propose properties, groups or opportunities, and leaves every new type to be created by hand in separate dialogs followed by a full re-analysis. That is too slow for the first day of an engagement and leaves the most consequential decision, the schema, without a coherent proposal.

## Decision
Add a **workspace bootstrap** flow (Account → Import a file, also linked from the AI panel):

1. **Import.** Accept .xlsx, .csv, .tsv, .docx, .pptx, .pdf, .md and .txt up to 10 MB and 1,000,000 characters. Every format becomes one plain text; a spreadsheet row becomes one line (`Header: value | Header: value`) so source quotes are verifiable. Uploads are untrusted: size, archive members (20 MB each, 30 MB in total) and expansion, rows, sheets and pages are bounded; XML is parsed with defusedxml and any DTD is rejected; parsing runs in a worker thread with a 30-second limit. Only the upload route accepts a body above the default 256 KB (14 MB, for a base64 file of 10 MB).
2. **Ontology proposal.** Tables are inferred locally and deterministically: one node type per table, a name column, typed properties (money with currency, date with precision, single/multi choice with options, URL, number, percentage, boolean, text, personal-data flag for contact fields), reference columns that name rows of another table as relationship types, and grouping columns (Region, Industry, Business unit…) as groups. Prose is scanned per section by Claude when the user opts in; proposals without a verifiable quote are dropped; one consolidation call, which receives labels and counts but no document text, merges synonyms. A deal-like type maps to the built-in `opportunity` type; Champion and Economic buyer columns and MEDPICC note columns map to the opportunity's MEDPICC fields instead of new relationship types or properties. Proposals are matched to existing types, properties and groups, which are reused unchanged.
3. **Schema review and apply.** The importer edits labels, datatypes, options, currency, inverse labels, endpoints and inclusion. Evidence and matches stay server-owned. Applying requires an **administrator** when anything new would be created (`bootstrap.apply_schema`, admin, manual only, workspace FOR UPDATE lock) and a fingerprint of the exact reviewed proposal. The handler locks the run row, rechecks its version, phase and fingerprint, runs each part as the existing reviewed ontology or group command (`dispatch_reviewed`) and advances the run, all in one transaction, so a double submit cannot create types twice and authorization, validation and audit are identical to the manual forms; each part is audited with source `bootstrap`.
4. **Extraction.** Table rows are already records. Prose sections are extracted by Claude against the approved schema; every record, value and link must quote the document exactly and use an approved type, property, relationship type or group. Aliases, groups and descriptions are kept only when they appear in the record's own quote, and names must appear as whole words.
5. **Entity resolution.** Mentions merge automatically only on strong evidence: same type and the same name ignoring case, accents, punctuation, honorifics and word order. Aliases are read by the model, so a match through an alias, within the file or with an existing node, is always a question. Near matches (similar spelling, an initial for a first name, a similar existing node) become questions the importer answers; affected records wait. Different values never block a record: the first value is kept and the difference is reported.
6. **Batch staging.** Records are staged as ordinary Change Sets (source `capture_text`, AI origin, synthetic only, source quotes attached as evidence) of at most 20 items in dependency order: new records, opportunities with their champions and economic buyers, missing values and groups on existing records, then links. The plan is recomputed from the stored records and the live graph each time, so existing records are reused, filled values are never overwritten, and items the reviewer declined (unapproved, rejected or undone) are not proposed again.

Runs are stored in `bootstrap_run`, private to the member who started them (owner-only RLS plus membership, like chat history). Bootstrap is available in synthetic workspaces only.

### Policy changes (accepted by the product owner, 2026-12-14)
- `graph.create_group`: AI exposure `manual_only` → `confirmation`. Groups proposed from a file are created only through an administrator's confirmation of the reviewed schema; there is still no direct AI path. Groups are not in the ADR-0006 manual-only list (membership, roles, governance, assessments, exports, handovers, disclosure). The product owner accepted that this applies to group creation generally: Octopus AI may propose groups, and an administrator's confirmation creates them.
- New `bootstrap.apply_schema`: admin, manual only, `update` lock.

### Independent security review (2026-12-14)
No critical findings. Fixed before handoff: the upload body limit, a race between two schema applies, ungrounded aliases and descriptions influencing entity matching, parsing on the event loop, an encoded-entity bypass, replayed batch keys, the role required to delete a run, and a whole-word name check. Remaining items are in the backlog.

### One-step import (accepted by the product owner, 2026-12-18)

The product owner found the stepwise flow (apply the schema, answer near-match questions, stage and approve batch after batch) too heavy for starting a workspace, and asked for one smooth step with tasks for anything missing. The flow is now:

1. **Read everything first.** The scan proposes the schema and the extraction runs straight after it, against the proposed (not yet applied) schema. Nothing is written while the file is read.
2. **One review.** The importer sees the proposed types (still editable), the records, links and client entries found, the tasks that will be created, and picks which person in the file is them (or "add me as a new person"; Claude's suggestion matches the member's display name).
3. **Create graph** (`POST …/bootstrap/{run}/create`, with the fingerprint of the reviewed proposal). This one confirmation is the human approval for the whole import (ADR-0006, ADR-0016): it applies the schema (administrator only when it adds types, as before), then stages each batch as an ordinary AI-origin Change Set with its source passages and applies it at once as the importer. Same commands, validation, audit and undo as before; the Change Sets stay in the history.
4. **Missing information becomes tasks**, assigned to the importer's own node: an event or milestone without a date, a required field the file leaves empty (the record is saved as a draft), two names that may be the same record (they are kept apart instead of asking), and any item the graph refuses (it is left out, the rest is applied).

Create graph saves what it still has to do (who the importer is and the pending tasks) before it writes anything, so if it stops part-way (an ontology edit at the same moment, a timeout) the page offers **Continue creating**, which finishes without creating anything twice. Items that depended on a refused one become tasks too, and if linking the importer to their node is refused, the tasks stay unassigned instead of failing the import.

**Accepted tradeoff (independent security review, 2026-12-18).** No critical or high finding. The one confirmation covers more than the importer reads: notes and property values appear as counts and only the first 200 records are listed, yet all are applied. The product owner chose the smooth step; every item still quotes the file and can be undone in Change sets. This is logged in the backlog to revisit with pilot feedback.

The old endpoints (`/schema`, `/decisions`, `/stage`) remain for API compatibility; the web uses `/create`.

## Alternatives considered
- **Schema items inside the Change Set engine (ADR-0004).** It would give one review surface, but it needs new item kinds, labels, fingerprints and compensations (archiving types) across the engine and its UI. Schema changes already require an administrator's explicit preview and confirmation under ADR-0006, and the reviewed proposal plus fingerprint provides exactly that. Deferred; recorded in the backlog.
- **Raising the 20-item Change Set limit.** Larger atomic batches make a single failing item roll back everything and make review harder. Recomputed dependency-ordered batches keep the existing limit and its guarantees.
- **Sending tables to the model.** Deterministic table inference is exact, cheaper and keeps quotes trivially verifiable; the model is used only for prose.

## Consequences
- **+** One file sets up a coherent schema and populates the graph in a few reviewed steps; re-importing an updated file only fills gaps.
- **+** Every write still goes through the existing authorized, validated and audited commands; the model never writes directly.
- **−** The schema apply is not undoable as a unit; an administrator archives unwanted types in the ontology pages.
- **−** Processing is driven by the browser, one section per request; there is no server background job yet.
- **−** Inference heuristics (name column, grouping columns, select detection) will need tuning on real pilot files.

## Amendments
- **Amended 2026-12-21:** The "synthetic only" limits above (staging and bootstrap available in synthetic workspaces only) no longer apply: every workspace is treated the same way ([ADR-0023](0023-one-data-mode.md)). Missing information now becomes typed tasks with direct actions: confirm an event (Done / Delete event), possible duplicate (Same / Different, merge), add an event or milestone with its date (Add event), and fill in missing values (migrations 0043, 0044). The default import instructions are editable, and imported events take a channel when the file names one ([ADR-0026](0026-events-as-interactions.md)).
