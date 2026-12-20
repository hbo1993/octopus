# ADR-0025: Deleting a whole workspace

- **Status:** Accepted by the product owner (2026-12-20)
- **Related:** ADR-0001 (workspace isolation), ADR-0006/ADR-0016 (AI execution rules)

## Context
The product owner asked for a way to delete a whole workspace, restricted to "the admin who
created it". Until now the app role held DELETE on `workspace` but no RLS policy allowed it.

## Decision
- **Who:** only a member whose role is `admin` **and** who is `workspace.created_by`. Other
  members get 403; non-members get 404 (foreign workspaces behave as non-existent). A creator who
  was demoted cannot delete until an administrator makes them admin again.
- **How:** `DELETE /api/v1/workspaces/{ws}` with CSRF, `If-Match` (workspace version) and
  `{"confirm_name": "<exact name>"}` (422 `name_mismatch` otherwise). It is the domain command
  `workspace.delete` (policy admin, `manual_only`, workspace row FOR UPDATE): never an AI tool and
  never part of a Change Set.
- **Enforced twice:** the handler checks the creator; the database enforces the same rule with the
  `ws_delete_app` RLS policy and the SECURITY DEFINER helper `octopus_can_delete_workspace`
  (migration 0045, pinned search_path, answers only for the session user and workspace).
  Because that rule reads `created_by` and `membership.role`, 0045 also makes
  `workspace.created_by` immutable (trigger) and requires an admin (`octopus_is_admin`) for any
  app-role INSERT/UPDATE/DELETE on `membership` (except the creator's own first admin row), so a
  member cannot rewrite either with raw SQL first. The handler also refuses non-manual origins.
- **Data:** one `DELETE FROM workspace` cascades to every tenant table (all reach `workspace`
  through ON DELETE CASCADE). The delete is permanent and immediate; there is no grace period.
- **Audit:** `audit_event` stays append-only. The delete writes its own event first (IDs only,
  never the name), and the workspace's audit partition and rows are retained after the delete.

## Consequences
- Retained audit partitions of deleted workspaces have no UI and no retention policy yet
  (backlog).
- No transfer of "creator"; no soft delete or restore; other members are not notified (their
  notifications are deleted with the workspace).
