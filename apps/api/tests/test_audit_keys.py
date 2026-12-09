"""Audit field keys follow the property key grammar ``[a-z][a-z0-9_]{0,62}`` (migration 0004)."""

from __future__ import annotations

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from octopus.modules.commands.bus import WorkspaceContext
from octopus.platform.audit import append_audit
from octopus.platform.db import workspace_session
from tests.helpers import OwnerDB


async def test_audit_accepts_property_key_with_digits(owner_db: OwnerDB) -> None:
    admin = await owner_db.insert_user("admin@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Audit", admin)
    ctx = WorkspaceContext(workspace_id=ws, user_id=admin, request_id="req-audit-1")
    async with workspace_session(ws, admin) as session:
        await append_audit(session, ctx, "graph.update_node", [], ["phase2_owner", "display_name"])
    rows = await owner_db.fetch("SELECT field_keys FROM audit_event", workspace_id=ws)
    assert rows[0]["field_keys"] == ["phase2_owner", "display_name"]


@pytest.mark.parametrize("key", ["2abc", "Bad", "a-b", "_x", "a" * 64, ""])
async def test_audit_python_guard_rejects_bad_keys(owner_db: OwnerDB, key: str) -> None:
    admin = await owner_db.insert_user("admin@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Audit", admin)
    ctx = WorkspaceContext(workspace_id=ws, user_id=admin, request_id="req-audit-1")
    async with workspace_session(ws, admin) as session:
        with pytest.raises(ValueError, match="field key"):
            await append_audit(session, ctx, "graph.update_node", [], [key])


@pytest.mark.parametrize("key", ["2abc", "Bad", "a-b", "_x", "a" * 64, "ok,Bad"])
async def test_audit_db_check_rejects_bad_keys(owner_db: OwnerDB, key: str) -> None:
    admin = await owner_db.insert_user("admin@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Audit", admin)
    with pytest.raises(IntegrityError):
        async with owner_db.connect(ws, admin) as conn:
            await conn.execute(
                text(
                    "INSERT INTO audit_event (workspace_id, actor_id, actor_kind, source, command, "
                    "field_keys) VALUES (:ws, :u, 'user', 'manual', 'graph.update_node', "
                    "ARRAY[CAST(:k AS text)])"
                ),
                {"ws": ws, "u": admin, "k": key},
            )


async def test_widened_check_exists_on_parent_and_partitions(owner_db: OwnerDB) -> None:
    admin = await owner_db.insert_user("admin@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Audit", admin)
    rows = await owner_db.fetch(
        "SELECT c.conrelid::regclass::text AS rel, pg_get_constraintdef(c.oid) AS def "
        "FROM pg_constraint c WHERE c.conname = 'audit_event_field_keys_check'"
    )
    rels = {r["rel"] for r in rows}
    assert "audit_event" in rels
    assert any(r.startswith("audit_event_w_") for r in rels), rels  # inherited by the partition
    assert all("0-9" in r["def"] for r in rows)
    assert ws
