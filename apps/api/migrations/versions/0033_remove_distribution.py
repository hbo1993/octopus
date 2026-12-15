"""Remove the Internal Only / distribution classification from the whole product (supersedes ADR-0002).

Drops ``node.distribution``, ``relationship.distribution``, ``property_value.distribution``,
``evidence.distribution``, ``change_set.distribution``, ``bootstrap_run.distribution`` (and its CHECK),
``node_type.distribution_default``, ``property_def.distribution_default`` and
``relationship_type.distribution_default``, the ``distribution_default_downgrade`` governance table
(it only recorded reasons for Internal Only default downgrades), and finally the ``distribution``
enum type. Nothing else referenced them (no triggers, functions, views, indexes or policies; column
privileges disappear with the columns). Stored change-set items lose their ``distribution`` keys
(they are parsed strictly). Open change-set fingerprints change, so pending proposals must be
reloaded. Audit events are append-only history and are not touched.

IRREVERSIBLE DATA LOSS: the stored classification values and the downgrade reasons are deleted.
``downgrade()`` re-creates the enum, the columns (NOT NULL, default ``'standard'``) and an empty
``distribution_default_downgrade`` table so older revisions can still be downgraded; the dropped
values are NOT restored (every row comes back as ``standard``).

Revision ID: 0033_remove_distribution
Revises: 0032_bootstrap_runs
"""

from alembic import op

revision = "0033_remove_distribution"
down_revision = "0032_bootstrap_runs"
branch_labels = None
depends_on = None

_WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
_UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
_MEMBER = f"octopus_is_member({_WS}, {_UID})"
_DOWNGRADE_TABLE = "distribution_default_downgrade"

_COLUMNS = (
    ("node", "distribution"),
    ("relationship", "distribution"),
    ("property_value", "distribution"),
    ("evidence", "distribution"),
    ("change_set", "distribution"),
    ("node_type", "distribution_default"),
    ("property_def", "distribution_default"),
    ("relationship_type", "distribution_default"),
)


def upgrade() -> None:
    # Stored change-set items were serialised with ``distribution`` keys (``"distribution":
    # null`` on relationship items, a value inside ``node`` on node items). Items are parsed
    # with ``extra="forbid"``, so strip the key. The owner is confined to one workspace by
    # FORCE ROW LEVEL SECURITY, so it is lifted for this transaction (as in 0009).
    op.execute("ALTER TABLE change_set NO FORCE ROW LEVEL SECURITY")
    op.execute(
        """
        UPDATE change_set SET items = (
            SELECT jsonb_agg(
                CASE WHEN jsonb_typeof(i -> 'node') = 'object'
                     THEN (i - 'distribution') #- '{node,distribution}'
                     ELSE i - 'distribution' END
                ORDER BY ord)
            FROM jsonb_array_elements(items) WITH ORDINALITY AS t(i, ord))
        WHERE items::text LIKE '%"distribution"%'
        """
    )
    op.execute("ALTER TABLE change_set FORCE ROW LEVEL SECURITY")
    op.execute(f"DROP TABLE {_DOWNGRADE_TABLE}")
    op.execute("ALTER TABLE bootstrap_run DROP CONSTRAINT bootstrap_run_distribution_check")
    op.execute("ALTER TABLE bootstrap_run DROP COLUMN distribution")
    for table, column in _COLUMNS:
        op.execute(f"ALTER TABLE {table} DROP COLUMN {column}")
    op.execute("DROP TYPE distribution")


def downgrade() -> None:
    op.execute("CREATE TYPE distribution AS ENUM ('standard', 'internal_only')")
    for table, column in _COLUMNS:
        op.execute(
            f"ALTER TABLE {table} ADD COLUMN {column} distribution NOT NULL DEFAULT 'standard'"
        )
    op.execute("GRANT UPDATE (distribution) ON change_set TO octopus_app")
    op.execute(
        "ALTER TABLE bootstrap_run ADD COLUMN distribution text NOT NULL DEFAULT 'standard' "
        "CONSTRAINT bootstrap_run_distribution_check "
        "CHECK (distribution IN ('standard', 'internal_only'))"
    )
    # Empty re-creation of the 0010 governance table (recorded reasons are not restored).
    op.execute(
        f"""
        CREATE TABLE {_DOWNGRADE_TABLE} (
          workspace_id    uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
          id              uuid NOT NULL DEFAULT gen_random_uuid(),
          definition_kind text NOT NULL
                          CHECK (definition_kind IN ('node_type', 'relationship_type',
                                                     'property_def')),
          definition_id   uuid NOT NULL,
          reason          text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
          actor_id        uuid NOT NULL REFERENCES user_account(id),
          at              timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (workspace_id, id)
        )
        """
    )
    table = _DOWNGRADE_TABLE
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    member = f"workspace_id = {_WS} AND {_MEMBER}"
    op.execute(
        f"CREATE POLICY {table}_select_app ON {table} FOR SELECT TO octopus_app USING ({member})"
    )
    op.execute(
        f"CREATE POLICY {table}_insert_app ON {table} FOR INSERT TO octopus_app "
        f"WITH CHECK ({member} AND actor_id = {_UID})"
    )
    op.execute(
        f"CREATE POLICY {table}_all_owner ON {table} FOR ALL TO octopus_owner "
        f"USING (workspace_id = {_WS}) WITH CHECK (workspace_id = {_WS})"
    )
    op.execute(f"GRANT SELECT, INSERT ON {table} TO octopus_app")
