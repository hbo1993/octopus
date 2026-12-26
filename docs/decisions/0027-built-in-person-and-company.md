# ADR-0027: Built-in Person type and Company group

- **Status:** Accepted by the product owner (2026-12-25)
- **Related:** ADR-0015 (import), ADR-0019 (events), ADR-0021 (notes), ADR-0026 (event channels)

## Context
Every engagement models people the same way, but each workspace (and each import) invented its
own people type, with its own job-title field and sometimes duplicates ("Person", "Contact").
Power & interest and Company were configured by hand per type. The product owner asked for a
built-in Person with a fixed core, Company as a built-in group, a distinct look for our own team,
and a task (not a popup) to pick one's own record.

## Decision
- **Person is a built-in kind** (`node_type.is_person`, one per workspace, like `is_event` and
  `is_milestone`). New workspaces get it. Its core fields: Title (short text, shown under the
  name), Responsibilities (new `text_list` datatype: at most 50 items of at most 500 characters),
  Start date and Profile (long text). Power & interest and notes are always on
  (`person_flag_locked`). Administrators can add fields; the type stays configurable otherwise.
- **Migration 0052 converts** each workspace's existing person type (key or label "person", else
  the oldest type with power & interest; else creates one), keeps every record and value, reuses a
  short-text job title or role field as Title, and adds missing core fields. Downgrade turns text
  lists into newline-joined long text.
- **Company is a built-in group category** (`group_category.built_in = 'company'`): it can't be
  renamed and always applies to the Person type; other types may be added. A record still has at
  most one value per category.
- **Team look:** records in the workspace's team group, or linked as a member's own record, are
  drawn as the Unit8 mark itself: a black disc with a white rim and two white dots as its icon, no badge (legend entry). Presentation
  only; nothing is stored.
- **Pick your record:** while a member has no own record, `GET /tasks` lists a computed
  `pick_self_node` task for that member only. It is never stored, so any role can complete it with
  `PUT /me/node`, and nobody else sees it. It replaces the popup.
- **Import and Octopilot** map people onto Person (a proposed job title or role onto Title) and
  never propose another people type.

## Consequences
- An import's people type under another label (Contact, Stakeholder) is still created separately.
- The pick task can't be reassigned, dated or archived.
