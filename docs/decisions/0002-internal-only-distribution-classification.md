# ADR-0002: "Internal Only" is a distribution classification, not an access control

- **Status:** Superseded by [ADR-0017](0017-remove-internal-only.md) (product owner, 2026-12-15). Originally accepted 2026-12-08.
- **Related:** PRODUCT_SPEC v0.2 §4.3–4.5, ADR-0001, ADR-0003

## Context
Candid stakeholder assessments and internal notes must not reach clients or third parties, but ADR-0001 rules out hiding them from workspace members. Protection therefore has to apply at the points where content leaves the workspace.

## Decision
- Two classifications: `standard` and `internal_only`, settable on property definitions, edge types and individual records. **Assessments are always Internal Only.**
- Defaults can be set on node types, property definitions and relationship types. **Effective classification** at egress is the most restrictive of type default, record and attached evidence.
- Records created by capture, AI or derivation from Internal Only inputs default to Internal Only (no laundering).
- Downgrading to Standard is administrator-only, requires a reason, is audited, notifies administrators, and is never available to AI.
- Internal Only content is fully visible to members in graph, search and AI.
- It is excluded by default from exports, external notifications, client-facing handovers and template exports.
- It propagates: AI summaries, briefs and recommendations using any Internal Only input are marked Internal Only.
- **Client-facing handover** always excludes Internal Only content and all stakeholder assessments, with no override.
- **Authorized external disclosure** is exceptional, administrator-only, targets non-client recipients only, follows an approved organizational process (reference recorded), requires selection, reason and confirmation, and is audited. The client can never receive Internal Only content or assessments through it. Subject-access responses follow a separate legal process.
- Template export is administrator-only, logged, reviewed and schema-only; Internal Only definitions are dropped.
- **Limits are stated explicitly:** controls reduce accidental disclosure of correctly classified content through governed product paths. They do not prevent misclassification, wrong membership grants, or deliberate disclosure (screenshots, copy/paste). Those are governed by policy, contracts, training and audit. Membership grants are therefore governed separately (ADR-0001, spec §4.2).

## Consequences
- **+** Protects against the most likely leak (accidental export/handover) without fragmenting knowledge.
- **+** One enforcement point at egress paths, easy to test.
- **−** Relies on users classifying correctly; mitigated by definition-level defaults and assessments being always Internal Only.
- **−** Classification propagation in AI output requires tracking inputs per response.

## Implementation notes
- **M1.2 (2026-12-09), definition defaults.** Downgrading a node type, property definition or relationship type `distribution_default` from Internal Only to Standard stays on the existing `ontology.update_*` commands. It is administrator-only, manual only (AI-origin requests get `403`, even with confirmation), needs `confirm: true` and a non-empty reason, records the reason in the append-only `distribution_default_downgrade` governance table (not in the audit log, which records the field keys `distribution_default` and `reason` only), and notifies every administrator. This reuses the `membership.add` pattern (`membership_change.reason` plus admin notifications). It affects new records only; existing records keep their classification. The record-level downgrade (`governance.downgrade_distribution`) remains M1.12. See DATA_MODEL §3.1 and §12.
