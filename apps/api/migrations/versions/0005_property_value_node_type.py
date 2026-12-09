"""property_value.node_type_id: a value's definition must belong to its node's type.

``property_value`` gains ``node_type_id`` (backfilled from its node, then NOT NULL) and two
composite foreign keys that together pin both the node and the property definition to the same
node type::

    (workspace_id, node_id, node_type_id)         -> node(workspace_id, id, node_type_id)
    (workspace_id, property_def_id, node_type_id) -> property_def(workspace_id, id, node_type_id)

They need matching UNIQUE constraints on ``node`` and ``property_def``. The single-column-pair
FKs from 0003 are replaced (the node FK keeps ON DELETE CASCADE). If existing rows already pair
a definition with a node of another type, the upgrade fails on the new FK instead of hiding it.

The backfill runs as the table owner, which FORCE ROW LEVEL SECURITY would otherwise confine to
one workspace, so FORCE is switched off for the two tables inside this migration's transaction
and restored before it ends. No data is deleted; the downgrade drops the column and restores the
0003 constraints.

Revision ID: 0005_property_value_node_type
Revises: 0004_audit_field_keys
Create Date: 2026-12-09
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0005_property_value_node_type"
down_revision: str | None = "0004_audit_field_keys"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE node ADD CONSTRAINT node_workspace_id_id_node_type_id_key "
        "UNIQUE (workspace_id, id, node_type_id)"
    )
    op.execute(
        "ALTER TABLE property_def ADD CONSTRAINT property_def_workspace_id_id_node_type_id_key "
        "UNIQUE (workspace_id, id, node_type_id)"
    )
    op.execute("ALTER TABLE property_value ADD COLUMN node_type_id uuid")
    op.execute("ALTER TABLE node NO FORCE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE property_value NO FORCE ROW LEVEL SECURITY")
    op.execute(
        "UPDATE property_value pv SET node_type_id = n.node_type_id FROM node n "
        "WHERE n.workspace_id = pv.workspace_id AND n.id = pv.node_id"
    )
    op.execute("ALTER TABLE node FORCE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE property_value FORCE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE property_value ALTER COLUMN node_type_id SET NOT NULL")

    op.execute(
        "ALTER TABLE property_value DROP CONSTRAINT property_value_workspace_id_node_id_fkey"
    )
    op.execute(
        "ALTER TABLE property_value "
        "DROP CONSTRAINT property_value_workspace_id_property_def_id_fkey"
    )
    op.execute(
        "ALTER TABLE property_value ADD CONSTRAINT property_value_node_type_fk "
        "FOREIGN KEY (workspace_id, node_id, node_type_id) "
        "REFERENCES node (workspace_id, id, node_type_id) ON DELETE CASCADE"
    )
    op.execute(
        "ALTER TABLE property_value ADD CONSTRAINT property_value_def_type_fk "
        "FOREIGN KEY (workspace_id, property_def_id, node_type_id) "
        "REFERENCES property_def (workspace_id, id, node_type_id)"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE property_value DROP CONSTRAINT property_value_def_type_fk")
    op.execute("ALTER TABLE property_value DROP CONSTRAINT property_value_node_type_fk")
    op.execute(
        "ALTER TABLE property_value ADD CONSTRAINT property_value_workspace_id_node_id_fkey "
        "FOREIGN KEY (workspace_id, node_id) REFERENCES node (workspace_id, id) "
        "ON DELETE CASCADE"
    )
    op.execute(
        "ALTER TABLE property_value "
        "ADD CONSTRAINT property_value_workspace_id_property_def_id_fkey "
        "FOREIGN KEY (workspace_id, property_def_id) REFERENCES property_def (workspace_id, id)"
    )
    op.execute("ALTER TABLE property_value DROP COLUMN node_type_id")
    op.execute(
        "ALTER TABLE property_def DROP CONSTRAINT property_def_workspace_id_id_node_type_id_key"
    )
    op.execute("ALTER TABLE node DROP CONSTRAINT node_workspace_id_id_node_type_id_key")
