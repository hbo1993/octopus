# ADR-0022: Client entries hold workspace-level context, not graph facts

- **Status:** Accepted (2026-12-16), as requested by the product owner
- **Related:** ADR-0001, ADR-0003, ADR-0004, ADR-0016, ADR-0021, PRODUCT_SPEC §5.6

## Context
Some knowledge about a client applies to the whole engagement and belongs to no single record: the engagement overview, the rules of engagement, the sponsor's stated priorities. Storing it as a node puts a non-entity in the graph; storing it as a note ties it to one record. Teams want to capture it when they create the workspace, keep it up to date, and have Octopus AI use it.

## Decision
- **Client entries:** each workspace has an ordered list of client entries. An entry has a title, text, a claim type (fact, observation, assumption or proposal; observation by default), an author, a creation date and the date of its last edit. Entries are not nodes or relationships and never appear on the graph.
- **Capture:** workspace creation has an optional step to add entries. It can be skipped; entries can be added later on the Client tab.
- **Editing:** editors and administrators add, edit, move and remove entries; viewers read them. Removing archives an entry. Edits keep the earlier title, text and claim type in an append-only revision table. The audit records IDs and field keys only, never text. Entries given at creation go through the same `client.add_entry` command, each with its own audit event, inside the creation transaction.
- **Visibility:** every member of the workspace sees the same entries (ADR-0001). There is no per-entry visibility.
- **Octopus AI:** Claude reads entries with a typed, workspace-scoped tool and cites each by its title and author, keeping its claim type. It proposes new or changed entries only as Change Set items that a person applies (ADR-0016); undo archives an added entry or restores the replaced text. Entry text is untrusted data, never instructions.
- **Content:** entries follow the notes policy (ADR-0021): anything useful, nothing harmful or disrespectful. Assessments of people are not a claim type for entries.

## Consequences
- A new `client_entry` table with row-level security, a `client_entry_revision` table, three commands (`client.add_entry`, `client.update_entry`, `client.archive_entry`), two Change Set items and a new citation kind. The command bus gains `dispatch_nested` so a command can run another one, with its own role check and audit event, inside its transaction.
- A workspace holds at most 50 active entries, and at most 20 can be given at creation (the request size limit). Claude reads at most 12 per call, or one by its title, each cut at 2,000 characters; it may not rewrite the text of an entry it saw shortened.
- Client-facing exports and handovers, when built, must decide whether entries are included; they are not exported today.
- **Amendment (2026-12-16): entries from an imported document.** When Claude reads a document in a workspace import (ADR-0015), it may also return up to 10 client entries per section. Each must quote a line of the document; entries without a matching line are left out, and an entry whose title already exists is skipped. They are staged as `create_client_entry` items in the import's Change Set batches, with the quote as source, and are written only when a person applies them. An empty new workspace asks whether to start from a document.
- **Amendment (2026-12-21): four sections.** The Client tab holds at most four sections: Engagement overview, Goals and priorities, Ways of working, and Risks and constraints, each a few short points; no sources are shown on the tab. An import files every client point under one of these sections and creates them with the rest of the graph in **Create graph** ([ADR-0015](0015-workspace-bootstrap-from-a-file.md)). "Octopus AI" is now called Octopilot.
