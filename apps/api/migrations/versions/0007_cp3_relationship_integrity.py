"""CP3 hardening: relationship integrity constraints (defence in depth).

* Partial unique index: at most one *active* relationship per (type, source, target). The
  command layer still takes a per-pair advisory lock and returns ``duplicate_relationship`` with
  ``conflicting_ids``; this index protects future write paths (imports, Change Sets, migrations)
  that might bypass that check. Symmetric relationships are stored once in canonical order
  (source_id < target_id), so the index covers both directions for them.
* ``superseded_by_id`` can never point at the row itself.
* ``relationship_type.key`` and ``relationship_type.is_symmetric`` are immutable (BEFORE UPDATE
  trigger): existing relationships were validated and stored (canonical order) under them.

Revision ID: 0007_cp3_relationship_integrity
Revises: 0006_cp3_relationships
Create Date: 2026-12-09
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0007_cp3_relationship_integrity"
down_revision: str | None = "0006_cp3_relationships"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

FN = "octopus_relationship_type_immutable"


def upgrade() -> None:
    op.execute(
        "CREATE UNIQUE INDEX relationship_active_unique_idx ON relationship "
        "(workspace_id, relationship_type_id, source_id, target_id) WHERE lifecycle = 'active'"
    )
    op.execute(
        "ALTER TABLE relationship ADD CONSTRAINT relationship_not_self_superseded "
        "CHECK (superseded_by_id IS DISTINCT FROM id)"
    )
    op.execute(
        f"""
        CREATE FUNCTION {FN}() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
        BEGIN
          IF NEW.key IS DISTINCT FROM OLD.key
             OR NEW.is_symmetric IS DISTINCT FROM OLD.is_symmetric THEN
            RAISE EXCEPTION 'relationship type key and symmetry are immutable'
              USING ERRCODE = 'integrity_constraint_violation';
          END IF;
          RETURN NEW;
        END
        $$
        """
    )
    op.execute(f"ALTER FUNCTION {FN}() OWNER TO octopus_owner")
    op.execute(f"REVOKE ALL ON FUNCTION {FN}() FROM PUBLIC")
    op.execute(f"GRANT EXECUTE ON FUNCTION {FN}() TO octopus_app")
    op.execute(
        "CREATE TRIGGER relationship_type_immutable BEFORE UPDATE ON relationship_type "
        f"FOR EACH ROW EXECUTE FUNCTION {FN}()"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER relationship_type_immutable ON relationship_type")
    op.execute(f"DROP FUNCTION {FN}()")
    op.execute("ALTER TABLE relationship DROP CONSTRAINT relationship_not_self_superseded")
    op.execute("DROP INDEX relationship_active_unique_idx")
