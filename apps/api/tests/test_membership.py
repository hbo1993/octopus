from __future__ import annotations

import asyncio
import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.workspaces.commands import AddMember, handle_add_member
from octopus.platform.db import app_engine, workspace_session
from octopus.platform.errors import ForbiddenAction, NotFound
from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB
from tests.test_workspaces import create_ws


async def add_member(
    client: AsyncClient, ws: str, admin: SignedInUser, user: SignedInUser, role: str
) -> None:
    r = await client.post(
        f"/api/v1/workspaces/{ws}/members",
        json={"email": user.email, "role": role, "reason": "Synthetic onboarding"},
        headers=admin.headers,
    )
    assert r.status_code == 201, r.text


async def test_viewer_and_editor_cannot_manage_members(client: AsyncClient) -> None:
    admin = await create_test_session("admin@synthetic.test")
    viewer = await create_test_session("viewer@synthetic.test")
    editor = await create_test_session("editor@synthetic.test")
    other = await create_test_session("other@synthetic.test")
    ws = await create_ws(client, admin)
    await add_member(client, ws, admin, viewer, "viewer")
    await add_member(client, ws, admin, editor, "editor")
    base = f"/api/v1/workspaces/{ws}/members"

    for actor in (viewer, editor):
        # Shared visibility: every member can read the member list.
        r = await client.get(base, headers=actor.cookies)
        assert r.status_code == 200
        assert {m["email"] for m in r.json()} == {admin.email, viewer.email, editor.email}

        attempts = [
            await client.post(
                base,
                json={"email": other.email, "role": "admin", "reason": "x"},
                headers=actor.headers,
            ),
            await client.patch(
                f"{base}/{admin.user_id}", json={"role": "viewer"}, headers=actor.headers
            ),
            await client.patch(
                f"{base}/{actor.user_id}", json={"role": "admin"}, headers=actor.headers
            ),
            await client.delete(f"{base}/{admin.user_id}", headers=actor.headers),
            await client.get(f"/api/v1/workspaces/{ws}/audit", headers=actor.cookies),
        ]
        for r in attempts:
            assert r.status_code == 403, r.text
            assert r.json()["type"] == "forbidden_action"


