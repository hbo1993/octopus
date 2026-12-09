"""CP2: ontology (node_type, property_def) and instances (node, property_value) with RLS.

Every table is tenant-scoped: ``workspace_id`` first, PK ``(workspace_id, id)``, composite FKs so a
cross-workspace reference is impossible, FORCE RLS, and the 0002 policy split (``*_app`` requires
workspace membership, ``*_owner`` is context-only). ``octopus_app`` gets no DELETE on any of them
(claims are superseded or archived, never deleted).

``audit_event`` partitioning is untouched. ``workspace.ontology_revision`` is a monotonic counter
bumped by ontology commands; ``octopus_app`` already holds UPDATE on ``workspace`` from 0001.

Revision ID: 0003_cp2_ontology_nodes
Revises: 0002_rls_membership
Create Date: 2026-12-09
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0003_cp2_ontology_nodes"
down_revision: str | None = "0002_rls_membership"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
MEMBER = f"octopus_is_member({WS}, {UID})"

TABLES = ("node_type", "property_def", "node", "property_value")

ENUMS = (
    ("distribution", "'standard', 'internal_only'"),
    ("claim_type", "'fact', 'observation', 'assessment', 'assumption', 'proposal'"),
    ("claim_origin", "'manual', 'import', 'ai_extracted', 'ai_inferred'"),
    ("claim_verification", "'unverified', 'verified', 'disputed'"),
    (
        "claim_lifecycle",
        "'active', 'superseded', 'expired', 'invalidated', 'archived', 'pending'",
    ),
)

_SHARED = """
          workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
          id            uuid NOT NULL DEFAULT gen_random_uuid(),
          created_at    timestamptz NOT NULL DEFAULT now(),
          created_by    uuid NOT NULL REFERENCES user_account(id),
          updated_at    timestamptz NOT NULL DEFAULT now(),
          updated_by    uuid NOT NULL REFERENCES user_account(id),
"""

# DATA_MODEL §5.1 minimal claim columns. Omitted until needed: accepted_by, last_confirmed_at,
# confidence (and the CHECKs on them); the 'ai_inferred' CHECK arrives with accepted_by.
_CLAIM = """
          claim_type    claim_type NOT NULL DEFAULT 'fact',
          origin        claim_origin NOT NULL DEFAULT 'manual',
          verification  claim_verification NOT NULL DEFAULT 'unverified',
          lifecycle     claim_lifecycle NOT NULL DEFAULT 'active',
          distribution  distribution NOT NULL DEFAULT 'standard',
          asserted_by   uuid NOT NULL REFERENCES user_account(id),
          recorded_at   timestamptz NOT NULL DEFAULT now(),
          superseded_by_id uuid,
          version       integer NOT NULL DEFAULT 1,
          conformance   text NOT NULL DEFAULT 'ok' CHECK (conformance IN ('ok', 'non_conforming')),
          conformance_issues jsonb NOT NULL DEFAULT '[]',
          CHECK (claim_type <> 'assessment'),
          CHECK (lifecycle <> 'pending'),
          CHECK ((lifecycle = 'superseded') = (superseded_by_id IS NOT NULL)),
