# ADR-0001: Access model — client workspace isolation, shared visibility inside

- **Status:** Accepted (product owner, 2026-12-08)
- **Related:** PRODUCT_SPEC v0.2 §4, ADR-0002

## Context
v0.1 left project-level visibility and evidence permissions open. Reviews proposed sensitivity levels, clearances and project compartments to protect candid assessments. The product owner's goal is collective intelligence across all Unit8 consultants on the same client; internal compartments would fragment that knowledge and add heavy leak-testing burden (hidden nodes leaking via counts, paths, search and AI).

## Decision
- One isolated **workspace per client**. A consultant may be a member of several workspaces.
- Strict isolation between workspaces is mandatory; foreign data behaves as non-existent.
- **All authorized members of a workspace see the same knowledge.** Roles (viewer, editor, administrator) govern **actions**, never visibility.
- No project compartments, entity- or relationship-level restrictions, assessor roles or per-record ACLs. Projects are logical entities, not security boundaries.
- Members are authorized internal consultants. Client/guest access is out of MVP scope.
- Information not appropriate for every workspace member must not be entered.
- Because a membership grant exposes the whole workspace, it is governed: recorded reason, audit, notification of all administrators; `real`-data workspaces need two administrators or an organization-level reviewer; the last administrator cannot be removed. Workspace creation is an organization-level permission.
- Allowed actions per role are defined by the command × role matrix in spec §4.2.

## Consequences
- **+** Simple, testable authorization: membership check + role-action check. No in-workspace leakage channels to defend.
- **+** Knowledge sharing across projects is the default.
- **−** Viewers see assessments; onboarding must state this explicitly.
- **−** Sub-client confidentiality (e.g. M&A clean teams) requires a separate workspace.
- Future guest access would need a new design and ADR; it must not be added as an exception to this model.

## Alternatives rejected
- Sensitivity levels with clearances — contradicts the shared-knowledge principle; high policy and test complexity.
- Project compartments (now or reserved field) — same; removed entirely to avoid implying a boundary that does not exist.
