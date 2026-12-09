"""M1.2 ontology core: property definition distribution default and default value.

* ``property_def.distribution_default`` (the ``distribution`` enum, NOT NULL, default
  ``'standard'``): new property values are stamped with the most restrictive of this and their
  node type's default. Existing rows get ``'standard'``, which is what they were written under.
* ``property_def.default_value`` (jsonb, nullable): a property input that only prefills create
  forms. The server never applies it, so existing rows stay ``NULL`` (no default).

Both columns are additive with safe defaults; RLS policies on ``property_def`` already cover
them. The downgrade drops the two columns (their contents are lost; all other rows are kept).

Revision ID: 0008_m1_2_ontology_core
Revises: 0007_cp3_relationship_integrity
Create Date: 2026-12-09
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0008_m1_2_ontology_core"
down_revision: str | None = "0007_cp3_relationship_integrity"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE property_def "
        "ADD COLUMN distribution_default distribution NOT NULL DEFAULT 'standard'"
    )
    op.execute("ALTER TABLE property_def ADD COLUMN default_value jsonb")


def downgrade() -> None:
    op.execute("ALTER TABLE property_def DROP COLUMN default_value")
    op.execute("ALTER TABLE property_def DROP COLUMN distribution_default")
