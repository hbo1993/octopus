"""Permanently delete a property from a node type, with all its values (product owner, 2026-12-21).

``octopus_app`` holds no DELETE grant on ``property_def`` or ``property_value`` and this migration
adds none. The only delete path is ``octopus_delete_property_def(node_type, property)``:

* ``SECURITY DEFINER``, owned by ``octopus_owner``, pinned ``search_path``; ``EXECUTE`` for
  ``octopus_app`` only (revoked from ``PUBLIC``).
* The caller must be an ``admin`` member of the transaction's workspace (``app.workspace_id``,
  ``octopus_is_admin``): an editor or viewer calling it with raw app-role SQL is refused with
  ``insufficient_privilege``. Schema changes are admin only; the ``ontology.delete_property_def``
  command checks the same rule first through ``dispatch()``.
* Every statement is filtered by the active workspace (and the owner's RLS policies restrict to
  it too), so a foreign property behaves as non-existent: the function returns ``-1``.

It collects the evidence linked to the property's value rows, deletes every value row of the
property (all lifecycles: history included; ``claim_history`` and ``evidence_link`` rows cascade),
deletes the evidence items left without any link (spec 5.9, as ``octopus_delete_node`` does), then
the ``property_def`` row (``node_type.secondary_display_property_id`` is ``ON DELETE SET NULL``;
the command clears it explicitly first). Returns the number of value rows deleted.

Purely additive. Downgrade drops the function.

Revision ID: 0046_property_def_delete
Revises: 0045_workspace_delete
"""

from alembic import op

revision = "0046_property_def_delete"
down_revision = "0045_workspace_delete"
branch_labels = None
depends_on = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
FN = "octopus_delete_property_def(uuid, uuid)"


def upgrade() -> None:
    op.execute(
        f"""
        CREATE FUNCTION octopus_delete_property_def(p_type uuid, p_prop uuid) RETURNS integer
        LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
        DECLARE
          ws uuid := {WS};
          uid uuid := {UID};
          ev uuid[];
          n integer;
        BEGIN
          IF ws IS NULL OR uid IS NULL OR NOT public.octopus_is_admin(ws, uid) THEN
            RAISE EXCEPTION 'administrator role required'
              USING ERRCODE = 'insufficient_privilege';
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM public.property_def d
             WHERE d.workspace_id = ws AND d.node_type_id = p_type AND d.id = p_prop
          ) THEN
            RETURN -1;
          END IF;
          SELECT coalesce(array_agg(DISTINCT l.evidence_id), '{{}}') INTO ev
            FROM public.evidence_link l
           WHERE l.workspace_id = ws AND l.property_value_id IN (
                 SELECT pv.id FROM public.property_value pv
                  WHERE pv.workspace_id = ws AND pv.property_def_id = p_prop);
          DELETE FROM public.property_value pv
           WHERE pv.workspace_id = ws AND pv.property_def_id = p_prop;
          GET DIAGNOSTICS n = ROW_COUNT;
          DELETE FROM public.evidence e
           WHERE e.workspace_id = ws AND e.id = ANY(ev)
             AND NOT EXISTS (
               SELECT 1 FROM public.evidence_link l
                WHERE l.workspace_id = ws AND l.evidence_id = e.id
             );
          DELETE FROM public.property_def d
           WHERE d.workspace_id = ws AND d.node_type_id = p_type AND d.id = p_prop;
          RETURN n;
        END
        $$
        """
    )
    op.execute(f"ALTER FUNCTION {FN} OWNER TO octopus_owner")
    op.execute(f"REVOKE ALL ON FUNCTION {FN} FROM PUBLIC")
    op.execute(f"GRANT EXECUTE ON FUNCTION {FN} TO octopus_app")


def downgrade() -> None:
    op.execute(f"DROP FUNCTION {FN}")
