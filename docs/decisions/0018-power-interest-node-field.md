# ADR-0018: Power / interest is an optional node field

- **Status:** Accepted (2026-12-16)
- **Related:** ADR-0003, ADR-0005, ADR-0017, PRODUCT_SPEC §5.5, §5.6

## Context
Teams want to mark stakeholders on the usual power / interest grid and see it on the graph. The governed Assessment object (§5.6) and configurable badges (M1.7) are not built yet. A full assessment slice (dimension, context, basis, confidence, expiry, workspace enablement) was proposed and rejected as too heavy for what is needed now.

## Decision
- A node type has a `has_power_interest` flag, off by default, changed only by administrators through the existing node type commands.
- A node of such a type holds at most one of four stable keys: `manage_closely`, `keep_satisfied`, `keep_informed`, `monitor`, or nothing. Empty means not set and is never shown as Monitor.
- The value is a plain node field. It is written through the existing create and update node commands, with the same validation, roles, transactions and audit (the field key only, never the value). It carries no separate claim dimensions.
- Turning the flag off hides stored values; turning it on again shows them. Nothing is deleted.
- It is meant for types whose records are individual people taking part in the work (employees, contractors, consultants, client contacts, stakeholders), never for organizations, teams, projects or other things. Workspace import proposes it for people types (Claude's `is_person` flag, or a label check for the local analyser); the administrator can change it in the review before the types are created. The DGE template turns it on for Person.
- Octopus AI can propose a value only as a Change Set item, from what the user or their notes state, and only on people. Creating or changing node types stays manual (ADR-0006).
- The graph draws a small badge on the node's top-right edge: a distinct white glyph on a coloured disc per value (star, thumbs-up, megaphone, eye), named in the legend and inspector. Showing or hiding badges is a view preference kept in the browser, never a graph write.

## Consequences
- **+** Small, uses existing commands, audit and Change Set review; no parallel badge or assessment system.
- **−** It does not get assessment governance (basis, expiry, challenge). If it should, it moves to an assessment dimension when assessments are built (backlog).
- **−** Labels are fixed for now; renaming per workspace is in the backlog.

## Amendments
- **Amended 2026-12-21:** The value is still stored on `node.power_interest` and `has_power_interest`, but it is now presented as the built-in **Power & interest** group category next to the workspace's other categories (migration 0042), with the values Manage closely, Keep satisfied, Keep informed and Monitor. Panels hide it for the team's own members (for example Unit8). "Octopus AI" is now called Octopilot; the proposal rule is unchanged.
