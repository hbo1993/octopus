# ADR-0005: Project semantics and ontology construct rules

- **Status:** Accepted (product owner, 2026-12-08)
- **Related:** PRODUCT_SPEC v0.2 §5.5, §5.7, ADR-0001

## Context
v0.1 used "project" as an entity (W02), a filter (G05) and a potential access boundary (§10). It also allowed roles to be modelled as badges or classifications, and offered badges, enums and groups with overlapping purposes, which would make the DGE template a poor default pattern.

## Decision
- **Project** is a configurable node type that can be marked "context-capable": relationships may reference it as context (e.g. REPORTS_TO within a project). It is never an access boundary (ADR-0001).
- Construct rules:
  - Node type — things to connect and discuss.
  - Relationship — semantic connections, including context-dependent roles.
  - **Association node type** — n-ary facts or facts with their own lifecycle (Assignment, Contract, Grant), displayable as a collapsed edge.
  - Enum property — attribute of one type.
  - Badge — cross-type, non-contextual flag.
  - Group — curated collection; never a substitute for relationships.
  - Role — property of a relationship or association, never a badge on a person.
- No node-reference properties: links between nodes are relationships.
- Relationship types have forward and inverse labels, an optional symmetric flag, and a per-type strength scale (`none` / `ordinal` / `numeric`).
- Templates are copied with source and version; upgrades offered as diffs.

## Consequences
- **+** Industry-agnostic patterns validated against DGE and M&A walkthroughs (spec Appendices A–B).
- **+** Traversal sees every link; AI can reason over roles in context.
- **−** Association nodes add visual clutter; mitigated by collapsed display.
