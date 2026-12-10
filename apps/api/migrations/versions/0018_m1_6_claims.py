"""M1.6 claims: reconfirmation time and the append-only claim history (G09, G12).

* ``last_confirmed_at timestamptz`` (nullable, no default) on ``node``, ``relationship`` and
  ``property_value``: when a member last asserted that the claim still holds
  (``graph.reconfirm_claim``). NULL means never reconfirmed (unknown, shown as "Never").
* ``claim_history``: one append-only row per recorded change of a claim. Exclusive arcs
  (DATA_MODEL D10): ``node_id`` / ``relationship_id`` / ``property_value_id``, each a composite
  FK ``(workspace_id, <arc>)`` with ``ON DELETE CASCADE`` (history goes with its claim; it may
  hold personal data, redaction is M3.4) and ``CHECK (num_nonnulls(...) = 1)``. ``change`` is
  ``superseded | corrected | cleared | ended | dimension_change``; ``field_keys`` names the
  changed fields, ``prior`` holds their previous values and ``note`` the optional reason (a
  dispute reason lives only here, never in the audit log). ``target_version`` is the claim
  row's version that ``prior`` belonged to. Same conventions as 0017: ``workspace_id`` first, PK
  ``(workspace_id, id)``, ENABLE + FORCE RLS, split ``*_app`` member policies and a
  ``*_all_owner`` context policy. ``octopus_app`` gets SELECT and INSERT only (append-only, the
  ``distribution_default_downgrade`` precedent of 0010), and may only insert rows naming itself.

Purely additive: existing rows keep every value and read ``last_confirmed_at`` NULL.
**Downgrade** drops ``claim_history`` (the recorded history and dispute reasons are lost; the
claims themselves are kept) and the three ``last_confirmed_at`` columns.

Revision ID: 0018_m1_6_claims
Revises: 0017_m1_4_associations
Create Date: 2026-12-10
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0018_m1_6_claims"
down_revision: str | None = "0017_m1_4_associations"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
MEMBER = f"octopus_is_member({WS}, {UID})"
TABLE = "claim_history"
CLAIM_TABLES = ("node", "relationship", "property_value")
ARCS = ("node_id", "relationship_id", "property_value_id")


def upgrade() -> None:
    for table in CLAIM_TABLES:
        op.execute(f"ALTER TABLE {table} ADD COLUMN last_confirmed_at timestamptz")
    op.execute(
        f"""
        CREATE TABLE {TABLE} (
          workspace_id      uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
          id                uuid NOT NULL DEFAULT gen_random_uuid(),
          node_id           uuid,
          relationship_id   uuid,
          property_value_id uuid,
          change            text NOT NULL CHECK (change IN ('superseded', 'corrected', 'cleared',
                                                           'ended', 'dimension_change')),
          field_keys        text[] NOT NULL,
          prior             jsonb NOT NULL,
          note              text CHECK (char_length(note) <= 1000),
          target_version    integer NOT NULL,
          created_by        uuid NOT NULL REFERENCES user_account(id),
          created_at        timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (workspace_id, id),
          FOREIGN KEY (workspace_id, node_id) REFERENCES node (workspace_id, id)
            ON DELETE CASCADE,
          FOREIGN KEY (workspace_id, relationship_id) REFERENCES relationship (workspace_id, id)
            ON DELETE CASCADE,
          FOREIGN KEY (workspace_id, property_value_id)
            REFERENCES property_value (workspace_id, id) ON DELETE CASCADE,
          CONSTRAINT claim_history_one_target CHECK (num_nonnulls({", ".join(ARCS)}) = 1)
        )
        """
    )
    for arc in ARCS:
        op.execute(
            f"CREATE INDEX {TABLE}_{arc}_idx ON {TABLE} (workspace_id, {arc}, created_at DESC) "
            f"WHERE {arc} IS NOT NULL"
        )
    op.execute(f"ALTER TABLE {TABLE} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {TABLE} FORCE ROW LEVEL SECURITY")
    member = f"workspace_id = {WS} AND {MEMBER}"
    ctx = f"workspace_id = {WS}"
    op.execute(
        f"CREATE POLICY {TABLE}_select_app ON {TABLE} FOR SELECT TO octopus_app USING ({member})"
    )
    op.execute(
        f"CREATE POLICY {TABLE}_insert_app ON {TABLE} FOR INSERT TO octopus_app "
        f"WITH CHECK ({member} AND created_by = {UID})"
    )
    op.execute(
        f"CREATE POLICY {TABLE}_all_owner ON {TABLE} FOR ALL TO octopus_owner "
        f"USING ({ctx}) WITH CHECK ({ctx})"
    )
    op.execute(f"GRANT SELECT, INSERT ON {TABLE} TO octopus_app")


def downgrade() -> None:
    op.execute(f"DROP TABLE {TABLE}")
    for table in CLAIM_TABLES:
        op.execute(f"ALTER TABLE {table} DROP COLUMN last_confirmed_at")
