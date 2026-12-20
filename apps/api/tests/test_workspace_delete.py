"""Delete a whole workspace: only the administrator who created it (handler + RLS policy)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import text

from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.workspaces.commands import DeleteWorkspace, handle_delete_workspace
from octopus.platform.errors import ForbiddenAction
from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB, forged_context
from tests.test_workspaces import create_ws

NAME = "Synthetic WS"


async def _add(
    client: AsyncClient, ws: str, admin: SignedInUser, user: SignedInUser, role: str
) -> None:
    r = await client.post(
        f"/api/v1/workspaces/{ws}/members",
        json={"email": user.email, "role": role, "reason": "Synthetic setup"},
        headers=admin.headers,
    )
    assert r.status_code == 201, r.text


async def _delete(
    client: AsyncClient,
    ws: str,
    user: SignedInUser,
    *,
    name: str = NAME,
    version: str = '"1"',
    csrf: bool = True,
) -> Response:
    headers: dict[str, Any] = {**(user.headers if csrf else user.cookies), "If-Match": version}
    return await client.request(
        "DELETE", f"/api/v1/workspaces/{ws}", json={"confirm_name": name}, headers=headers
    )


async def _tenant_tables(owner_db: OwnerDB) -> list[str]:
    rows = await owner_db.fetch(
        "SELECT c.relname FROM pg_class c "
        "JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'workspace_id' "
        "WHERE c.relkind IN ('r', 'p') AND c.relnamespace = 'public'::regnamespace "
        "AND NOT c.relispartition AND c.relname <> 'audit_event'"
    )
    return [r["relname"] for r in rows]


async def _count(owner_db: OwnerDB, table: str, ws: uuid.UUID) -> int:
    rows = await owner_db.fetch(
        f"SELECT count(*) AS n FROM {table} WHERE workspace_id = :ws",
        {"ws": ws},
        workspace_id=ws,
    )
    return int(rows[0]["n"])


async def test_creator_admin_deletes_workspace_with_all_its_data(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    alice = await create_test_session("alice@synthetic.test")
    bob = await create_test_session("bob@synthetic.test")
    ws = await create_ws(client, alice)
    other = await create_ws(client, alice, "Other WS")
    await _add(client, ws, alice, bob, "editor")
    r = await client.post(f"/api/v1/workspaces/{ws}/demo-seed", headers=alice.headers)
    assert r.status_code == 200, r.text
    r = await client.post(f"/api/v1/workspaces/{other}/demo-seed", headers=alice.headers)
    assert r.status_code == 200, r.text
    ws_id, other_id = uuid.UUID(ws), uuid.UUID(other)

    tables = await _tenant_tables(owner_db)
    before = {t: await _count(owner_db, t, ws_id) for t in tables}
    for t in ("membership", "node", "relationship", "node_type", "group_category"):
        assert before[t] > 0, t
    other_before = {t: await _count(owner_db, t, other_id) for t in tables}
    audit_before = await owner_db.fetch(
        "SELECT count(*) AS n FROM audit_event WHERE workspace_id = :ws", {"ws": ws_id}, ws_id
    )

    r = await client.get(f"/api/v1/workspaces/{ws}", headers=alice.cookies)
    assert r.json()["can_delete"] is True
    r = await _delete(client, ws, alice)
    assert r.status_code == 204, r.text

    for t in tables:
        assert await _count(owner_db, t, ws_id) == 0, t
    rows = await owner_db.fetch("SELECT 1 FROM workspace WHERE id = :ws", {"ws": ws_id}, ws_id)
    assert rows == []
    # The other workspace is untouched.
    assert {t: await _count(owner_db, t, other_id) for t in tables} == other_before

    # Audit rows and the partition are retained, plus one delete event (IDs only, no name).
    audits = await owner_db.fetch(
        "SELECT * FROM audit_event WHERE workspace_id = :ws ORDER BY occurred_at, id",
        {"ws": ws_id},
        ws_id,
    )
    assert len(audits) == audit_before[0]["n"] + 1
    last = audits[-1]
    assert last["command"] == "workspace.delete"
    assert last["actor_id"] == alice.user_id
    assert last["target_ids"] == [ws_id]
    assert last["field_keys"] == []
    assert NAME not in str(last)
    parts = await owner_db.fetch(
        "SELECT 1 FROM pg_class WHERE relname = :n", {"n": f"audit_event_w_{ws_id.hex}"}
    )
    assert parts != []

    # Gone for every member; the list and the detail behave as for a missing workspace.
    for user in (alice, bob):
        r = await client.get("/api/v1/workspaces", headers=user.cookies)
        assert ws not in [w["id"] for w in r.json()]
        r = await client.get(f"/api/v1/workspaces/{ws}", headers=user.cookies)
        assert r.status_code == 404
    r = await client.get("/api/v1/workspaces", headers=alice.cookies)
    assert [w["id"] for w in r.json()] == [other]
    r = await client.get("/api/v1/me", headers=bob.cookies)
    assert r.status_code == 200


@pytest.mark.parametrize("role", ["admin", "editor", "viewer"])
async def test_only_the_creating_admin_can_delete(
    client: AsyncClient, owner_db: OwnerDB, role: str
) -> None:
    alice = await create_test_session("alice@synthetic.test")
    carol = await create_test_session("carol@synthetic.test")
    ws = await create_ws(client, alice)
    await _add(client, ws, alice, carol, role)

    r = await client.get(f"/api/v1/workspaces/{ws}", headers=carol.cookies)
    assert r.json()["can_delete"] is False
    r = await _delete(client, ws, carol)
    assert r.status_code == 403, r.text
    assert r.json()["type"] == "forbidden_action"
    rows = await owner_db.fetch(
        "SELECT 1 FROM workspace WHERE id = :ws", {"ws": uuid.UUID(ws)}, uuid.UUID(ws)
    )
    assert rows == [{"?column?": 1}]


async def test_creator_who_is_no_longer_admin_cannot_delete(client: AsyncClient) -> None:
    alice = await create_test_session("alice@synthetic.test")
    carol = await create_test_session("carol@synthetic.test")
    ws = await create_ws(client, alice)
    await _add(client, ws, alice, carol, "admin")
    r = await client.patch(
        f"/api/v1/workspaces/{ws}/members/{alice.user_id}",
        json={"role": "editor"},
        headers=carol.headers,
    )
    assert r.status_code == 200, r.text
    r = await client.get(f"/api/v1/workspaces/{ws}", headers=alice.cookies)
    assert r.json()["can_delete"] is False
    assert (await _delete(client, ws, alice)).status_code == 403
    assert (await _delete(client, ws, carol)).status_code == 403


async def test_non_member_and_missing_workspace_are_not_found(client: AsyncClient) -> None:
    alice = await create_test_session("alice@synthetic.test")
    mallory = await create_test_session("mallory@synthetic.test")
    ws = await create_ws(client, alice)
    await create_ws(client, mallory, "Mallory WS")
    r = await _delete(client, ws, mallory)
    assert r.status_code == 404
    r = await _delete(client, str(uuid.uuid4()), mallory)
    assert r.status_code == 404
    r = await client.get(f"/api/v1/workspaces/{ws}", headers=alice.cookies)
    assert r.status_code == 200


async def test_confirmation_version_and_csrf_are_required(client: AsyncClient) -> None:
    alice = await create_test_session("alice@synthetic.test")
    ws = await create_ws(client, alice)

    r = await _delete(client, ws, alice, name="Synthetic")
    assert r.status_code == 422
    assert r.json()["code"] == "name_mismatch"
    r = await _delete(client, ws, alice, version='"2"')
    assert r.status_code == 409
    r = await client.request(
        "DELETE",
        f"/api/v1/workspaces/{ws}",
        json={"confirm_name": NAME},
        headers=alice.headers,
    )
    assert r.status_code == 422  # If-Match required
    r = await client.request("DELETE", f"/api/v1/workspaces/{ws}", headers=alice.headers)
    assert r.status_code == 422  # body required
    r = await _delete(client, ws, alice, csrf=False)
    assert r.status_code == 403
    r = await client.get(f"/api/v1/workspaces/{ws}", headers=alice.cookies)
    assert r.status_code == 200


async def test_database_refuses_raw_delete_by_anyone_but_the_creating_admin(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    alice = await create_test_session("alice@synthetic.test")
    carol = await create_test_session("carol@synthetic.test")
    ws = await create_ws(client, alice)
    await _add(client, ws, alice, carol, "admin")
    ws_id = uuid.UUID(ws)

    # A non-creator admin, with the right context, deletes nothing (RLS).
    async with forged_context(ws_id, carol.user_id) as conn:
        result = await conn.execute(text("DELETE FROM workspace WHERE id = :ws"), {"ws": ws_id})
        assert result.rowcount == 0
    # The creator with another workspace's context deletes nothing either.
    other = uuid.UUID(await create_ws(client, alice, "Other WS"))
    async with forged_context(other, alice.user_id) as conn:
        result = await conn.execute(text("DELETE FROM workspace WHERE id = :ws"), {"ws": ws_id})
        assert result.rowcount == 0
    rows = await owner_db.fetch("SELECT 1 FROM workspace WHERE id = :ws", {"ws": ws_id}, ws_id)
    assert len(rows) == 1
    # Deleting is not a way to tamper with the audit trail: its rows stay immutable.
    with pytest.raises(Exception, match=r"immutable|append-only|not allowed|permission"):
        async with forged_context(ws_id, alice.user_id) as conn:
            await conn.execute(
                text("DELETE FROM audit_event WHERE workspace_id = :ws"), {"ws": ws_id}
            )


@pytest.mark.parametrize("role", ["viewer", "editor", "admin"])
async def test_members_cannot_forge_creator_or_role_to_delete(
    client: AsyncClient, owner_db: OwnerDB, role: str
) -> None:
    alice = await create_test_session("alice@synthetic.test")
    carol = await create_test_session("carol@synthetic.test")
    ws = await create_ws(client, alice)
    await _add(client, ws, alice, carol, role)
    ws_id = uuid.UUID(ws)

    # created_by is immutable, even for an administrator.
    with pytest.raises(Exception, match="immutable"):
        async with forged_context(ws_id, carol.user_id) as conn:
            await conn.execute(
                text("UPDATE workspace SET created_by = :me WHERE id = :ws"),
                {"me": carol.user_id, "ws": ws_id},
            )
    if role != "admin":
        # Only an administrator may change memberships, so no one can promote themselves.
        async with forged_context(ws_id, carol.user_id) as conn:
            result = await conn.execute(
                text("UPDATE membership SET role = 'admin' WHERE workspace_id = :ws"),
                {"ws": ws_id},
            )
            assert result.rowcount == 0
            result = await conn.execute(
                text("DELETE FROM membership WHERE workspace_id = :ws"), {"ws": ws_id}
            )
            assert result.rowcount == 0
    async with forged_context(ws_id, carol.user_id) as conn:
        result = await conn.execute(text("DELETE FROM workspace WHERE id = :ws"), {"ws": ws_id})
        assert result.rowcount == 0
    rows = await owner_db.fetch(
        "SELECT created_by FROM workspace WHERE id = :ws", {"ws": ws_id}, ws_id
    )
    assert rows == [{"created_by": alice.user_id}]
    roles = await owner_db.fetch(
        "SELECT role FROM membership WHERE user_id = :u", {"u": carol.user_id}, ws_id
    )
    assert roles == [{"role": role}]


async def test_demoted_creator_raw_delete_is_refused(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    alice = await create_test_session("alice@synthetic.test")
    carol = await create_test_session("carol@synthetic.test")
    ws = await create_ws(client, alice)
    await _add(client, ws, alice, carol, "admin")
    r = await client.patch(
        f"/api/v1/workspaces/{ws}/members/{alice.user_id}",
        json={"role": "editor"},
        headers=carol.headers,
    )
    assert r.status_code == 200, r.text
    ws_id = uuid.UUID(ws)
    async with forged_context(ws_id, alice.user_id) as conn:
        result = await conn.execute(text("DELETE FROM workspace WHERE id = :ws"), {"ws": ws_id})
        assert result.rowcount == 0
    rows = await owner_db.fetch("SELECT 1 FROM workspace WHERE id = :ws", {"ws": ws_id}, ws_id)
    assert len(rows) == 1


async def test_ai_origin_cannot_delete_a_workspace(client: AsyncClient) -> None:
    alice = await create_test_session("alice@synthetic.test")
    ws = await create_ws(client, alice)
    ctx = WorkspaceContext(
        workspace_id=uuid.UUID(ws), user_id=alice.user_id, request_id="t", origin="ai"
    )
    with pytest.raises(ForbiddenAction):
        await dispatch(
            ctx,
            DeleteWorkspace(expected_version=1, confirm_name=NAME),
            handle_delete_workspace,
        )
    r = await client.get(f"/api/v1/workspaces/{ws}", headers=alice.cookies)
    assert r.status_code == 200
