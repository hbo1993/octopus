"""Database-level isolation tests, run as octopus_app (no BYPASSRLS, FORCE RLS)."""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from octopus.platform.db import app_engine, workspace_session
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
