# ADR-0020: Milestones as nodes, with people-set status and acyclic dependencies

- **Status:** Accepted (2026-12-16)
- **Related:** ADR-0003, ADR-0004, ADR-0016, ADR-0019, PRODUCT_SPEC §5

## Context
Teams want to track goals with a target date and an owner, see how planned and confirmed events move them forward, and know which goals wait on others. Planned events (ADR-0019) already give dated, confirmable nodes.

## Decision
- **Milestone types.** A node type has an `is_milestone` flag, off by default, changed by administrators through the node type commands. A type is at most one of association, event and milestone. The demo template has "Milestone".
- **Fields.** The target date is the node's `starts_on` (required). `milestone_status` is `not_started`, `in_progress`, `at_risk` or `achieved`, with `milestone_status_changed_at` and `milestone_status_changed_by`. It is set only through the node create and update commands, by a person or by applying a Change Set a person reviewed; Octopus AI may propose a change but never writes it. Linked events never change it.
- **Owner.** A relationship type can be marked `is_ownership` (fixed at creation): its target owns its source. The demo's "has owner" runs from a milestone to a person, at most one per milestone.
- **Progress.** Read-time only: active event nodes linked to the milestone by a shown relationship, either direction, counted as confirmed or planned. The next date is the earliest linked planned event on or after today (database date).
- **Dependencies.** A relationship type can be marked `is_acyclic` (fixed at creation; not for symmetric types). Creating or moving a link that would close a cycle is rejected (`cycle_not_allowed`); links of an acyclic type take one advisory lock per type so concurrent links cannot form a cycle together. "Open dependencies" are the milestones a milestone depends on that are not achieved.
- **Achieving with open dependencies.** The change succeeds; the returned node lists `open_dependencies`, which the inspector shows as a warning.
- **Milestones tab.** `GET /milestones` lists active milestones by target date with status, owner, progress, next date, open dependencies and the last status change. Each row opens the node in the graph. Milestones are shown on the canvas (unlike events).
- **AI.** `create_milestone` and `update_milestone` are staged as Change Sets. The entity overview reports status as set by people, then progress, citing each linked event as planned or confirmed.
- **Audit.** Field keys only (`milestone_status`, `starts_on`, ...), never values.

## Consequences
- Milestones reuse node, relationship, Change Set, search and audit mechanisms.
- Turning `is_acyclic` on for an existing type, or editing the ownership flag later, is not supported yet (see BACKLOG).

## Amendments
- **Amended 2026-12-21:** Milestone is now a built-in node type in every workspace (migration 0042), not a flag administrators set on arbitrary types; a type's "Can have milestones" checkbox controls which records milestones may link to. Milestones are visible on the canvas. "Octopus AI" is now called Octopilot.
