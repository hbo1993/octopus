"""Database-level isolation tests, run as octopus_app (no BYPASSRLS, FORCE RLS)."""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection

from octopus.platform.db import app_engine, workspace_session
from octopus.platform.errors import NotFound
from tests.helpers import OwnerDB


async def _two_workspaces(owner_db: OwnerDB) -> tuple[uuid.UUID, uuid.UUID, uuid.UUID, uuid.UUID]:
    alice = await owner_db.insert_user("alice@synthetic.test")
    bob = await owner_db.insert_user("bob@synthetic.test")
    ws_a = await owner_db.insert_workspace("Synthetic A", alice)
    ws_b = await owner_db.insert_workspace("Synthetic B", bob)
    for ws, actor in ((ws_a, alice), (ws_b, bob)):
        async with owner_db.connect(ws) as conn:
            await conn.execute(
                text(
                    "INSERT INTO audit_event (workspace_id, actor_id, actor_kind, source, command) "
                    "VALUES (:ws, :a, 'user', 'manual', 'workspace.create')"
                ),
                {"ws": ws, "a": actor},
            )
    return alice, bob, ws_a, ws_b


async def test_app_role_cannot_bypass_rls() -> None:
    async with app_engine().connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT current_user, r.rolbypassrls, r.rolsuper FROM pg_roles r "
                    "WHERE r.rolname = current_user"
                )
            )
        ).one()
    assert row[0] == "octopus_app"
    assert row[1] is False and row[2] is False


async def test_rls_blocks_cross_workspace_and_missing_context(owner_db: OwnerDB) -> None:
    _alice, bob, ws_a, ws_b = await _two_workspaces(owner_db)

    # A "handler bug" without any app-level filter, under workspace B context.
    async with workspace_session(ws_b, bob) as s:
        workspaces = (await s.execute(text("SELECT id FROM workspace"))).scalars().all()
        members = (await s.execute(text("SELECT workspace_id FROM membership"))).scalars().all()
        audits = (await s.execute(text("SELECT workspace_id FROM audit_event"))).scalars().all()
        direct = (
            await s.execute(text("SELECT id FROM workspace WHERE id = :a"), {"a": ws_a})
        ).all()
    assert set(workspaces) == {ws_b}
    assert set(members) == {ws_b}
    assert set(audits) == {ws_b}
    assert direct == []

    # No context at all: fail closed on every tenant table.
    async with app_engine().connect() as conn:
        for table in ("workspace", "membership", "audit_event"):
            count = (await conn.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one()
            assert count == 0, table


async def test_membership_self_insert_into_foreign_workspace_blocked(owner_db: OwnerDB) -> None:
    alice, _bob, ws_a, ws_b = await _two_workspaces(owner_db)
    with pytest.raises(DBAPIError, match="row-level security"):
        async with workspace_session(ws_a, alice) as s:
            await s.execute(
                text(
                    "INSERT INTO membership (workspace_id, user_id, role, added_by) "
                    "VALUES (:ws, :u, 'admin', :u)"
                ),
                {"ws": ws_b, "u": alice},
            )
    rows = await owner_db.fetch(
        "SELECT user_id FROM membership WHERE workspace_id = :ws", {"ws": ws_b}, ws_b
    )
    assert alice not in {r["user_id"] for r in rows}


async def test_audit_event_is_append_only(owner_db: OwnerDB) -> None:
    alice, _bob, ws_a, _ws_b = await _two_workspaces(owner_db)
    with pytest.raises(DBAPIError, match="permission denied"):
        async with workspace_session(ws_a, alice) as s:
            await s.execute(text("UPDATE audit_event SET command = 'x'"))
    with pytest.raises(DBAPIError, match="permission denied"):
        async with workspace_session(ws_a, alice) as s:
            await s.execute(text("DELETE FROM audit_event"))
    # Through the parent, even the owner matches no rows (no UPDATE/DELETE policy exists).
    async with owner_db.connect(ws_a) as conn:
        updated = await conn.execute(text("UPDATE audit_event SET command = 'x.y'"))
        assert updated.rowcount == 0
    # The partition itself (no RLS, no app grants) is still guarded by the cloned trigger,
    # which also stops BYPASSRLS roles such as a future octopus_maint.
    partition = "audit_event_w_" + ws_a.hex
    with pytest.raises(DBAPIError, match="append-only"):
        async with owner_db.connect(ws_a) as conn:
            await conn.execute(text(f"UPDATE {partition} SET command = 'x.y'"))
    with pytest.raises(DBAPIError, match="append-only"):
        async with owner_db.connect(ws_a) as conn:
            await conn.execute(text(f"DELETE FROM {partition}"))
    with pytest.raises(DBAPIError, match="permission denied"):
        async with workspace_session(ws_a, alice) as s:
            await s.execute(text(f"SELECT * FROM {partition}"))


async def test_audit_partition_function_requires_matching_context(owner_db: OwnerDB) -> None:
    alice, _bob, ws_a, ws_b = await _two_workspaces(owner_db)
    with pytest.raises(DBAPIError, match="workspace context"):
        async with workspace_session(ws_a, alice) as s:
            await s.execute(text("SELECT octopus_create_audit_partition(:ws)"), {"ws": ws_b})


async def test_data_flag_cannot_downgrade(owner_db: OwnerDB) -> None:
    alice = await owner_db.insert_user("alice@synthetic.test")
    ws_real = await owner_db.insert_workspace("Synthetic flagged real", alice, data_flag="real")
    ws_syn = await owner_db.insert_workspace("Synthetic", alice)

    with pytest.raises(DBAPIError, match="real"):
        async with workspace_session(ws_real, alice) as s:
            await s.execute(
                text("UPDATE workspace SET data_flag = 'synthetic' WHERE id = :id"), {"id": ws_real}
            )

    async with workspace_session(ws_syn, alice) as s:
        await s.execute(
            text("UPDATE workspace SET data_flag = 'real' WHERE id = :id"), {"id": ws_syn}
        )
    rows = await owner_db.fetch(
        "SELECT data_flag FROM workspace WHERE id = :id", {"id": ws_syn}, ws_syn
    )
    assert rows[0]["data_flag"] == "real"


async def test_every_workspace_table_forces_rls() -> None:
    async with app_engine().connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, "
                    "  (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies "
                    "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
                    "WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') "
                    "  AND NOT c.relispartition "
                    "  AND (EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid "
                    "        AND a.attname = 'workspace_id' AND NOT a.attisdropped) "
                    "       OR c.relname = 'workspace')"
                )
            )
        ).all()
    names = {r[0] for r in rows}
    assert {"workspace", "membership", "audit_event"} <= names
    for name, enabled, forced, policies in rows:
        assert enabled and forced and policies > 0, name


