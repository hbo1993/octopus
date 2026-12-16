# ADR-0016: Octopus AI is one Claude agent

- **Status:** Accepted (product owner, 2026-12-15)
- **Supersedes in part:** ADR-0006 (execution categories for AI), ADR-0011 (provider contract and opt-ins)
- **Related:** ADR-0004
- **Amended by:** ADR-0023 (no synthetic-data-only guard: Claude chat works in every workspace)

## Context
The pilot AI routed each message through regular expressions and fixed read plans, a separate note-capture pipeline, project kickoff, timeline and follow-up shortcuts, opt-in toggles. Pilot feedback: it does not understand natural language, answers with canned text, fails on ordinary questions, and is too complicated to extend.

## Decision
- Octopus AI is **one agent**. Claude receives the user's message and recent chat, decides which tools to call, and answers in its own words. There is no message router, no deterministic fake question answering, and no per-feature opt-in.
- **Reads** run immediately through typed, workspace-scoped tools (search, inspect, connection, count, tasks, opportunities). Claude cites sources inline as links on the supporting words (`[text](cite:N)`); the server keeps only links that point at real findings, renumbers them, and returns the cited findings, and the panel renders each as a link to the graph. Unlinked answers fall back to a Sources list.
- **Changes** the user could make in the graph are prepared with one `propose_changes` tool. Every change is staged as a Change Set (ADR-0004) and applied only when the user selects **Apply**. The agent never executes a graph write directly. This replaces the direct-execution categories in ADR-0006 for the pilot: one uniform rule is simpler and keeps the user in control. Pasted notes need no separate pipeline; Claude reads them and proposes changes the same way.
- Membership, roles, governance, workspace settings, schema changes and exports remain **manual only**. There is no agent tool for them.
- The agent acts as the requesting user with that user's role, in the active workspace only. Viewers can ask questions; staging requires an editor. Authorization, validation, audit (`ai_for_user`) and workspace isolation stay server-side and unchanged.
- Claude may see and cite any record in a synthetic workspace. The synthetic-data-only guard stays: Claude chat is unavailable in a workspace flagged real.
- Without a configured Claude provider the AI panel says so. Tests use scripted providers.

## Consequences
+ A small surface (one loop, a few tools) that handles varied language and combines reads. Features become tools instead of routes.
+ Less code to maintain: kickoff, capture, follow-up and timeline routing are deleted.
− Claude's prose is not mechanically verified. Citations are validated, but the wording is the model's. The system prompt requires grounding in tool results and forbids inferred assessments, motives and scores.
− All workspace content may reach Claude. This is acceptable for synthetic data only. Real data needs a new decision and a provider and deployment agreement before use.
