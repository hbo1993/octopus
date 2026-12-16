"""Milestones: goals with a target date, a status set by people, and acyclic dependencies.

- ``node_type.is_milestone`` (default false): records of the type are milestones with a target
  date (``node.starts_on``) and ``node.milestone_status``. Turning the flag off hides the status
  without deleting it.
- ``node.milestone_status`` is ``not_started``, ``in_progress``, ``at_risk`` or ``achieved``;
  ``milestone_status_changed_at`` and ``milestone_status_changed_by`` record the last change.
  Linked events never change it.
- ``relationship_type.is_acyclic`` (default false): links of the type may not form a cycle,
  checked when a link is created or moved ("depends on").
- ``relationship_type.is_ownership`` (default false): a link of the type names its source's
  owner ("has owner"); the Milestones tab reads the owner from it.

Revision ID: 0036_milestones
Revises: 0035_events_and_member_nodes
"""

from alembic import op

revision = "0036_milestones"
down_revision = "0035_events_and_member_nodes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE node_type ADD COLUMN is_milestone boolean NOT NULL DEFAULT false")
    op.execute("ALTER TABLE relationship_type ADD COLUMN is_acyclic boolean NOT NULL DEFAULT false")
    op.execute(
        "ALTER TABLE relationship_type ADD COLUMN is_ownership boolean NOT NULL DEFAULT false"
    )
    op.execute("""
        ALTER TABLE node
            ADD COLUMN milestone_status text CONSTRAINT node_milestone_status_check
                CHECK (milestone_status IN ('not_started', 'in_progress', 'at_risk', 'achieved')),
            ADD COLUMN milestone_status_changed_at timestamptz,
            ADD COLUMN milestone_status_changed_by uuid REFERENCES user_account(id)
    """)


def downgrade() -> None:
    op.execute("""
        ALTER TABLE node
            DROP COLUMN milestone_status_changed_by,
            DROP COLUMN milestone_status_changed_at,
            DROP COLUMN milestone_status
    """)
    op.execute("ALTER TABLE relationship_type DROP COLUMN is_ownership")
    op.execute("ALTER TABLE relationship_type DROP COLUMN is_acyclic")
    op.execute("ALTER TABLE node_type DROP COLUMN is_milestone")
