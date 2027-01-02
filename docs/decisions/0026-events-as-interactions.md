# ADR-0026: Events are interactions (event channels), no separate Interaction type

- **Status:** Accepted by the product owner (2026-12-21)
- **Related:** ADR-0004 (Change Sets), ADR-0006/ADR-0016 (AI execution), ADR-0015 (import),
  ADR-0019 (events), ADR-0021 (notes)

## Context
The default import instructions asked Claude for an "Interaction" node type (people "take part
in" an interaction) next to the built-in Event. Both describe the same thing: people meeting,
calling or writing to each other on a day. Two types split the history and the graph.

## Decision
- **An event is an interaction.** An event (node type with `is_event`) gets an optional
  **channel**: how it happened. It is already dated, links to several records, has
  planned/confirmed status, the Important flag and (now on by default) notes.
- **Channels are a per-workspace list** (`event_channel`: name, curated icon key, position,
  `archived_at`). Every workspace starts with Meeting, Call, Email, Chat, Workshop and Work (added by migration 0055 for dated pieces of work the team delivered). The list is
  schema: administrators create, rename, re-icon, reorder, archive and restore channels
  (`graph.create_event_channel`, `graph.update_event_channel`, `graph.reorder_event_channels`:
  admin, `manual_only`, never AI tools, never in a Change Set). Every member reads it.
- **On events:** `node.event_channel_id` (composite FK to the same workspace's channel). Create
  and update accept it on event types only (`event_not_enabled` otherwise); a foreign or unknown
  ID is `unknown_channel`, an archived channel can't be newly assigned (`channel_archived`) but
  events that hold it keep it. Audit field key `event_channel` (IDs and keys only). Change Sets
  carry it on `create_node` and `edit_node_fields`; Octopilot names a channel (resolved against
  the active list, unknown names return a tool error) and only stages the change. Imports map a
  channel name case-insensitively and leave it empty otherwise.
- **Graph:** events with a channel are shown by default (others stay hidden until the Event type
  is shown). A channel event between two visible participants is drawn like an association (the
  channel icon on the line); with three or more, as a small hub with the channel icon.
- **Converting existing "Interaction" types (migration 0048).** For each workspace with an
  active, non-built-in, non-association type whose key or label is "interaction", every record
  becomes a confirmed event of the workspace's event type, dated by its existing business date
  or else its creation day (UTC). Nothing is lost: node IDs stay (links, notes, aliases, evidence
  and history stay attached); property values keep their rows and move to an identical event
  property or to a copy of the definition on the event type (suffixed key on a clash, never
  required); relationship types that allowed the old type as an endpoint also allow the event
  type; each active converted record gets a "Give the date of …" task for the workspace creator;
  the old type is archived, not deleted, which also makes the conversion run once.

## Consequences
- Channels are not recorded per revision: time travel shows an event's current channel.
- Group categories that applied to the old Interaction type are not extended to events; the
  records keep their stored group values.
- Association-type "Interaction" types are not converted (their participants model is
  different); none are known.

## Amendments
- **Amended 2026-12-21:** Graph rendering as built: an event with two participants is one line with a hexagon at its midpoint holding the channel (or type) icon, filled with the type colour; Event types default to "No color" (graph background with an outline, migration 0049). Three or more participants give a small hub node. Event link labels are never shown. The **Merge events** toolbar toggle (on by default) merges events between the same records with the same channel into one marker with a count bubble, and the inspector steps through them latest first. The legend's Event menu shows events with a channel (default), important only, all, or none. Right-click one or several selected records to **Add event…**. An undated ongoing collaboration is a "collaborates with" relationship, not an event.
