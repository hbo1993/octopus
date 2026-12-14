# ADR-0015: Workspace bootstrap from a file

- **Status:** Accepted (product owner, 2026-12-14, including the policy changes below)
- **Date:** 2026-12-14
- **Related:** PRODUCT_SPEC v0.2 §4.2, §7.2; ADR-0001, ADR-0002, ADR-0004, ADR-0006, ADR-0011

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

Runs are stored in `bootstrap_run`, private to the member who started them (owner-only RLS plus membership, like chat history). Bootstrap is available in synthetic workspaces only. A file marked Internal Only is never sent to the provider, and its records and links are Internal Only.

### Policy changes (accepted by the product owner, 2026-12-14)
- `graph.create_group`: AI exposure `manual_only` → `confirmation`. Groups proposed from a file are created only through an administrator's confirmation of the reviewed schema; there is still no direct AI path. Groups are not in the ADR-0006 manual-only list (membership, roles, governance, assessments, downgrade, exports, handovers, disclosure). The product owner accepted that this applies to group creation generally: Octopus AI may propose groups, and an administrator's confirmation creates them.
- New `bootstrap.apply_schema`: admin, manual only, `update` lock.

### Independent security review (2026-12-14)
No critical findings. Fixed before handoff: the upload body limit, a race between two schema applies, ungrounded aliases and descriptions influencing entity matching, parsing on the event loop, an encoded-entity bypass, replayed batch keys, the role required to delete a run, and a whole-word name check. A note now warns that an Internal Only file's labels and options become workspace schema. Remaining items are in the backlog.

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
