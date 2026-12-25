from __future__ import annotations

import uuid
from pathlib import Path
from typing import Any

import pytest
import yaml
from httpx import ASGITransport, AsyncClient

from octopus.main import create_app
from octopus.platform.config import Settings
from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB

MATRIX: dict[str, dict[str, Any]] = yaml.safe_load(
    (Path(__file__).parent / "fixtures" / "role_matrix.yaml").read_text()
)["commands"]


async def create_ws(client: AsyncClient, user: SignedInUser, name: str = "Synthetic WS") -> str:
    r = await client.post("/api/v1/workspaces", json={"name": name}, headers=user.headers)
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


async def test_create_workspace_makes_creator_admin_and_audits(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    alice = await create_test_session("alice@synthetic.test")
    r = await client.post(
        "/api/v1/workspaces",
        json={"name": "  Synthetic DGE  "},
        headers=alice.headers,
    )
    assert r.status_code == 201
    body = r.json()
    ws = uuid.UUID(body["id"])
    assert ws.version == 4
    assert body == {
        "id": str(ws),
        "name": "Synthetic DGE",
        "role": "admin",
        "version": 1,
        "self_node": None,
        "team_group": "Unit8",
        "can_delete": True,
    }

    members = await owner_db.fetch("SELECT user_id, role FROM membership", workspace_id=ws)
    assert members == [{"user_id": alice.user_id, "role": "admin"}]
    audits = await owner_db.fetch(
        "SELECT * FROM audit_event ORDER BY occurred_at, id", workspace_id=ws
    )
    # The built-in Event, Milestone and Person types are created through their own audited command.
    assert sorted(a["command"] for a in audits) == [
        "ontology.create_node_type",
        "ontology.create_node_type",
        "ontology.create_node_type",
        "workspace.create",
    ]
    audits = [a for a in audits if a["command"] == "workspace.create"]
    assert audits[0]["command"] == "workspace.create"
    assert audits[0]["actor_id"] == alice.user_id
    assert audits[0]["target_ids"] == [ws]
    assert audits[0]["field_keys"] == ["name"]
    assert "Synthetic DGE" not in str(audits[0])

    r = await client.get(f"/api/v1/workspaces/{ws}", headers=alice.cookies)
    assert r.status_code == 200
    assert r.json()["role"] == "admin"


@pytest.mark.parametrize(
    "payload",
    [
        {"name": ""},
        {"name": "   "},
        {"name": "x" * 121},
        {},
        {"name": "Synthetic", "data_flag": "real"},  # the flag no longer exists
        {"name": "Synthetic", "extra": 1},
    ],
)
async def test_create_workspace_validation(client: AsyncClient, payload: dict[str, Any]) -> None:
    alice = await create_test_session("alice@synthetic.test")
    r = await client.post("/api/v1/workspaces", json=payload, headers=alice.headers)
    assert r.status_code == 422
    assert r.json()["type"] == "validation_failed"


async def test_create_workspace_requires_csrf(client: AsyncClient) -> None:
    alice = await create_test_session("alice@synthetic.test")
    r = await client.post(
        "/api/v1/workspaces",
        json={"name": "Synthetic"},
        headers=alice.cookies,
    )
    assert r.status_code == 403


async def test_non_creator_cannot_create_workspace(settings: Settings, owner_db: OwnerDB) -> None:
    restricted = settings.model_copy(update={"workspace_creators": ["boss@synthetic.test"]})
    app = create_app(restricted)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as c:
        worker = await create_test_session("worker@synthetic.test")
        boss = await create_test_session("boss@synthetic.test")

        me = await c.get("/api/v1/me", headers=worker.cookies)
        assert me.json()["can_create_workspaces"] is False
        r = await c.post(
            "/api/v1/workspaces",
            json={"name": "Synthetic"},
            headers=worker.headers,
        )
        assert r.status_code == 403
        assert r.json()["type"] == "forbidden_action"
        assert await owner_db.fetch("SELECT id FROM audit_event") == []

        r = await c.post(
            "/api/v1/workspaces",
            json={"name": "Synthetic"},
            headers=boss.headers,
        )
        assert r.status_code == 201


async def test_list_workspaces_only_memberships(client: AsyncClient) -> None:
    alice = await create_test_session("alice@synthetic.test")
    bob = await create_test_session("bob@synthetic.test")
    ws_a1 = await create_ws(client, alice, "Synthetic A1")
    ws_a2 = await create_ws(client, alice, "Synthetic A2")
    ws_b = await create_ws(client, bob, "Synthetic B")

    r = await client.get("/api/v1/workspaces", headers=alice.cookies)
    assert r.status_code == 200
    listed = {w["id"]: w for w in r.json()}
    assert set(listed) == {ws_a1, ws_a2}
    assert listed[ws_a1] == {
        "id": ws_a1,
        "name": "Synthetic A1",
        "role": "admin",
    }

    r = await client.get("/api/v1/workspaces", headers=bob.cookies)
    assert [w["id"] for w in r.json()] == [ws_b]

    carol = await create_test_session("carol@synthetic.test")
    r = await client.get("/api/v1/workspaces", headers=carol.cookies)
    assert r.json() == []


async def test_non_member_gets_404_for_all_workspace_routes(client: AsyncClient) -> None:
    alice = await create_test_session("alice@synthetic.test")
    bob = await create_test_session("bob@synthetic.test")
    existing = await create_ws(client, alice, "Synthetic secret")
    random_id = str(uuid.uuid4())

    async def probe(ws: str) -> list[tuple[int, dict[str, Any]]]:
        base = f"/api/v1/workspaces/{ws}"
        target = alice.user_id
        responses = [
            await client.get(base, headers=bob.cookies),
            await client.get(f"{base}/members", headers=bob.cookies),
            await client.post(
                f"{base}/members",
                json={"email": "bob@synthetic.test", "role": "admin", "reason": "Synthetic"},
                headers=bob.headers,
            ),
            await client.patch(
                f"{base}/members/{target}", json={"role": "viewer"}, headers=bob.headers
            ),
            await client.delete(f"{base}/members/{target}", headers=bob.headers),
            await client.get(f"{base}/audit", headers=bob.cookies),
        ]
        return [(r.status_code, r.json()) for r in responses]

    for_existing = await probe(existing)
    for_random = await probe(random_id)
    assert for_existing == for_random
    for status, body in for_existing:
        assert status == 404
        assert body["type"] == "not_found"
        assert "secret" not in str(body)


def workspace_role_cells() -> list[tuple[str, str, str]]:
    return [
        (command, role, MATRIX[command][role])
        for command in MATRIX
        if command.startswith(("workspace.", "membership."))
        for role in ("viewer", "editor", "admin")
    ]


@pytest.mark.parametrize(("command", "role", "outcome"), workspace_role_cells())
async def test_role_matrix_api_cells(
    client: AsyncClient, command: str, role: str, outcome: str
) -> None:
    admin = await create_test_session("admin@synthetic.test")
    actor = await create_test_session("actor@synthetic.test")
    target = await create_test_session("target@synthetic.test")
    newcomer = await create_test_session("newcomer@synthetic.test")
    ws = await create_ws(client, admin)
    base = f"/api/v1/workspaces/{ws}/members"
    for user, user_role in ((actor, role), (target, "editor")):
        if user is actor and role == "admin":
            user_role = "admin"
        r = await client.post(
            base,
            json={"email": user.email, "role": user_role, "reason": "Synthetic setup"},
            headers=admin.headers,
        )
        assert r.status_code == 201, r.text

    if command == "workspace.create":
        r = await client.post(
            "/api/v1/workspaces",
            json={"name": "Synthetic 2"},
            headers=actor.headers,
        )
    elif command == "workspace.seed_demo":
        r = await client.post(f"/api/v1/workspaces/{ws}/demo-seed", headers=actor.headers)
    elif command == "workspace.delete":
        # The admin cell is the creator (only the creating administrator may delete); a
        # non-creator administrator is covered in test_workspace_delete.py.
        who = admin if role == "admin" else actor
        r = await client.request(
            "DELETE",
            f"/api/v1/workspaces/{ws}",
            json={"confirm_name": "Synthetic WS"},
            headers={**who.headers, "If-Match": '"1"'},
        )
    elif command == "membership.add":
        r = await client.post(
            base,
            json={"email": newcomer.email, "role": "viewer", "reason": "Synthetic"},
            headers=actor.headers,
        )
    elif command == "membership.change_role":
        r = await client.patch(
            f"{base}/{target.user_id}", json={"role": "viewer"}, headers=actor.headers
        )
    elif command == "membership.link_self_node":  # linking is covered in test_events.py
        r = await client.put(
            f"/api/v1/workspaces/{ws}/me/node", json={"node_id": None}, headers=actor.headers
        )
    else:
        assert command == "membership.remove"
        r = await client.delete(f"{base}/{target.user_id}", headers=actor.headers)

    if outcome == "allow":
        assert r.status_code in (200, 201, 204), r.text
    else:
        assert r.status_code == 403, r.text
        assert r.json()["type"] == "forbidden_action"
