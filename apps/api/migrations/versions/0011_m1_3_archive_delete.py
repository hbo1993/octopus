"""M1.3 G01: archive batches and the narrow node hard-delete function.

* ``node.archive_batch_id`` and ``relationship.archive_batch_id`` (uuid, nullable). Archiving a
  node gives it a fresh batch ID and archives every *active* incident relationship into that
  batch. Restoring the node brings back the relationships of its batch whose other endpoint is
  active; a relationship whose other endpoint is still archived moves to that node's batch, so it
  returns exactly when both ends are active. A relationship archived on its own has no batch and
  stays archived. A CHECK keeps a batch only on archived rows.
* Backfill (CP3 legacy): every archived node gets a batch ID. An active relationship with an
  archived endpoint is archived into that endpoint's batch (the most recently archived endpoint
  when both are), with ``archived_at`` copied from it and ``version`` bumped. FORCE RLS is lifted
  for the backfill only, inside this migration's transaction (as 0005 and 0009 do).
* ``octopus_delete_node(p_node uuid) RETURNS uuid[]``: ``SECURITY DEFINER``, owned by
  ``octopus_owner``, pinned ``search_path``. It raises unless the session user is a member of the
  active workspace context, deletes the node's incident relationships and then the node
  (``property_value`` cascades) within that workspace only, and returns the deleted relationship
  IDs. A foreign or missing node deletes nothing and returns ``{}``. ``octopus_app`` gets EXECUTE
  only; it still has no DELETE grant on any claim table. Role, version and preview checks live in
  the ``graph.delete_node`` command, the only caller.

The downgrade drops the function, the index, the CHECKs and the columns. Relationships archived by
the cascade (or the backfill) stay archived: their batch link is lost, so restoring the node after
a downgrade/upgrade round trip does not bring them back; restore them individually.

Revision ID: 0011_m1_3_archive_delete
Revises: 0010_distribution_downgrade
Create Date: 2026-12-09
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0011_m1_3_archive_delete"
down_revision: str | None = "0010_distribution_downgrade"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
FUNCTION = "octopus_delete_node(uuid)"


def upgrade() -> None:
    for table in ("node", "relationship"):
        op.execute(f"ALTER TABLE {table} ADD COLUMN archive_batch_id uuid")

    # The owner is subject to FORCE ROW LEVEL SECURITY: lift it for the backfill only.
    op.execute("ALTER TABLE node NO FORCE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE relationship NO FORCE ROW LEVEL SECURITY")
    op.execute("UPDATE node SET archive_batch_id = gen_random_uuid() WHERE lifecycle = 'archived'")
    op.execute(
        """
        UPDATE relationship r
           SET lifecycle = 'archived', archived_at = e.archived_at,
               archive_batch_id = e.archive_batch_id, version = r.version + 1,
               updated_at = now()
          FROM (
            SELECT DISTINCT ON (r2.workspace_id, r2.id)
                   r2.workspace_id, r2.id, n.archived_at, n.archive_batch_id
              FROM relationship r2
              JOIN node n ON n.workspace_id = r2.workspace_id
                         AND n.id IN (r2.source_id, r2.target_id)
             WHERE r2.lifecycle = 'active' AND n.lifecycle = 'archived'
             ORDER BY r2.workspace_id, r2.id, n.archived_at DESC, n.id
          ) e
         WHERE r.workspace_id = e.workspace_id AND r.id = e.id
        """
    )
    op.execute("ALTER TABLE relationship FORCE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE node FORCE ROW LEVEL SECURITY")

    for table in ("node", "relationship"):
        op.execute(
            f"ALTER TABLE {table} ADD CONSTRAINT {table}_archive_batch_archived "
            "CHECK (archive_batch_id IS NULL OR lifecycle = 'archived')"
        )
    op.execute(
        "CREATE INDEX relationship_archive_batch_idx ON relationship "
        "(workspace_id, archive_batch_id) WHERE archive_batch_id IS NOT NULL"
    )

    op.execute(
        f"""
        CREATE FUNCTION octopus_delete_node(p_node uuid) RETURNS uuid[]
        LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
        DECLARE
          ws uuid := {WS};
          uid uuid := {UID};
          deleted uuid[];
        BEGIN
          IF NOT public.octopus_is_member(ws, uid) THEN
            RAISE EXCEPTION 'not a member of the active workspace'
              USING ERRCODE = 'insufficient_privilege';
          END IF;
          WITH d AS (
            DELETE FROM public.relationship r
             WHERE r.workspace_id = ws AND (r.source_id = p_node OR r.target_id = p_node)
            RETURNING r.id
          )
          SELECT coalesce(array_agg(d.id ORDER BY d.id), '{{}}') INTO deleted FROM d;
          DELETE FROM public.node n WHERE n.workspace_id = ws AND n.id = p_node;
          RETURN deleted;
        END
        $$
        """
    )
    op.execute(f"ALTER FUNCTION {FUNCTION} OWNER TO octopus_owner")
    op.execute(f"REVOKE ALL ON FUNCTION {FUNCTION} FROM PUBLIC")
    op.execute(f"GRANT EXECUTE ON FUNCTION {FUNCTION} TO octopus_app")


def downgrade() -> None:
    op.execute(f"DROP FUNCTION {FUNCTION}")
    op.execute("DROP INDEX relationship_archive_batch_idx")
    for table in ("node", "relationship"):
        op.execute(f"ALTER TABLE {table} DROP CONSTRAINT {table}_archive_batch_archived")
        op.execute(f"ALTER TABLE {table} DROP COLUMN archive_batch_id")
