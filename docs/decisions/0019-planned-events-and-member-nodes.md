# ADR-0019: Planned events as nodes, with a Confirm task and member nodes

- **Status:** Accepted (2026-12-16)
- **Related:** ADR-0003, ADR-0004, ADR-0016, ADR-0018, PRODUCT_SPEC §5

## Context
Teams want to record future meetings and visits in the graph, linked to the people and organizations involved, and be reminded to confirm they happened. Tasks were assigned to graph nodes only, and nothing linked a signed-in member to the node that represents them.

## Decision
- **Event types.** A node type has an `is_event` flag, off by default, changed by administrators through the node type commands. An association type cannot be an event type. Templates may supply one; the demo has "Event" and an "involves" relationship.
- **Event fields.** An event is a normal node. Its business date is the node's `starts_on` (required for events). Its status is a separate `event_status` field, `planned` or `confirmed`, and not the claim lifecycle: a planned event is still an active record that search, AI and the graph see. The status is only returned for event types.
- **Links.** Events link to other nodes with ordinary typed relationships. While an event is planned, its links are drawn dotted on the canvas; this is derived in the client from the event's status.
- **Hidden by default.** Event types start hidden through the legend's type filter on each visit. This is a view default, never stored on the node or its claim.
- **Confirm task.** Creating a planned event, manually or by applying a Change Set, creates one task in the same transaction: "Confirm: <title>", due the day after the event date, assigned to the creating member's node, related to the event. A unique index allows one task per event. Changing the date moves the due date; confirming the event marks the task done; setting it back to planned reopens it. Marking the task done does not confirm the event.
- **Member nodes.** Each member may link themselves to one active, non-event node in the workspace (`member_node`, one per member, one member per node). Only the member can set their own link (RLS and the command check the user). Every workspace gets a team group (setting `team_group_name`, default "Unit8"); a member who creates their own node is put in it. The first visit to a workspace asks the member to pick or create their node; "Later" postpones it for the browser session.
- **AI.** Octopus AI can propose `create_event` and `update_event` (confirm or move) as Change Sets only. Reads describe a planned event as not having happened yet, and the system prompt tells Claude to call it a plan and cite it.
- **Audit.** Event and task changes record field keys (`starts_on`, `event_status`, `confirmation_task`, `self_node`), never values.

## Consequences
- Events reuse node commands, validation, roles, audit, search and the Change Set engine; no parallel model.
- Time travel does not show event status yet, and reminders beyond the task are not built (see BACKLOG).

## Amendments
- **Amended 2026-12-21:** Event is now a built-in node type in every workspace (migration 0042), not a flag administrators set on arbitrary types; a type's "Can have events" checkbox controls which records events may link to. Events with a channel are shown by default; others stay hidden until the Event type is shown. Deleting an event closes its Confirm task, and the task offers Done and Delete event. "Octopus AI" is now called Octopilot. See [ADR-0026](0026-events-as-interactions.md) for channels and graph rendering.
