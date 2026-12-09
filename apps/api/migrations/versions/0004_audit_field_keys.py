"""Widen audit_event.field_keys to the property key grammar ``[a-z][a-z0-9_]{0,62}``.

Property keys may contain digits (``phase2_owner``); the 0001 CHECK allowed ``[a-z_]+`` only.
The CHECK is altered on the partitioned parent, which recurses to every existing partition (new
partitions copy the parent's constraints at creation). audit_event stays append-only: the
constraint is replaced, rows are never touched.

Downgrade restores the narrow grammar as NOT VALID: it is enforced for new rows but does not
re-check (or fail on) events already written with digit keys.

Revision ID: 0004_audit_field_keys
Revises: 0003_cp2_ontology_nodes
Create Date: 2026-12-09
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0004_audit_field_keys"
down_revision: str | None = "0003_cp2_ontology_nodes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

NAME = "audit_event_field_keys_check"
KEY = "[a-z][a-z0-9_]{0,62}"
WIDE = f"array_to_string(field_keys, ',') ~ '^(({KEY})(,{KEY})*)?$'"
NARROW = "array_to_string(field_keys, ',') ~ '^([a-z_]+(,[a-z_]+)*)?$'"


def upgrade() -> None:
    op.execute(f"ALTER TABLE audit_event DROP CONSTRAINT {NAME}")
    op.execute(f"ALTER TABLE audit_event ADD CONSTRAINT {NAME} CHECK ({WIDE})")


def downgrade() -> None:
    op.execute(f"ALTER TABLE audit_event DROP CONSTRAINT {NAME}")
    op.execute(f"ALTER TABLE audit_event ADD CONSTRAINT {NAME} CHECK ({NARROW}) NOT VALID")