TENANT_TABLES = (
    "workspace",
    "membership",
    "membership_change",
    "notification",
    "audit_event",
    "distribution_default_downgrade",
    "association_participant_def",
    "claim_history",
    "evidence",
    "evidence_link",
)

_INSERT_DOWNGRADE = (
    "INSERT INTO distribution_default_downgrade "
    "(workspace_id, definition_kind, definition_id, reason, actor_id) "
    "VALUES (:ws, 'node_type', :d, 'Synthetic reason', :u)"
)


async def _raw_app_tx_count(table: str, ws: uuid.UUID, uid: uuid.UUID) -> int:
    async with app_engine().connect() as conn, conn.begin():
        await conn.execute(
            text(
                "SELECT set_config('app.workspace_id', :ws, true), "
                "set_config('app.user_id', :uid, true)"
            ),
            {"ws": str(ws), "uid": str(uid)},
        )
        return (await conn.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one()


async def _raw_app_tx_execute(
    sql: str, params: dict[str, object], ws: uuid.UUID, uid: uuid.UUID
) -> int:
    async with app_engine().connect() as conn, conn.begin():
        await conn.execute(
            text(
                "SELECT set_config('app.workspace_id', :ws, true), "
                "set_config('app.user_id', :uid, true)"
            ),
            {"ws": str(ws), "uid": str(uid)},
        )
        return (await conn.execute(text(sql), params)).rowcount


async def _seed_participant_def(conn: AsyncConnection, ws: uuid.UUID, user: uuid.UUID) -> None:
    p = {"ws": ws, "u": user, "nt": uuid.uuid4(), "rt": uuid.uuid4()}
    for sql in (
        "INSERT INTO node_type (workspace_id, id, key, label, is_association, created_by, "
        "updated_by) VALUES (:ws, :nt, 'assignment', 'Assignment', true, :u, :u)",
        "INSERT INTO relationship_type (workspace_id, id, key, label, forward_label, "
        "inverse_label, created_by, updated_by) "
        "VALUES (:ws, :rt, 'assigned_person', 'Assigned Person', 'assigns', 'assigned', :u, :u)",
        "INSERT INTO association_participant_def (workspace_id, node_type_id, role_key, label, "
        "relationship_type_id, created_by, updated_by) "
        "VALUES (:ws, :nt, 'assignee', 'Assignee', :rt, :u, :u)",
    ):
        await conn.execute(text(sql), p)


_INSERT_HISTORY = (
    "INSERT INTO claim_history (workspace_id, node_id, change, field_keys, prior, "
    "target_version, created_by) VALUES (:ws, :n, 'dimension_change', '{verification}', "
    "'{}'::jsonb, 1, :u)"
)


_INSERT_EVIDENCE = (
    "INSERT INTO evidence (workspace_id, id, source_type, title, created_by) "
    "VALUES (:ws, :e, 'note', 'Synthetic note', :u)"
)
_INSERT_EVIDENCE_LINK = (
    "INSERT INTO evidence_link (workspace_id, evidence_id, node_id, created_by) "
    "VALUES (:ws, :e, :n, :u)"
)


async def _seed_claim_history(
    conn: AsyncConnection, ws: uuid.UUID, user: uuid.UUID
) -> tuple[uuid.UUID, uuid.UUID]:
    """A node with one claim_history row and one linked evidence item; returns the node and
    evidence IDs."""
    p = {"ws": ws, "u": user, "nt": uuid.uuid4(), "n": uuid.uuid4(), "e": uuid.uuid4()}
    for sql in (
        "INSERT INTO node_type (workspace_id, id, key, label, created_by, updated_by) "
        "VALUES (:ws, :nt, 'person', 'Person', :u, :u)",
        "INSERT INTO node (workspace_id, id, node_type_id, display_name, asserted_by, "
        "created_by, updated_by) VALUES (:ws, :n, :nt, 'Ada Synthetic', :u, :u, :u)",
        _INSERT_HISTORY,
        _INSERT_EVIDENCE,
        _INSERT_EVIDENCE_LINK,
    ):
        await conn.execute(text(sql), p)
    return p["n"], p["e"]


async def test_rls_requires_membership_not_just_workspace_context(owner_db: OwnerDB) -> None:
    """M2: a real workspace_id with a non-member user_id sees nothing and writes nothing."""
    alice, _bob, ws_a, _ws_b = await _two_workspaces(owner_db)
    mallory = await owner_db.insert_user("mallory@synthetic.test")
    async with owner_db.connect(ws_a, alice) as conn:
        await conn.execute(
            text(
                "INSERT INTO membership_change (workspace_id, user_id, kind, actor_id) "
                "VALUES (:ws, :u, 'add', :u)"
            ),
            {"ws": ws_a, "u": alice},
        )
        await conn.execute(
            text(
                "INSERT INTO notification (workspace_id, recipient_id, kind, subject_id) "
                "VALUES (:ws, :u, 'membership.added', :u)"
            ),
            {"ws": ws_a, "u": alice},
        )
        await conn.execute(text(_INSERT_DOWNGRADE), {"ws": ws_a, "d": uuid.uuid4(), "u": alice})
        await _seed_participant_def(conn, ws_a, alice)
        history_node, evidence_id = await _seed_claim_history(conn, ws_a, alice)
    # Sanity: the real member sees rows in every table under the same context.
    for table in TENANT_TABLES:
        assert await _raw_app_tx_count(table, ws_a, alice) > 0, table
    for table in TENANT_TABLES:
        assert await _raw_app_tx_count(table, ws_a, mallory) == 0, table

    blocked_inserts: list[tuple[str, dict[str, object]]] = [
        (
            "INSERT INTO membership (workspace_id, user_id, role, added_by) "
            "VALUES (:ws, :u, 'admin', :u)",
            {"ws": ws_a, "u": mallory},
        ),
        (
            "INSERT INTO membership_change (workspace_id, user_id, kind, actor_id) "
            "VALUES (:ws, :u, 'add', :u)",
            {"ws": ws_a, "u": mallory},
        ),
        (
            "INSERT INTO notification (workspace_id, recipient_id, kind) "
            "VALUES (:ws, :u, 'membership.added')",
            {"ws": ws_a, "u": mallory},
        ),
        (
            "INSERT INTO audit_event (workspace_id, actor_id, actor_kind, source, command) "
            "VALUES (:ws, :u, 'user', 'manual', 'membership.add')",
            {"ws": ws_a, "u": mallory},
        ),
        (_INSERT_DOWNGRADE, {"ws": ws_a, "d": uuid.uuid4(), "u": mallory}),
        (_INSERT_HISTORY, {"ws": ws_a, "n": history_node, "u": mallory}),
        (_INSERT_EVIDENCE, {"ws": ws_a, "e": uuid.uuid4(), "u": mallory}),
        (_INSERT_EVIDENCE_LINK, {"ws": ws_a, "e": evidence_id, "n": history_node, "u": mallory}),
    ]
    for sql, params in blocked_inserts:
        with pytest.raises(DBAPIError, match="row-level security"):
            await _raw_app_tx_execute(sql, params, ws_a, mallory)
    for sql in (
        "UPDATE workspace SET name = 'Synthetic hijacked'",
        "UPDATE membership SET role = 'viewer'",
        "DELETE FROM membership",
        "UPDATE notification SET read_at = now()",
    ):
        assert await _raw_app_tx_execute(sql, {}, ws_a, mallory) == 0, sql

    # Workspace bootstrap cannot be used to forge a workspace attributed to someone else.
    forged = uuid.uuid4()
    with pytest.raises(DBAPIError, match="row-level security"):
        await _raw_app_tx_execute(
            "INSERT INTO workspace (id, name, data_flag, created_by) "
            "VALUES (:id, 'Synthetic forged', 'synthetic', :by)",
            {"id": forged, "by": alice},
            forged,
            mallory,
        )
    rows = await owner_db.fetch(
        "SELECT user_id, role FROM membership WHERE workspace_id = :ws", {"ws": ws_a}, ws_a
    )
    assert rows == [{"user_id": alice, "role": "admin"}]


async def test_distribution_default_downgrade_is_isolated_per_workspace(
    owner_db: OwnerDB,
) -> None:
    """Governance reasons of workspace A are invisible to B and cannot be forged as octopus_app."""
    alice, bob, ws_a, ws_b = await _two_workspaces(owner_db)
    for ws, actor in ((ws_a, alice), (ws_b, bob)):
        async with owner_db.connect(ws, actor) as conn:
            await conn.execute(text(_INSERT_DOWNGRADE), {"ws": ws, "d": uuid.uuid4(), "u": actor})
    table = "distribution_default_downgrade"
    # Each member sees exactly their own workspace's row.
    assert await _raw_app_tx_count(table, ws_a, alice) == 1
    assert await _raw_app_tx_count(table, ws_b, bob) == 1
    # A member of B pointing the context at A (where they are not a member) sees nothing.
    assert await _raw_app_tx_count(table, ws_a, bob) == 0
    # Even an explicit filter on A's workspace_id from B's context returns nothing.
    async with app_engine().connect() as conn, conn.begin():
        await conn.execute(
            text(
                "SELECT set_config('app.workspace_id', :ws, true), "
                "set_config('app.user_id', :uid, true)"
            ),
            {"ws": str(ws_b), "uid": str(bob)},
        )
        rows = (
            await conn.execute(text(f"SELECT id FROM {table} WHERE workspace_id = :a"), {"a": ws_a})
        ).all()
    assert rows == []

    # INSERT naming a workspace the user is not a member of: rejected, from either context.
    for ctx_ws in (ws_a, ws_b):
        with pytest.raises(DBAPIError, match="row-level security"):
            await _raw_app_tx_execute(
                _INSERT_DOWNGRADE, {"ws": ws_a, "d": uuid.uuid4(), "u": bob}, ctx_ws, bob
            )
    # INSERT whose actor_id is not app.user_id: rejected even for a member of the workspace.
    with pytest.raises(DBAPIError, match="row-level security"):
        await _raw_app_tx_execute(
            _INSERT_DOWNGRADE, {"ws": ws_a, "d": uuid.uuid4(), "u": bob}, ws_a, alice
        )
    # The legitimate insert still works, and nothing forged was written.
    assert (
        await _raw_app_tx_execute(
            _INSERT_DOWNGRADE, {"ws": ws_a, "d": uuid.uuid4(), "u": alice}, ws_a, alice
        )
        == 1
    )
    rows_a = await owner_db.fetch(f"SELECT actor_id FROM {table}", None, ws_a)
    assert [r["actor_id"] for r in rows_a] == [alice, alice]
    rows_b = await owner_db.fetch(f"SELECT actor_id FROM {table}", None, ws_b)
    assert [r["actor_id"] for r in rows_b] == [bob]


async def test_membership_bootstrap_is_limited_to_creator_first_admin(owner_db: OwnerDB) -> None:
    """The first-admin INSERT exception only applies to the creator of an empty workspace."""
    alice = await owner_db.insert_user("alice@synthetic.test")
    mallory = await owner_db.insert_user("mallory@synthetic.test")
    ws = uuid.uuid4()
    # Mallory creates a workspace row herself (allowed: creator == app.user_id) ...
    async with app_engine().connect() as conn, conn.begin():
        await conn.execute(
            text(
                "SELECT set_config('app.workspace_id', :ws, true), "
                "set_config('app.user_id', :uid, true)"
            ),
            {"ws": str(ws), "uid": str(mallory)},
        )
        await conn.execute(
            text(
                "INSERT INTO workspace (id, name, data_flag, created_by) "
                "VALUES (:id, 'Synthetic M', 'synthetic', :by)"
            ),
            {"id": ws, "by": mallory},
        )
        # ... but cannot bootstrap someone else, or herself as a non-admin.
        for user_id, role in ((alice, "admin"), (mallory, "viewer")):
            await conn.execute(text("SAVEPOINT attempt"))
            with pytest.raises(DBAPIError, match="row-level security"):
                await conn.execute(
                    text(
                        "INSERT INTO membership (workspace_id, user_id, role, added_by) "
                        "VALUES (:ws, :u, :r, :by)"
                    ),
                    {"ws": ws, "u": user_id, "r": role, "by": mallory},
                )
            await conn.execute(text("ROLLBACK TO SAVEPOINT attempt"))
        await conn.execute(
            text(
                "INSERT INTO membership (workspace_id, user_id, role, added_by) "
                "VALUES (:ws, :u, 'admin', :u)"
            ),
            {"ws": ws, "u": mallory},
        )

    # Once the workspace has an admin, the bootstrap path is closed for the creator's friends.
    alice_ws = await owner_db.insert_workspace("Synthetic A", alice, members={alice: "admin"})
    with pytest.raises(DBAPIError, match="row-level security"):
        await _raw_app_tx_execute(
            "INSERT INTO membership (workspace_id, user_id, role, added_by) "
            "VALUES (:ws, :u, 'admin', :u)",
            {"ws": alice_ws, "u": mallory},
            alice_ws,
            mallory,
        )


async def test_workspace_session_rejects_non_member_context(owner_db: OwnerDB) -> None:
    alice, bob, ws_a, _ws_b = await _two_workspaces(owner_db)
    with pytest.raises(NotFound):
        async with workspace_session(ws_a, bob):
            pass
    async with workspace_session(ws_a, alice) as s:
        assert (await s.execute(text("SELECT count(*) FROM workspace"))).scalar_one() == 1


async def test_membership_helper_function_is_hardened() -> None:
    async with app_engine().connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT p.prosecdef, p.provolatile::text, pg_get_userbyid(p.proowner), "
                    "p.proconfig "
                    "FROM pg_proc p WHERE p.proname = 'octopus_is_member'"
                )
            )
        ).one()
    assert row[0] is True  # SECURITY DEFINER
    assert row[1] == "s"  # STABLE
    assert row[2] == "octopus_owner"
    assert any(c.startswith("search_path=") for c in row[3])
