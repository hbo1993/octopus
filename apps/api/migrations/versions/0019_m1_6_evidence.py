"""M1.6 evidence (E01): ``evidence``, ``evidence_link`` and orphan cleanup in the delete functions.

* ``evidence``: one supporting item. ``source_type`` is ``note | document_ref | meeting_record |
  link``; ``title`` (at most 300), ``body`` (at most 20 000, multi-line) and ``reference`` (at
  most 2000), at least one of the three present (``evidence_not_empty``); ``observed_on date``
  (optional: unknown is NULL, never a date); ``distribution`` (ADR-0002 classification);
  ``origin`` (``claim_origin``, ``manual`` until the Change Set engine); ``version``;
  ``created_by`` is the author (when AI acts for a user, the user is the author).
* ``evidence_link``: attaches an evidence item to exactly one claim. Exclusive arcs (DATA_MODEL
  D10): ``node_id`` / ``relationship_id`` / ``property_value_id``, each a composite FK
  ``(workspace_id, <arc>)`` with ``ON DELETE CASCADE`` and ``CHECK (num_nonnulls(...) = 1)``;
  ``evidence_id`` is a composite FK to ``evidence`` with ``ON DELETE CASCADE``. Indexes
  ``(workspace_id, evidence_id)`` and ``(workspace_id, <arc>)`` per arc.

Both tables follow 0017/0018: ``workspace_id`` first, PK ``(workspace_id, id)``, ENABLE + FORCE
RLS, split ``*_app`` member policies (insert only rows naming the caller as ``created_by``) and a
``*_all_owner`` context policy. ``octopus_app`` gets SELECT and INSERT only: edit, detach and
delete of evidence are deferred to the governed path (M1.12).

``octopus_delete_node`` (0013) and ``octopus_delete_relationship`` (0016) are replaced with
``CREATE OR REPLACE``. Each keeps every guard (``SECURITY DEFINER``, pinned ``search_path``,
member of the active workspace plus ``editor``/``admin`` role, workspace filter, ``REVOKE`` from
``PUBLIC``, ``EXECUTE`` for ``octopus_app`` only; restated here), collects the evidence IDs
linked to everything it deletes, lets the links cascade, then deletes the collected evidence
items that have no remaining link (spec 5.9: evidence is deleted with its claim; an item also
linked elsewhere survives).

Purely additive. **Downgrade** restores the 0013 and 0016 function bodies verbatim, then drops
both tables (recorded evidence is lost; the claims are kept).

Revision ID: 0019_m1_6_evidence
Revises: 0018_m1_6_claims
Create Date: 2026-12-10
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0019_m1_6_evidence"
down_revision: str | None = "0018_m1_6_claims"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
MEMBER = f"octopus_is_member({WS}, {UID})"
ARCS = ("node_id", "relationship_id", "property_value_id")
NODE_FN = "octopus_delete_node(uuid)"
REL_FN = "octopus_delete_relationship(uuid)"

_CHECKS = """
          IF NOT public.octopus_is_member(ws, uid) THEN
            RAISE EXCEPTION 'not a member of the active workspace'
              USING ERRCODE = 'insufficient_privilege';
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM public.membership m
             WHERE m.workspace_id = ws AND m.user_id = uid AND m.role IN ('editor', 'admin')
          ) THEN
            RAISE EXCEPTION 'editor role required'
              USING ERRCODE = 'insufficient_privilege';
          END IF;"""

_DELETE_ORPHANS = """
          DELETE FROM public.evidence e
           WHERE e.workspace_id = ws AND e.id = ANY(ev)
             AND NOT EXISTS (
               SELECT 1 FROM public.evidence_link l
                WHERE l.workspace_id = ws AND l.evidence_id = e.id
             );"""

_NODE_SQL = f"""
        CREATE OR REPLACE FUNCTION octopus_delete_node(p_node uuid) RETURNS uuid[]
        LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
        DECLARE
          ws uuid := {WS};
          uid uuid := {UID};
          deleted uuid[];
          ev uuid[];
        BEGIN{_CHECKS}
          SELECT coalesce(array_agg(DISTINCT l.evidence_id), '{{}}') INTO ev
            FROM public.evidence_link l
           WHERE l.workspace_id = ws AND (
                 l.node_id = p_node
              OR l.property_value_id IN (
                   SELECT pv.id FROM public.property_value pv
                    WHERE pv.workspace_id = ws AND pv.node_id = p_node)
              OR l.relationship_id IN (
                   SELECT r.id FROM public.relationship r
                    WHERE r.workspace_id = ws AND (r.source_id = p_node OR r.target_id = p_node)));
          WITH d AS (
            DELETE FROM public.relationship r
             WHERE r.workspace_id = ws AND (r.source_id = p_node OR r.target_id = p_node)
            RETURNING r.id
          )
          SELECT coalesce(array_agg(d.id ORDER BY d.id), '{{}}') INTO deleted FROM d;
          DELETE FROM public.node n WHERE n.workspace_id = ws AND n.id = p_node;{_DELETE_ORPHANS}
          RETURN deleted;
        END
        $$
        """

_REL_SQL = f"""
        CREATE OR REPLACE FUNCTION octopus_delete_relationship(p_rel uuid) RETURNS boolean
        LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
        DECLARE
          ws uuid := {WS};
          uid uuid := {UID};
          n integer;
          ev uuid[];
        BEGIN{_CHECKS}
          SELECT coalesce(array_agg(DISTINCT l.evidence_id), '{{}}') INTO ev
            FROM public.evidence_link l
           WHERE l.workspace_id = ws AND l.relationship_id = p_rel;
          DELETE FROM public.relationship r WHERE r.workspace_id = ws AND r.id = p_rel;
          GET DIAGNOSTICS n = ROW_COUNT;{_DELETE_ORPHANS}
          RETURN n > 0;
        END
        $$
        """

# --- Verbatim previous bodies, restored by the downgrade ----------------------------------
# 0013 (``_function(_MEMBER_CHECK + _ROLE_CHECK)``) and 0016 (``_FUNCTION_SQL``), with only the
# header changed to CREATE OR REPLACE (outside the dollar quotes, so the body is identical).

_MEMBER_CHECK_0013 = """
          IF NOT public.octopus_is_member(ws, uid) THEN
            RAISE EXCEPTION 'not a member of the active workspace'
              USING ERRCODE = 'insufficient_privilege';
          END IF;"""

_ROLE_CHECK_0013 = """
          IF NOT EXISTS (
            SELECT 1 FROM public.membership m
             WHERE m.workspace_id = ws AND m.user_id = uid AND m.role IN ('editor', 'admin')
          ) THEN
            RAISE EXCEPTION 'editor role required'
              USING ERRCODE = 'insufficient_privilege';
          END IF;"""

_NODE_SQL_0013 = f"""
        CREATE OR REPLACE FUNCTION octopus_delete_node(p_node uuid) RETURNS uuid[]
        LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
        DECLARE
          ws uuid := {WS};
          uid uuid := {UID};
          deleted uuid[];
        BEGIN{_MEMBER_CHECK_0013 + _ROLE_CHECK_0013}
          WITH d AS (
            DELETE FROM public.relationship r
             WHERE r.workspace_id = ws AND (r.source_id = p_node OR r.target_id = p_node)
            RETURNING r.id
          )
          SELECT coalesce(array_agg(d.id ORDER BY d.id), '{{}}') INTO deleted FROM d;
          DELETE FROM public.node n WHERE n.workspace_id = ws AND n.id = p_node;
          RETURN deleted;
        END
        $$
        """

_REL_SQL_0016 = f"""
    CREATE OR REPLACE FUNCTION octopus_delete_relationship(p_rel uuid) RETURNS boolean
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    DECLARE
      ws uuid := {WS};
      uid uuid := {UID};
      n integer;
    BEGIN
      IF NOT public.octopus_is_member(ws, uid) THEN
        RAISE EXCEPTION 'not a member of the active workspace'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.membership m
         WHERE m.workspace_id = ws AND m.user_id = uid AND m.role IN ('editor', 'admin')
      ) THEN
        RAISE EXCEPTION 'editor role required'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      DELETE FROM public.relationship r WHERE r.workspace_id = ws AND r.id = p_rel;
      GET DIAGNOSTICS n = ROW_COUNT;
      RETURN n > 0;
    END
    $$
    """


def _apply(sql: str, function: str) -> None:
    op.execute(sql)
    op.execute(f"ALTER FUNCTION {function} OWNER TO octopus_owner")
    op.execute(f"REVOKE ALL ON FUNCTION {function} FROM PUBLIC")
    op.execute(f"GRANT EXECUTE ON FUNCTION {function} TO octopus_app")


def _policies(table: str) -> None:
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    member = f"workspace_id = {WS} AND {MEMBER}"
    ctx = f"workspace_id = {WS}"
    op.execute(
        f"CREATE POLICY {table}_select_app ON {table} FOR SELECT TO octopus_app USING ({member})"
    )
    op.execute(
        f"CREATE POLICY {table}_insert_app ON {table} FOR INSERT TO octopus_app "
        f"WITH CHECK ({member} AND created_by = {UID})"
    )
    op.execute(
        f"CREATE POLICY {table}_all_owner ON {table} FOR ALL TO octopus_owner "
        f"USING ({ctx}) WITH CHECK ({ctx})"
    )
    op.execute(f"GRANT SELECT, INSERT ON {table} TO octopus_app")


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE evidence (
          workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
          id            uuid NOT NULL DEFAULT gen_random_uuid(),
          source_type   text NOT NULL CHECK (source_type IN ('note', 'document_ref',
                                                             'meeting_record', 'link')),
          title         text CHECK (char_length(title) <= 300),
          body          text CHECK (char_length(body) <= 20000),
          reference     text CHECK (char_length(reference) <= 2000),
          observed_on   date,
          distribution  distribution NOT NULL DEFAULT 'standard',
          origin        claim_origin NOT NULL DEFAULT 'manual',
          version       integer NOT NULL DEFAULT 1,
          created_by    uuid NOT NULL REFERENCES user_account(id),
          created_at    timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (workspace_id, id),
          CONSTRAINT evidence_not_empty CHECK (num_nonnulls(title, body, reference) >= 1)
        )
        """
    )
    op.execute(
        f"""
        CREATE TABLE evidence_link (
          workspace_id      uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
          id                uuid NOT NULL DEFAULT gen_random_uuid(),
          evidence_id       uuid NOT NULL,
          node_id           uuid,
          relationship_id   uuid,
          property_value_id uuid,
          created_by        uuid NOT NULL REFERENCES user_account(id),
          created_at        timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (workspace_id, id),
          FOREIGN KEY (workspace_id, evidence_id) REFERENCES evidence (workspace_id, id)
            ON DELETE CASCADE,
          FOREIGN KEY (workspace_id, node_id) REFERENCES node (workspace_id, id)
            ON DELETE CASCADE,
          FOREIGN KEY (workspace_id, relationship_id) REFERENCES relationship (workspace_id, id)
            ON DELETE CASCADE,
          FOREIGN KEY (workspace_id, property_value_id)
            REFERENCES property_value (workspace_id, id) ON DELETE CASCADE,
          CONSTRAINT evidence_link_one_target CHECK (num_nonnulls({", ".join(ARCS)}) = 1)
        )
        """
    )
    op.execute(
        "CREATE INDEX evidence_link_evidence_idx ON evidence_link (workspace_id, evidence_id)"
    )
    for arc in ARCS:
        op.execute(
            f"CREATE INDEX evidence_link_{arc}_idx ON evidence_link (workspace_id, {arc}) "
            f"WHERE {arc} IS NOT NULL"
        )
    _policies("evidence")
    _policies("evidence_link")
    _apply(_NODE_SQL, NODE_FN)
    _apply(_REL_SQL, REL_FN)


def downgrade() -> None:
    _apply(_NODE_SQL_0013, NODE_FN)
    _apply(_REL_SQL_0016, REL_FN)
    op.execute("DROP TABLE evidence_link")
    op.execute("DROP TABLE evidence")
