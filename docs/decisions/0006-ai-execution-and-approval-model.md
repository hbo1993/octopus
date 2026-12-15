# ADR-0006: Octopus AI execution and approval model

- **Status:** Accepted (product owner, 2026-12-08); execution categories superseded for the pilot by [ADR-0016](0016-single-claude-agent.md): the agent stages every change for review and never executes directly.
- **Related:** PRODUCT_SPEC v0.2 §7.2, ADR-0004

## Context
v0.1 defaulted to previewing every AI change. That would push users back to manual editing or train them to approve without reading. Full AI/manual parity also implied AI could change membership and permissions.

## Decision
Octopus AI acts as the requesting user, with that user's role, inside the active workspace only. Operations are categorized:

| Category | Execution |
|---|---|
| Read (questions, search, briefs, paths) | Immediate |
| Explicit, unambiguous, low-risk command (allowlisted add/fill tool; every target resolves uniquely; no untrusted content read in the turn; cumulative count below threshold) | Direct execution after authorization and validation; result shown with one-click undo; audited as AI at the request of the user |
| Inferred, extracted or ambiguous changes | Reviewable Change Set (ADR-0004); nothing applied until approved |
| Consequential: delete/archive, merge, bulk above threshold (default 10), schema/ontology, changing claim type or verification of existing claims | Explicit preview and confirmation; ontology changes require an administrator |
| Membership, roles, governance settings, assessment enablement, Internal Only downgrade, exports, handovers, external disclosure | Manual only; no AI tool exists |

- **The server, not the model, assigns the category.** This prevents prompt injection (e.g. instructions hidden in pasted notes) from producing direct writes: any turn that read untrusted content yields a Change Set.
- **Affirmative instruction required (PO decision 2026-12-08):** direct execution additionally requires the user's message to be an affirmative, explicit, unambiguous instruction. Questions, hypotheticals/conditionals, negations, quotations and reported speech never trigger direct mutations. Intent classification is deterministic and server-side and fails closed: if intent cannot be established reliably, the operation is staged as a Change Set. Taint tracking and argument anchoring (accepted) are necessary but not sufficient.
- Overwriting an existing value is never direct; it creates a supersede entry via Change Set or confirmation.
- Approval binds to the approver and a fingerprint of the exact items; the approver's authority is rechecked at apply time; bulk thresholds count cumulatively so splitting cannot evade them.
- AI never creates, infers or scores assessments, and never sets strength unless the user stated it.
- All categories use shared domain services, validation, transactions and audit.

## Consequences
- **+** Fast for explicit commands; safe for inferred ones.
- **−** "Unambiguous" and "low-risk" need precise, tested definitions; the exact command list is an open M2 decision.
- **−** Parity is intentionally incomplete for security operations (asserted by test).

## Implementation notes
- **Ontology distribution default downgrade (M1.2).** `ontology.update_node_type`, `ontology.update_relationship_type` and `ontology.update_property_def` are otherwise `confirmation` commands for AI. Changing a `distribution_default` from `internal_only` to `standard` is enforced as manual only in the handler: a command context with `origin="ai"` gets `403 forbidden_action`, even with `confirm: true`. `WorkspaceContext.origin` is set only by server code, never from request input.
