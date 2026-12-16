# ADR-0023: One data mode: every workspace is treated the same way

- **Status:** Accepted by the product owner (2026-12-16)
- **Supersedes:** the synthetic/real data flag (PRODUCT_SPEC §3 workspace, W01), the synthetic-data-only guard in ADR-0016, and the `CLAUDE.md` rule "Use synthetic fixtures only unless the client and Unit8 explicitly approve real data, deployment and model/provider processing arrangements"
- **Related:** ADR-0001, ADR-0016, ADR-0021

## Context
Each workspace carried a data flag, `synthetic` or `real`, set at creation. Only synthetic workspaces could be created, and Octopus AI chat, chat history, AI Change Sets, workspace import and the DGE demo loader refused real-data workspaces. The header showed a SYNTHETIC or REAL DATA chip. The product owner decided that Octopus should treat all data the same way.

## Decision
- Workspaces have no data flag. The `workspace.data_flag` column and its guard trigger are dropped (migration 0039).
- Octopus AI chat and history, AI-proposed Change Sets, workspace import (including Claude reading a file) and the DGE demo loader work in every workspace, under the usual role checks.
- The SYNTHETIC/REAL DATA chip and the "synthetic data only" notices are removed.
- `CLAUDE.md` no longer requires synthetic data until approvals. The other security rules are unchanged: workspace isolation, roles, audit with IDs and field keys only, Change Sets for every AI write, and no unapproved external services.

## Consequences
- Every workspace's content can be sent to Anthropic when Octopus AI or Claude-based import is used. Nothing in the product prevents real client data from being entered or sent; that is now a matter for the people using it.
- Compliance work that was labelled "before real data" (DPIA, legal basis, retention, provider agreement) is relabelled "before production use" in the backlog.
- The DGE demo, test fixtures and `synthetic.test` sign-in addresses stay: they are sample data, not the distinction.
- Undoing migration 0039 restores the column with every workspace marked synthetic.