async def test_add_member_requires_reason_and_notifies_admins(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    admin1 = await create_test_session("admin1@synthetic.test")
    admin2 = await create_test_session("admin2@synthetic.test")
    newbie = await create_test_session("newbie@synthetic.test", "Newbie Synthetic")
    ws = await create_ws(client, admin1)
    ws_id = uuid.UUID(ws)
    await add_member(client, ws, admin1, admin2, "admin")
    base = f"/api/v1/workspaces/{ws}/members"

    for payload in (
        {"email": newbie.email, "role": "viewer"},
        {"email": newbie.email, "role": "viewer", "reason": ""},
        {"email": newbie.email, "role": "viewer", "reason": "   "},
        {"email": newbie.email, "role": "viewer", "reason": "x" * 501},
        {"email": newbie.email, "role": "owner", "reason": "Synthetic"},
    ):
        r = await client.post(base, json=payload, headers=admin1.headers)
        assert r.status_code == 422, payload
        assert r.json()["type"] == "validation_failed"

    # Unknown user (never signed in) is a validation failure.
    r = await client.post(
        base,
        json={"email": "ghost@synthetic.test", "role": "viewer", "reason": "Synthetic"},
        headers=admin1.headers,
    )
    assert r.status_code == 422
    assert r.json()["type"] == "validation_failed"

    reason = "SENTINEL_REASON_91c2 synthetic engagement onboarding"
    r = await client.post(
        base,
        json={"email": "NEWBIE@synthetic.test", "role": "editor", "reason": reason},
        headers=admin1.headers,
    )
    assert r.status_code == 201
    body = r.json()
    assert body["user_id"] == str(newbie.user_id)
    assert body["email"] == newbie.email
    assert body["display_name"] == "Newbie Synthetic"
    assert body["role"] == "editor"
    assert body["added_at"]

    # Duplicate add is rejected.
    r = await client.post(
        base,
        json={"email": newbie.email, "role": "viewer", "reason": "Again"},
        headers=admin1.headers,
    )
    assert r.status_code == 422

    changes = await owner_db.fetch(
        "SELECT kind, reason, actor_id FROM membership_change WHERE user_id = :u",
        {"u": newbie.user_id},
        ws_id,
    )
    assert changes == [{"kind": "add", "reason": reason, "actor_id": admin1.user_id}]

    for admin in (admin1, admin2):
        notes = await owner_db.fetch(
            "SELECT kind, subject_id FROM notification WHERE subject_id = :s",
            {"s": newbie.user_id},
            ws_id,
            admin.user_id,
        )
        assert notes == [{"kind": "membership.added", "subject_id": newbie.user_id}]
    assert (
        await owner_db.fetch(
            "SELECT id FROM notification WHERE subject_id = :s",
            {"s": newbie.user_id},
            ws_id,
            newbie.user_id,
        )
        == []
    )

    audits = await owner_db.fetch(
        "SELECT a::text AS t, target_ids, field_keys FROM audit_event a "
        "WHERE command = 'membership.add' AND :u = ANY(target_ids)",
        {"u": newbie.user_id},
        ws_id,
    )
    assert len(audits) == 1
    assert audits[0]["field_keys"] == ["role", "reason"]
    assert "SENTINEL_REASON" not in audits[0]["t"]
    assert newbie.email not in audits[0]["t"]


async def test_last_admin_cannot_be_removed_or_demoted(client: AsyncClient) -> None:
    admin = await create_test_session("admin@synthetic.test")
    second = await create_test_session("second@synthetic.test")
    ws = await create_ws(client, admin)
    base = f"/api/v1/workspaces/{ws}/members"

    for r in (
        await client.patch(
            f"{base}/{admin.user_id}", json={"role": "editor"}, headers=admin.headers
        ),
        await client.delete(f"{base}/{admin.user_id}", headers=admin.headers),
    ):
        assert r.status_code == 403
        assert r.json()["type"] == "forbidden_action"

    await add_member(client, ws, admin, second, "admin")
    r = await client.patch(
        f"{base}/{admin.user_id}", json={"role": "editor"}, headers=admin.headers
    )
    assert r.status_code == 200
    assert r.json()["role"] == "editor"

    # `second` is now the last admin.
    r = await client.delete(f"{base}/{second.user_id}", headers=second.headers)
    assert r.status_code == 403
    r = await client.patch(
        f"{base}/{second.user_id}", json={"role": "viewer"}, headers=second.headers
    )
    assert r.status_code == 403
    r = await client.get(base, headers=second.cookies)
    roles = {m["email"]: m["role"] for m in r.json()}
    assert roles == {admin.email: "editor", second.email: "admin"}


async def test_concurrent_demotions_keep_one_admin(client: AsyncClient) -> None:
    a = await create_test_session("a@synthetic.test")
    b = await create_test_session("b@synthetic.test")
    ws = await create_ws(client, a)
    await add_member(client, ws, a, b, "admin")
    base = f"/api/v1/workspaces/{ws}/members"

    r1, r2 = await asyncio.gather(
        client.patch(f"{base}/{b.user_id}", json={"role": "viewer"}, headers=a.headers),
        client.patch(f"{base}/{a.user_id}", json={"role": "viewer"}, headers=b.headers),
    )
    assert sorted([r1.status_code, r2.status_code]) == [200, 403]
    r = await client.get(base, headers=a.cookies)
    assert [m["role"] for m in r.json()].count("admin") == 1


async def test_change_role_and_remove_are_audited_and_revoke_access(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    admin = await create_test_session("admin@synthetic.test")
    member = await create_test_session("member@synthetic.test")
    ws = await create_ws(client, admin)
    await add_member(client, ws, admin, member, "viewer")
    base = f"/api/v1/workspaces/{ws}/members"

    r = await client.patch(
        f"{base}/{member.user_id}", json={"role": "editor"}, headers=admin.headers
    )
    assert r.status_code == 200 and r.json()["role"] == "editor"
    r = await client.patch(f"{base}/{uuid.uuid4()}", json={"role": "editor"}, headers=admin.headers)
    assert r.status_code == 404

    r = await client.delete(f"{base}/{member.user_id}", headers=admin.headers)
    assert r.status_code == 204
    r = await client.get(f"/api/v1/workspaces/{ws}", headers=member.cookies)
    assert r.status_code == 404
    r = await client.delete(f"{base}/{member.user_id}", headers=admin.headers)
    assert r.status_code == 404

    r = await client.get(f"/api/v1/workspaces/{ws}/audit", headers=admin.cookies)
    assert r.status_code == 200
    items = r.json()["items"]
    assert [i["command"] for i in items[:3]] == [
        "membership.remove",
        "membership.change_role",
        "membership.add",
    ]
    # Workspace creation also creates the built-in Event, Milestone and Person types (same
    # timestamp).
    assert sorted(i["command"] for i in items[3:]) == [
        "ontology.create_node_type",
        "ontology.create_node_type",
        "ontology.create_node_type",
        "workspace.create",
    ]
    assert items[1]["field_keys"] == ["role"]
    assert items[0]["target_ids"] == [str(member.user_id)]
    assert all(i["actor_id"] == str(admin.user_id) and i["actor_kind"] == "user" for i in items)
    kinds = await owner_db.fetch(
        "SELECT kind FROM membership_change ORDER BY at", workspace_id=uuid.UUID(ws)
    )
    assert [k["kind"] for k in kinds] == ["add", "change_role", "remove"]


async def test_audit_pagination_and_isolation(client: AsyncClient) -> None:
    admin = await create_test_session("admin@synthetic.test")
    other = await create_test_session("other@synthetic.test")
    ws = await create_ws(client, admin)
    await create_ws(client, other, "Synthetic other")
    users = [await create_test_session(f"user{i}@synthetic.test") for i in range(4)]
    for u in users:
        await add_member(client, ws, admin, u, "viewer")

    seen: list[str] = []
    cursor: str | None = None
    while True:
        params: dict[str, str | int] = {"limit": 2}
        if cursor:
            params["cursor"] = cursor
        r = await client.get(f"/api/v1/workspaces/{ws}/audit", params=params, headers=admin.cookies)
        assert r.status_code == 200
        page = r.json()
        seen += [i["id"] for i in page["items"]]
        cursor = page["next_cursor"]
        if not cursor:
            break
    # 1 create + 3 built-in types + 4 adds; other workspace excluded
    assert len(seen) == len(set(seen)) == 8

    r = await client.get(
        f"/api/v1/workspaces/{ws}/audit", params={"cursor": "garbage"}, headers=admin.cookies
    )
    assert r.status_code == 422


async def _wait_for_lock_waiter() -> None:
    """Block (max 5 s) until another octopus_app connection is waiting on a row lock."""
    async with asyncio.timeout(5):
        while True:
            async with app_engine().connect() as conn:
                waiting = (
                    await conn.execute(
                        text(
                            "SELECT count(*) FROM pg_stat_activity "
                            "WHERE datname = current_database() AND wait_event_type = 'Lock'"
                        )
                    )
                ).scalar_one()
            if waiting:
                return
            await asyncio.sleep(0.02)


@pytest.mark.parametrize("change", ["remove", "demote"])
async def test_in_flight_governance_command_uses_committed_role(
    owner_db: OwnerDB, change: str
) -> None:
    """M1: admin A removes/demotes admin B while B's add_member is in flight."""
    a = await owner_db.insert_user("a@synthetic.test")
    b = await owner_db.insert_user("b@synthetic.test")
    await owner_db.insert_user("newbie@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic", a, members={a: "admin", b: "admin"})
    ctx_b = WorkspaceContext(workspace_id=ws, user_id=b, role="admin", request_id="req-b")
    cmd = AddMember(email="newbie@synthetic.test", role="viewer", reason="Synthetic onboarding")

    # Admin A's governance transaction (same statements as the remove/change-role handlers).
    async with workspace_session(ws, a) as s_a:
        await s_a.execute(text("SELECT id FROM workspace WHERE id = :ws FOR UPDATE"), {"ws": ws})
        if change == "remove":
            await s_a.execute(
                text("DELETE FROM membership WHERE workspace_id = :ws AND user_id = :b"),
                {"ws": ws, "b": b},
            )
        else:
            await s_a.execute(
                text(
                    "UPDATE membership SET role = 'viewer', version = version + 1 "
                    "WHERE workspace_id = :ws AND user_id = :b"
                ),
                {"ws": ws, "b": b},
            )
        task = asyncio.create_task(dispatch(ctx_b, cmd, handle_add_member))
        await _wait_for_lock_waiter()
        assert not task.done()

    expected = NotFound if change == "remove" else ForbiddenAction
    with pytest.raises(expected):
        await task

    members = await owner_db.fetch("SELECT user_id FROM membership", workspace_id=ws)
    assert {m["user_id"] for m in members} == ({a} if change == "remove" else {a, b})
    assert await owner_db.fetch("SELECT id FROM membership_change", workspace_id=ws) == []
    assert await owner_db.fetch("SELECT id FROM notification", workspace_id=ws) == []
    assert await owner_db.fetch("SELECT id FROM audit_event", workspace_id=ws) == []


async def test_admin_can_remove_self_when_another_admin_remains(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    a = await create_test_session("a@synthetic.test")
    b = await create_test_session("b@synthetic.test")
    ws = await create_ws(client, a)
    await add_member(client, ws, a, b, "admin")

    r = await client.delete(f"/api/v1/workspaces/{ws}/members/{a.user_id}", headers=a.headers)
    assert r.status_code == 204, r.text
    r = await client.get(f"/api/v1/workspaces/{ws}", headers=a.cookies)
    assert r.status_code == 404

    ws_id = uuid.UUID(ws)
    kinds = await owner_db.fetch(
        "SELECT kind, actor_id FROM membership_change WHERE user_id = :u",
        {"u": a.user_id},
        ws_id,
    )
    assert kinds == [{"kind": "remove", "actor_id": a.user_id}]
    audits = await owner_db.fetch(
        "SELECT actor_id FROM audit_event WHERE command = 'membership.remove'",
        workspace_id=ws_id,
    )
    assert audits == [{"actor_id": a.user_id}]
