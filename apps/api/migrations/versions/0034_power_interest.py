"""Optional power / interest value on nodes of node types that enable it.

Adds ``node_type.has_power_interest`` (boolean NOT NULL, default false) and ``node.power_interest``
(nullable text, one of four stable keys). Empty means not set. Turning the flag off on a node type
keeps stored values; reads hide them until it is turned on again.

Revision ID: 0034_power_interest
Revises: 0033_remove_distribution
"""

from alembic import op

revision = "0034_power_interest"
down_revision = "0033_remove_distribution"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE node_type ADD COLUMN has_power_interest boolean NOT NULL DEFAULT false")
    op.execute("""
        ALTER TABLE node ADD COLUMN power_interest text
            CONSTRAINT node_power_interest_check CHECK (power_interest IN (
                'manage_closely', 'keep_satisfied', 'keep_informed', 'monitor'
            ))
    """)


def downgrade() -> None:
    op.execute("ALTER TABLE node DROP COLUMN power_interest")
    op.execute("ALTER TABLE node_type DROP COLUMN has_power_interest")
