"""M1.4 business validity on relationships and property values (DATA_MODEL section 6.1).

Adds to ``relationship`` and ``property_value``:

* ``valid_from date``, ``valid_from_precision text``, ``valid_from_status text NOT NULL DEFAULT
  'unknown'`` (``known`` | ``unknown``);
* ``valid_to date``, ``valid_to_precision text``, ``valid_to_status text NOT NULL DEFAULT 'open'``
  (``known`` | ``open`` | ``unknown``);
* CHECKs: a status is ``known`` exactly when its date and precision are set; precision is one of
  ``day``, ``month``, ``quarter``, ``year``; a known start is not after a known end. ``valid_to``
  is stored as the last day of its period (normalised by the application).

``relationship`` also gets the generated ``validity daterange`` (unknown and open bounds are both
infinite; the status columns keep them apart). It is ``NULL`` only for a row the order CHECK
rejects, so the CHECK, not a range error, reports it. ``property_value`` gets no range (as-of on
properties is deferred to M1.10). No GiST index (plan decision 4).

**Backfill:** the defaults fill every existing row as unknown -> open, which is exactly what the
rows asserted (no dates were ever recorded). No UPDATE runs, so FORCE RLS needs no lifting and
versions are not bumped. The existing RLS policies on both tables cover the new columns.

The downgrade drops the CHECKs and the columns (validity dates are lost; rows are kept).

Revision ID: 0015_m1_4_validity
Revises: 0014_m1_4_ontology_rules
Create Date: 2026-12-10
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0015_m1_4_validity"
down_revision: str | None = "0014_m1_4_ontology_rules"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLES = ("relationship", "property_value")
PRECISIONS = "('day', 'month', 'quarter', 'year')"
CHECKS = {
    "from_status_valid": "valid_from_status IN ('known', 'unknown')",
    "to_status_valid": "valid_to_status IN ('known', 'open', 'unknown')",
    "from_known": (
        "(valid_from_status = 'known') = (valid_from IS NOT NULL) "
        "AND (valid_from_status = 'known') = (valid_from_precision IS NOT NULL)"
    ),
    "to_known": (
        "(valid_to_status = 'known') = (valid_to IS NOT NULL) "
        "AND (valid_to_status = 'known') = (valid_to_precision IS NOT NULL)"
    ),
    "from_precision_valid": f"valid_from_precision IS NULL OR valid_from_precision IN {PRECISIONS}",
    "to_precision_valid": f"valid_to_precision IS NULL OR valid_to_precision IN {PRECISIONS}",
    "validity_order": (
        "valid_from_status <> 'known' OR valid_to_status <> 'known' OR valid_from <= valid_to"
    ),
}
VALIDITY = (
    "CASE WHEN valid_from_status = 'known' AND valid_to_status = 'known' "
    "AND valid_from > valid_to THEN NULL ELSE daterange("
    "CASE WHEN valid_from_status = 'known' THEN valid_from END, "
    "CASE WHEN valid_to_status = 'known' THEN valid_to + 1 END, '[)') END"
)


def upgrade() -> None:
    for table in TABLES:
        op.execute(
            f"ALTER TABLE {table} "
            "ADD COLUMN valid_from date, "
            "ADD COLUMN valid_from_precision text, "
            "ADD COLUMN valid_from_status text NOT NULL DEFAULT 'unknown', "
            "ADD COLUMN valid_to date, "
            "ADD COLUMN valid_to_precision text, "
            "ADD COLUMN valid_to_status text NOT NULL DEFAULT 'open'"
        )
        for name, check in CHECKS.items():
            op.execute(f"ALTER TABLE {table} ADD CONSTRAINT {table}_{name} CHECK ({check})")
    op.execute(
        f"ALTER TABLE relationship ADD COLUMN validity daterange GENERATED ALWAYS AS ({VALIDITY}) "
        "STORED"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE relationship DROP COLUMN validity")
    for table in reversed(TABLES):
        for name in reversed(list(CHECKS)):
            op.execute(f"ALTER TABLE {table} DROP CONSTRAINT {table}_{name}")
        op.execute(
            f"ALTER TABLE {table} "
            "DROP COLUMN valid_to_status, DROP COLUMN valid_to_precision, DROP COLUMN valid_to, "
            "DROP COLUMN valid_from_status, DROP COLUMN valid_from_precision, "
            "DROP COLUMN valid_from"
        )
