"""M1.2 save mode: store the author's draft intent on nodes.

* ``node.saved_as_draft`` (boolean, NOT NULL, default ``false``): true when the last create or
  update was saved with ``mode = "draft"``. ``is_draft`` is derived as
  ``saved_as_draft OR NOT complete``, both on writes and when an ontology change recomputes
  completeness, so making a property optional again cannot publish a record its author saved as
  a draft, and a record that was a draft only because it was incomplete returns to active.
* Backfill: ``saved_as_draft = is_draft``. Before this column the reason for a draft was not
  recorded, so today's drafts keep their status; their next save sets the intent explicitly.

Additive with a safe default; the RLS policies on ``node`` already cover the column. The
downgrade drops it (``is_draft`` is kept, so no record changes status).

Revision ID: 0009_node_saved_as_draft
Revises: 0008_m1_2_ontology_core
Create Date: 2026-12-09
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0009_node_saved_as_draft"
down_revision: str | None = "0008_m1_2_ontology_core"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("ALTER TABLE node ADD COLUMN saved_as_draft boolean NOT NULL DEFAULT false")
    # The owner is subject to FORCE ROW LEVEL SECURITY: without lifting it (inside this
    # migration's transaction, as 0005 does) the backfill would silently update no rows.
    op.execute("ALTER TABLE node NO FORCE ROW LEVEL SECURITY")
    op.execute("UPDATE node SET saved_as_draft = is_draft WHERE is_draft")
    op.execute("ALTER TABLE node FORCE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.execute("ALTER TABLE node DROP COLUMN saved_as_draft")