"""


def _create_policy(
    table: str, name: str, cmd: str, role: str, using: str | None, check: str | None
):
    sql = f"CREATE POLICY {name} ON {table} FOR {cmd} TO {role}"
    if using:
        sql += f" USING ({using})"
    if check:
        sql += f" WITH CHECK ({check})"
    op.execute(sql)


def upgrade() -> None:
    for name, values in ENUMS:
        op.execute(f"CREATE TYPE {name} AS ENUM ({values})")

    op.execute("ALTER TABLE workspace ADD COLUMN ontology_revision bigint NOT NULL DEFAULT 0")

    op.execute(
        f"""
        CREATE TABLE node_type ({_SHARED}
          key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{{0,62}}$'),
          label         text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 120),
          description   text CHECK (char_length(description) <= 2000),
          icon          text,
          color         text,
          version       integer NOT NULL DEFAULT 1,
          archived_at   timestamptz,
          distribution_default distribution NOT NULL DEFAULT 'standard',
          PRIMARY KEY (workspace_id, id),
          UNIQUE (workspace_id, key)
        )
        """
    )
    # CP3 adds relationship_type_id (exclusive arc); node_type_id is NOT NULL until then.
    op.execute(
        f"""
        CREATE TABLE property_def ({_SHARED}
          node_type_id  uuid NOT NULL,
          key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{{0,62}}$'),
          label         text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 120),
          description   text CHECK (char_length(description) <= 2000),
          datatype      text NOT NULL CHECK (datatype IN ('short_text', 'long_text', 'number',
                          'percentage', 'money', 'boolean', 'date', 'date_range', 'single_select',
                          'multi_select', 'url', 'user_ref')),
          required_for_complete boolean NOT NULL DEFAULT false,
          options       jsonb,
          constraints   jsonb NOT NULL DEFAULT '{{}}',
          is_personal_data boolean NOT NULL DEFAULT false,
          display_order integer,
          version       integer NOT NULL DEFAULT 1,
          deprecated_at timestamptz,
          PRIMARY KEY (workspace_id, id),
          UNIQUE (workspace_id, node_type_id, key),
          FOREIGN KEY (workspace_id, node_type_id) REFERENCES node_type (workspace_id, id)
        )
        """
    )
    op.execute(
        f"""
        CREATE TABLE node ({_SHARED}
          node_type_id  uuid NOT NULL,
          display_name  text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 300),
          is_draft      boolean NOT NULL DEFAULT false,
          archived_at   timestamptz,
          {_CLAIM}
          PRIMARY KEY (workspace_id, id),
          CHECK ((lifecycle = 'archived') = (archived_at IS NOT NULL)),
          FOREIGN KEY (workspace_id, node_type_id) REFERENCES node_type (workspace_id, id),
          FOREIGN KEY (workspace_id, superseded_by_id) REFERENCES node (workspace_id, id)
        )
        """
    )
    op.execute(
        "CREATE INDEX node_type_name_idx ON node (workspace_id, node_type_id, lower(display_name))"
    )
    op.execute("CREATE INDEX node_lifecycle_idx ON node (workspace_id, lifecycle)")
    # CP3 makes node_id nullable alongside relationship_id (exclusive arc).
    op.execute(
        f"""
        CREATE TABLE property_value ({_SHARED}
          property_def_id uuid NOT NULL,
          node_id       uuid NOT NULL,
          value_state   text NOT NULL CHECK (value_state IN ('value', 'empty', 'none')),
          value         jsonb,
          {_CLAIM}
          PRIMARY KEY (workspace_id, id),
          CHECK ((value_state = 'value') = (value IS NOT NULL)),
          FOREIGN KEY (workspace_id, property_def_id) REFERENCES property_def (workspace_id, id),
          FOREIGN KEY (workspace_id, node_id) REFERENCES node (workspace_id, id)
            ON DELETE CASCADE,
          FOREIGN KEY (workspace_id, superseded_by_id) REFERENCES property_value (workspace_id, id)
        )
        """
    )
    op.execute(
        "CREATE UNIQUE INDEX property_value_active_uq "
        "ON property_value (workspace_id, node_id, property_def_id) WHERE lifecycle = 'active'"
    )
    op.execute(
        "CREATE INDEX property_value_def_idx ON property_value (workspace_id, property_def_id)"
    )

    for table in TABLES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
        member = f"workspace_id = {WS} AND {MEMBER}"
        ctx = f"workspace_id = {WS}"
        for cmd, using, check in (
            ("SELECT", member, None),
            ("INSERT", None, member),
            ("UPDATE", member, member),
        ):
            _create_policy(table, f"{table}_{cmd.lower()}_app", cmd, "octopus_app", using, check)
        _create_policy(table, f"{table}_all_owner", "ALL", "octopus_owner", ctx, ctx)
        # No DELETE for octopus_app: claims are superseded/archived, never deleted.
        op.execute(f"GRANT SELECT, INSERT, UPDATE ON {table} TO octopus_app")


def downgrade() -> None:
    for table in reversed(TABLES):
        op.execute(f"DROP TABLE {table}")
    op.execute("ALTER TABLE workspace DROP COLUMN ontology_revision")
    for name, _values in reversed(ENUMS):
        op.execute(f"DROP TYPE {name}")
