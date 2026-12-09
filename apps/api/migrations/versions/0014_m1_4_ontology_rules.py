"""M1.4 ontology rules: node type flags, relationship type rules and the property temporal flag.

* ``node_type.is_context_capable`` and ``node_type.is_association`` (boolean NOT NULL, default
  false). A context-capable type can be named as the context of a relationship; an association
  type gets participant roles (M1.4 Task 4).
* ``property_def.is_temporal`` (boolean NOT NULL, default false): values carry validity dates.
  Set on create only; changing it later is an M1.9 migration.
* ``relationship_type``:
  - ``context_types uuid[]`` (``NULL`` = context not allowed; otherwise 1..100 node type IDs);
  - ``max_per_source`` / ``max_per_target`` int, 1..1000, ``NULL`` = unbounded;
  - ``cardinality_scope`` text, ``global`` | ``per_active_period`` | ``per_context_node``,
    default ``global``; ``per_context_node`` needs ``context_types``;
  - ``duplicate_policy`` text, ``allow`` | ``flag_overlapping`` | ``reject_overlapping``,
    default ``flag_overlapping`` (the spec's documented default);
  - a symmetric type carries no max (cardinality on symmetric types is deferred).
* **Backfill:** existing relationship types get ``duplicate_policy = 'reject_overlapping'``, the
  CP3 behaviour (one active relationship per type and pair). The column is added with that value
  as its default, which fills every existing row without an UPDATE (so FORCE RLS needs no
  lifting and versions are not bumped), and the default is then switched to
  ``flag_overlapping`` for new rows. Nothing changes silently for existing data.

All columns are additive with safe defaults; the existing RLS policies on the three tables cover
them. The downgrade drops the CHECKs and the columns (rule settings are lost; rows are kept).

Revision ID: 0014_m1_4_ontology_rules
Revises: 0013_m1_3_delete_role_check
Create Date: 2026-12-10
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0014_m1_4_ontology_rules"
down_revision: str | None = "0013_m1_3_delete_role_check"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CHECKS = {
    "relationship_type_context_types_size": (
        "context_types IS NULL OR cardinality(context_types) BETWEEN 1 AND 100"
    ),
    "relationship_type_max_per_source_range": (
        "max_per_source IS NULL OR max_per_source BETWEEN 1 AND 1000"
    ),
    "relationship_type_max_per_target_range": (
        "max_per_target IS NULL OR max_per_target BETWEEN 1 AND 1000"
    ),
    "relationship_type_cardinality_scope_valid": (
        "cardinality_scope IN ('global', 'per_active_period', 'per_context_node')"
    ),
    "relationship_type_duplicate_policy_valid": (
        "duplicate_policy IN ('allow', 'flag_overlapping', 'reject_overlapping')"
    ),
    "relationship_type_scope_requires_context": (
        "cardinality_scope <> 'per_context_node' OR context_types IS NOT NULL"
    ),
    "relationship_type_symmetric_no_max": (
        "NOT is_symmetric OR (max_per_source IS NULL AND max_per_target IS NULL)"
    ),
}


def upgrade() -> None:
    op.execute("ALTER TABLE node_type ADD COLUMN is_context_capable boolean NOT NULL DEFAULT false")
    op.execute("ALTER TABLE node_type ADD COLUMN is_association boolean NOT NULL DEFAULT false")
    op.execute("ALTER TABLE property_def ADD COLUMN is_temporal boolean NOT NULL DEFAULT false")

    op.execute("ALTER TABLE relationship_type ADD COLUMN context_types uuid[]")
    op.execute("ALTER TABLE relationship_type ADD COLUMN max_per_source integer")
    op.execute("ALTER TABLE relationship_type ADD COLUMN max_per_target integer")
    op.execute(
        "ALTER TABLE relationship_type ADD COLUMN cardinality_scope text NOT NULL DEFAULT 'global'"
    )
    # Backfill: existing rows take 'reject_overlapping' (CP3 behaviour); new rows the default.
    op.execute(
        "ALTER TABLE relationship_type "
        "ADD COLUMN duplicate_policy text NOT NULL DEFAULT 'reject_overlapping'"
    )
    op.execute(
        "ALTER TABLE relationship_type ALTER COLUMN duplicate_policy SET DEFAULT 'flag_overlapping'"
    )
    for name, check in CHECKS.items():
        op.execute(f"ALTER TABLE relationship_type ADD CONSTRAINT {name} CHECK ({check})")


def downgrade() -> None:
    for name in reversed(list(CHECKS)):
        op.execute(f"ALTER TABLE relationship_type DROP CONSTRAINT {name}")
    for column in (
        "duplicate_policy",
        "cardinality_scope",
        "max_per_target",
        "max_per_source",
        "context_types",
    ):
        op.execute(f"ALTER TABLE relationship_type DROP COLUMN {column}")
    op.execute("ALTER TABLE property_def DROP COLUMN is_temporal")
    op.execute("ALTER TABLE node_type DROP COLUMN is_association")
    op.execute("ALTER TABLE node_type DROP COLUMN is_context_capable")
