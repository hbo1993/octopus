# ADR-0004: Generic Change Set engine

- **Status:** Accepted (product owner, 2026-12-08)
- **Related:** PRODUCT_SPEC v0.2 §7.3, ADR-0006

## Context
Capture from meeting notes was promoted into the MVP. The product owner required it to be built on a reusable mechanism rather than a notes-specific feature, so the same engine serves AI edits, imports, schema migrations and future integrations.

## Decision
A single Change Set engine:
- Items are typed domain commands (the same commands the UI uses), with temporary IDs so items can reference each other.
- Each item carries the claim dimensions it will set, its source span (for text sources), matching decision (existing / new / ambiguous), duplicate and contradiction markers, and rationale.
- Per-item approve, reject or edit; dependency validation between items.
- Apply: authorization and base versions rechecked; stale items revalidated; atomic per dependency group; idempotent; audited with source, proposer and approver.
- Contradictions are resolved explicitly (supersede / keep both with validity / reject), never silently.
- Undo by compensating Change Set.
- Open list of source types: `manual`, `ai_command`, `ai_inference`, `capture_text`, `import_csv`, `schema_migration`, later integrations.
- In the MVP, extracted changes are never applied without approval.

## Consequences
- **+** One review UX, one audit trail, one set of tests for all staged changes.
- **+** New sources (documents, email, meetings) add an extractor, not a new write path.
- **−** The engine must exist before capture and import; CSV import in M1 is its first user, which de-risks it early.
