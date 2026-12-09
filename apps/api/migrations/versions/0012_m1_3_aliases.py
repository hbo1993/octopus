"""M1.3 G11: node aliases and the single name-key normalisation rule.

* ``octopus_name_key(text) RETURNS text IMMUTABLE`` =
  ``lower(regexp_replace(btrim($1), '\\s+', ' ', 'g'))``. The one rule used by the expression
  indexes, the alias uniqueness index and the possible-duplicate query, so Python and SQL can
  never disagree on what "the same name" means.
* ``node_alias(workspace_id, id, node_id, alias, created_at, created_by)``: tenant-scoped like
  every table (PK ``(workspace_id, id)``, composite FK to ``node`` ``ON DELETE CASCADE`` so the
  ``octopus_delete_node`` hard delete removes them, FORCE RLS, 0002 policy split). Aliases are not
  claims: ``octopus_app`` gets SELECT, INSERT and DELETE (replacement is delete-all + insert) under
  member RLS, and no UPDATE.
* Indexes: ``node_alias_key_uq`` (one alias per name key per node), ``node_alias_key_idx`` and
  ``node_name_key_idx`` (the duplicate lookups by name key).

The downgrade drops the table (aliases are lost), the index and the function; nodes are untouched.

Revision ID: 0012_m1_3_aliases
Revises: 0011_m1_3_archive_delete
Create Date: 2026-12-09
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0012_m1_3_aliases"
down_revision: str | None = "0011_m1_3_archive_delete"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
MEMBER = f"octopus_is_member({WS}, {UID})"


def _policy(name: str, cmd: str, role: str, using: str | None, check: str | None) -> None:
    sql = f"CREATE POLICY {name} ON node_alias FOR {cmd} TO {role}"
    if using:
        sql += f" USING ({using})"
    if check:
        sql += f" WITH CHECK ({check})"
    op.execute(sql)


def upgrade() -> None:
    op.execute(
        r"""
        CREATE FUNCTION octopus_name_key(text) RETURNS text
        LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
        RETURN pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim($1), '\s+', ' ', 'g'))
        """
    )
    op.execute("ALTER FUNCTION octopus_name_key(text) OWNER TO octopus_owner")
    op.execute("GRANT EXECUTE ON FUNCTION octopus_name_key(text) TO octopus_app")

    op.execute(
        """
        CREATE TABLE node_alias (
          workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
          id            uuid NOT NULL DEFAULT gen_random_uuid(),
          node_id       uuid NOT NULL,
          alias         text NOT NULL CHECK (char_length(alias) BETWEEN 1 AND 300),
          created_at    timestamptz NOT NULL DEFAULT now(),
          created_by    uuid NOT NULL REFERENCES user_account(id),
          PRIMARY KEY (workspace_id, id),
          FOREIGN KEY (workspace_id, node_id) REFERENCES node (workspace_id, id)
            ON DELETE CASCADE
        )
        """
    )
    op.execute(
        "CREATE UNIQUE INDEX node_alias_key_uq "
        "ON node_alias (workspace_id, node_id, octopus_name_key(alias))"
    )
    op.execute(
        "CREATE INDEX node_alias_key_idx ON node_alias (workspace_id, octopus_name_key(alias))"
    )
    op.execute(
        "CREATE INDEX node_name_key_idx "
        "ON node (workspace_id, node_type_id, octopus_name_key(display_name))"
    )

    op.execute("ALTER TABLE node_alias ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE node_alias FORCE ROW LEVEL SECURITY")
    member = f"workspace_id = {WS} AND {MEMBER}"
    ctx = f"workspace_id = {WS}"
    _policy("node_alias_select_app", "SELECT", "octopus_app", member, None)
    _policy("node_alias_insert_app", "INSERT", "octopus_app", None, member)
    _policy("node_alias_delete_app", "DELETE", "octopus_app", member, None)
    _policy("node_alias_all_owner", "ALL", "octopus_owner", ctx, ctx)
    op.execute("GRANT SELECT, INSERT, DELETE ON node_alias TO octopus_app")


def downgrade() -> None:
    op.execute("DROP INDEX node_name_key_idx")
    op.execute("DROP TABLE node_alias")
    op.execute("DROP FUNCTION octopus_name_key(text)")
