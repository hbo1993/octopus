# ADR-0017: Remove the Internal Only classification

- **Status:** Accepted (product owner, 2026-12-15)
- **Supersedes:** ADR-0002
- **Related:** ADR-0001, ADR-0003, ADR-0016

## Context
ADR-0002 added an `internal_only` distribution to nodes, relationships, property values, evidence, Change Sets and type defaults. It governed egress (exports, handovers, notifications, AI), and was propagated to derived records so it could not be laundered. In the pilot it made Octopus AI hard to use (local-only answers, filtering, opt-ins), it added a dimension to nearly every command and screen, and nothing outside the AI actually consumed it: exports, handovers and notifications do not exist yet.

## Decision
- Remove the classification entirely. There is no `distribution`, `effective_distribution`, `internal_only`, type default, downgrade command, anti-laundering floor or "Internal Only" label anywhere in the data model, API or UI. Every record is treated the same.
- Roles still govern actions, never visibility (ADR-0001). Claim type, origin, verification, lifecycle, business validity and evidence (ADR-0003) are unchanged. The `assessment` claim type stays.
- Migration `0033` drops the columns and the `distribution` enum. **The old classification values are not kept**; they cannot be restored by a downgrade. A pre-migration database backup was taken.
- When exports, handovers or notifications are built they need their own decision for what to withhold. Until then, stakeholder assessments must not appear in a client-facing handover (by claim type), and external disclosure stays administrator-only.

## Consequences
+ Simpler model, API and UI; the AI sees everything in a synthetic workspace (ADR-0016).
− There is no per-record way to keep content out of a future export. Content marked Internal Only before this change is now indistinguishable from other content.
− Real client data needs a new decision about egress controls before it is used (it is already blocked: the pilot is synthetic-only).
