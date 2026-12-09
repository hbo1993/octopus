"""M1.3 G01: archive cascade, restore by batch, impact preview and delete with fingerprint."""

from __future__ import annotations

import asyncio
import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from pydantic import ValidationError
from sqlalchemy import text

from octopus.modules.commands.policy import POLICY, Policy
from octopus.modules.graph.commands import DeleteNode
from tests.conftest import create_test_session
from tests.helpers import OwnerDB
from tests.test_relationships import Env
from tests.test_workspaces import create_ws


@pytest.fixture
async def env(client: AsyncClient) -> Env:
    admin = await create_test_session("admin@synthetic.test")
    editor = await create_test_session("editor@synthetic.test")
    viewer = await create_test_session("viewer@synthetic.test")
    ws = await create_ws(client, admin)
    for user, role in ((editor, "editor"), (viewer, "viewer")):
        r = await client.post(
            f"/api/v1/workspaces/{ws}/members",
            json={"email": user.email, "role": role, "reason": "Synthetic setup"},
            headers=admin.headers,
        )
        assert r.status_code == 201, r.text
    return Env(client, admin, editor, viewer, ws)


async def _graph(env: Env, *names: str) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    person = await env.node_type("Person")
    rt = await env.rel_type()
    nodes = {n: await env.node(person["key"], f"Synthetic {n}") for n in names}
    return rt, nodes


async def _link(env: Env, rt: dict[str, Any], src: dict[str, Any], tgt: dict[str, Any]) -> Any:
    r = await env.create(rt["key"], src["id"], tgt["id"])
    assert r.status_code == 201, r.text
    return r.json()


async def _node(env: Env, node_id: str) -> dict[str, Any]:
    r = await env.client.get(f"{env.root}/nodes/{node_id}", headers=env.admin.cookies)
    assert r.status_code == 200, r.text
    return r.json()


async def _rel(env: Env, rel_id: str) -> dict[str, Any]:
    r = await env.client.get(f"{env.root}/relationships/{rel_id}", headers=env.admin.cookies)
    assert r.status_code == 200, r.text
    return r.json()


async def _node_action(env: Env, node_id: str, action: str) -> dict[str, Any]:
    node = await _node(env, node_id)
    r = await env.client.post(
        f"{env.root}/nodes/{node_id}/{action}",
        headers={**env.editor.headers, "If-Match": f'"{node["version"]}"'},
    )
    assert r.status_code == 200, r.text
    return r.json()


async def _impact(env: Env, node_id: str) -> dict[str, Any]:
    r = await env.client.get(f"{env.root}/nodes/{node_id}/impact", headers=env.viewer.cookies)
    assert r.status_code == 200, r.text
    return r.json()


async def _delete(env: Env, node_id: str, version: int, body: dict[str, Any] | None = None) -> Any:
    return await env.client.post(
        f"{env.root}/nodes/{node_id}/delete",
        json=body if body is not None else {},
        headers={**env.editor.headers, "If-Match": f'"{version}"'},
    )


async def _audit(owner_db: OwnerDB, ws: str, command: str) -> list[dict[str, Any]]:
    return await owner_db.fetch(
        "SELECT target_ids, field_keys FROM audit_event WHERE command = :c "
        "ORDER BY occurred_at, id",
        {"c": command},
        workspace_id=uuid.UUID(ws),
    )


async def test_archive_cascades_to_active_relationships(env: Env, owner_db: OwnerDB) -> None:
    rt, n = await _graph(env, "A", "B", "C", "D")
    ab = await _link(env, rt, n["A"], n["B"])
    ac = await _link(env, rt, n["C"], n["A"])  # incoming counts too
    bd = await _link(env, rt, n["B"], n["D"])

    out = await _node_action(env, n["A"]["id"], "archive")
    assert out["lifecycle"] == "archived"
    assert (await _rel(env, ab["id"]))["lifecycle"] == "archived"
    assert (await _rel(env, ac["id"]))["lifecycle"] == "archived"
    assert (await _rel(env, ab["id"]))["version"] == ab["version"] + 1
    assert (await _rel(env, bd["id"]))["lifecycle"] == "active"

    [row] = await _audit(owner_db, env.ws, "graph.archive_node")
    assert {str(t) for t in row["target_ids"]} >= {n["A"]["id"], ab["id"], ac["id"]}
    assert bd["id"] not in {str(t) for t in row["target_ids"]}
    assert list(row["field_keys"]) == ["lifecycle"]

    assert [r["id"] for r in await env.node_rels(n["B"]["id"])] == [bd["id"]]
    listed = {r["id"] for r in await env.node_rels(n["B"]["id"], include_archived="true")}
    assert listed == {ab["id"], bd["id"]}


async def test_restore_brings_back_only_its_batch(env: Env, owner_db: OwnerDB) -> None:
    rt, n = await _graph(env, "A", "B", "C")
    ab = await _link(env, rt, n["A"], n["B"])
    ac = await _link(env, rt, n["A"], n["C"])
    assert (await env.act(ac, "archive")).status_code == 200

    await _node_action(env, n["A"]["id"], "archive")
    out = await _node_action(env, n["A"]["id"], "restore")
    assert out["lifecycle"] == "active"
    assert (await _rel(env, ab["id"]))["lifecycle"] == "active"
    assert (await _rel(env, ac["id"]))["lifecycle"] == "archived"

    [row] = await _audit(owner_db, env.ws, "graph.restore_node")
    assert {str(t) for t in row["target_ids"]} == {n["A"]["id"], ab["id"]}
    assert list(row["field_keys"]) == ["lifecycle"]
    batches = await owner_db.fetch(
        "SELECT archive_batch_id FROM relationship WHERE id = :i UNION ALL "
        "SELECT archive_batch_id FROM node WHERE id = :n",
        {"i": ab["id"], "n": n["A"]["id"]},
        workspace_id=uuid.UUID(env.ws),
    )
    assert [b["archive_batch_id"] for b in batches] == [None, None]


@pytest.mark.parametrize("order", [("A", "B"), ("B", "A")])
async def test_restore_reassigns_relationship_to_archived_neighbours_batch(
    env: Env, order: tuple[str, str]
) -> None:
    rt, n = await _graph(env, "A", "B")
    ab = await _link(env, rt, n["A"], n["B"])
    await _node_action(env, n["A"]["id"], "archive")
    await _node_action(env, n["B"]["id"], "archive")

    first, second = order
    await _node_action(env, n[first]["id"], "restore")
    assert (await _rel(env, ab["id"]))["lifecycle"] == "archived"  # never orphaned
    await _node_action(env, n[second]["id"], "restore")
    assert (await _rel(env, ab["id"]))["lifecycle"] == "active"


async def test_restore_gives_archived_neighbour_without_batch_a_fresh_batch(
    env: Env, owner_db: OwnerDB
) -> None:
    """A relationship never moves to a NULL batch: it would then never come back."""
    rt, n = await _graph(env, "A", "B")
    ab = await _link(env, rt, n["A"], n["B"])
    await _node_action(env, n["A"]["id"], "archive")
    await _node_action(env, n["B"]["id"], "archive")
    ws = uuid.UUID(env.ws)
    async with owner_db.connect(ws, env.admin.user_id) as conn:  # an archived node with no batch
        await conn.execute(
            text("UPDATE node SET archive_batch_id = NULL WHERE id = :n"), {"n": n["B"]["id"]}
        )
    b_before = await _node(env, n["B"]["id"])

    await _node_action(env, n["A"]["id"], "restore")
    assert (await _rel(env, ab["id"]))["lifecycle"] == "archived"
    [b_row] = await owner_db.fetch(
        "SELECT archive_batch_id FROM node WHERE id = :n", {"n": n["B"]["id"]}, workspace_id=ws
    )
    [ab_row] = await owner_db.fetch(
        "SELECT archive_batch_id FROM relationship WHERE id = :r", {"r": ab["id"]}, workspace_id=ws
    )
    assert b_row["archive_batch_id"] is not None
    assert ab_row["archive_batch_id"] == b_row["archive_batch_id"]
    assert (await _node(env, n["B"]["id"]))["version"] == b_before["version"]  # bookkeeping only

    await _node_action(env, n["B"]["id"], "restore")
    assert (await _rel(env, ab["id"]))["lifecycle"] == "active"


async def test_restore_with_archived_relationship_type_restores_relationship(env: Env) -> None:
    rt, n = await _graph(env, "A", "B")
    ab = await _link(env, rt, n["A"], n["B"])
    await _node_action(env, n["A"]["id"], "archive")
    r = await env.client.post(
        f"{env.root}/relationship-types/{rt['id']}/archive",
        headers={**env.admin.headers, "If-Match": f'"{rt["version"]}"'},
    )
    assert r.status_code == 200, r.text
    await _node_action(env, n["A"]["id"], "restore")
    assert (await _rel(env, ab["id"]))["lifecycle"] == "active"


async def test_impact_lists_incident_relationships_and_fingerprint(env: Env) -> None:
    rt, n = await _graph(env, "A", "B", "C", "D", "E")
    await _link(env, rt, n["A"], n["B"])
    await _link(env, rt, n["C"], n["A"])
    ad = await _link(env, rt, n["A"], n["D"])
    assert (await env.act(ad, "archive")).status_code == 200

    impact = await _impact(env, n["A"]["id"])
    assert impact["node_id"] == n["A"]["id"]
    assert impact["version"] == n["A"]["version"]
    assert impact["relationship_count"] == 3
    assert impact["active_relationship_count"] == 2
    assert impact["evidence_count"] == 0
    assert len(impact["relationships"]) == 3
    assert {r["lifecycle"] for r in impact["relationships"]} == {"active", "archived"}
    assert {r["other"]["display_name"] for r in impact["relationships"]} == {
        "Synthetic B",
        "Synthetic C",
        "Synthetic D",
    }
    assert len(impact["fingerprint"]) == 64
    assert (await _impact(env, n["A"]["id"]))["fingerprint"] == impact["fingerprint"]

    await _link(env, rt, n["E"], n["A"])
    assert (await _impact(env, n["A"]["id"]))["fingerprint"] != impact["fingerprint"]


async def test_delete_requires_preview(env: Env) -> None:
    _, n = await _graph(env, "A")
    for body in ({}, {"confirm_fingerprint": None}):
        r = await _delete(env, n["A"]["id"], 1, body)
        assert r.status_code == 409, r.text
        assert r.json()["type"] == "confirmation_required"
        assert r.json()["code"] == "preview_required"
    r = await env.client.post(
        f"{env.root}/nodes/{n['A']['id']}/delete",
        headers={**env.editor.headers, "If-Match": '"1"'},
    )
    assert r.status_code == 409 and r.json()["code"] == "preview_required"
    await _node(env, n["A"]["id"])


async def test_delete_with_stale_fingerprint_deletes_nothing(env: Env) -> None:
    rt, n = await _graph(env, "A", "B", "C")
    ab = await _link(env, rt, n["A"], n["B"])
    impact = await _impact(env, n["A"]["id"])
    ac = await _link(env, rt, n["A"], n["C"])  # created after the preview

    r = await _delete(env, n["A"]["id"], 1, {"confirm_fingerprint": impact["fingerprint"]})
    assert r.status_code == 409, r.text
    assert r.json()["type"] == "confirmation_required"
    assert r.json()["code"] == "preview_stale"
    await _node(env, n["A"]["id"])
    await _rel(env, ab["id"])
    await _rel(env, ac["id"])


async def test_delete_removes_node_values_and_relationships(env: Env, owner_db: OwnerDB) -> None:
    person = await env.node_type("Person")
    r = await env.client.post(
        f"{env.root}/node-types/{person['id']}/properties",
        json={"label": "Nickname", "datatype": "short_text"},
        headers=env.admin.headers,
    )
    assert r.status_code == 201, r.text
    rt = await env.rel_type()
    r = await env.client.post(
        f"{env.root}/nodes",
        json={
            "node_type_key": person["key"],
            "display_name": "Synthetic Secret Name",
            "properties": {"nickname": {"state": "value", "value": "Synthetic Nick"}},
        },
        headers=env.editor.headers,
    )
    assert r.status_code == 201, r.text
    a = r.json()
    b = await env.node(person["key"], "Synthetic B")
    c = await env.node(person["key"], "Synthetic C")
    ab, ca = await _link(env, rt, a, b), await _link(env, rt, c, a)
    assert (await env.act(ca, "archive")).status_code == 200

    impact = await _impact(env, a["id"])
    preview_ids = sorted(rel["id"] for rel in impact["relationships"])
    r = await _delete(env, a["id"], a["version"], {"confirm_fingerprint": impact["fingerprint"]})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["id"] == a["id"]
    assert sorted(out["deleted_relationship_ids"]) == preview_ids == sorted([ab["id"], ca["id"]])

    for path in (f"/nodes/{a['id']}", f"/relationships/{ab['id']}", f"/relationships/{ca['id']}"):
        got = await env.client.get(f"{env.root}{path}", headers=env.admin.cookies)
        assert got.status_code == 404, path
    ws = uuid.UUID(env.ws)
    values = await owner_db.fetch(
        "SELECT id FROM property_value WHERE node_id = :n", {"n": a["id"]}, workspace_id=ws
    )
    assert values == []
    await _node(env, b["id"])  # neighbours survive

    [row] = await _audit(owner_db, env.ws, "graph.delete_node")
    assert str(row["target_ids"][0]) == a["id"]
    assert {str(t) for t in row["target_ids"]} == {a["id"], ab["id"], ca["id"]}
    assert list(row["field_keys"]) == []
    dump = await owner_db.fetch("SELECT a::text AS t FROM audit_event a", workspace_id=ws)
    assert all("Secret" not in d["t"] and "Nick" not in d["t"] for d in dump)


async def test_delete_archived_node_allowed(env: Env) -> None:
    rt, n = await _graph(env, "A", "B")
    ab = await _link(env, rt, n["A"], n["B"])
    archived = await _node_action(env, n["A"]["id"], "archive")
    impact = await _impact(env, n["A"]["id"])
    assert impact["active_relationship_count"] == 0 and impact["relationship_count"] == 1
    r = await _delete(
        env, n["A"]["id"], archived["version"], {"confirm_fingerprint": impact["fingerprint"]}
    )
    assert r.status_code == 200, r.text
    assert r.json()["deleted_relationship_ids"] == [ab["id"]]


async def test_delete_node_with_self_loop(env: Env, owner_db: OwnerDB) -> None:
    person = await env.node_type("Person")
    rt = await env.rel_type("Mentors", allow_self_loop=True)
    a = await env.node(person["key"], "Synthetic Loop")
    b = await env.node(person["key"], "Synthetic Other")
    loop, ab = await _link(env, rt, a, a), await _link(env, rt, a, b)

    impact = await _impact(env, a["id"])
    assert impact["relationship_count"] == 2  # the self-loop is listed once
    assert sorted(rel["id"] for rel in impact["relationships"]) == sorted([loop["id"], ab["id"]])
    r = await _delete(env, a["id"], a["version"], {"confirm_fingerprint": impact["fingerprint"]})
    assert r.status_code == 200, r.text
    assert sorted(r.json()["deleted_relationship_ids"]) == sorted([loop["id"], ab["id"]])
    got = await env.client.get(f"{env.root}/relationships/{loop['id']}", headers=env.admin.cookies)
    assert got.status_code == 404
    [row] = await _audit(owner_db, env.ws, "graph.delete_node")
    assert sorted(str(t) for t in row["target_ids"]) == sorted([a["id"], loop["id"], ab["id"]])
    await _node(env, b["id"])


async def test_delete_version_conflict(env: Env) -> None:
    _, n = await _graph(env, "A")
    impact = await _impact(env, n["A"]["id"])
    r = await _delete(env, n["A"]["id"], 7, {"confirm_fingerprint": impact["fingerprint"]})
    assert r.status_code == 409, r.text
    assert r.json()["type"] == "version_conflict"
    await _node(env, n["A"]["id"])


async def test_delete_viewer_forbidden(env: Env) -> None:
    _, n = await _graph(env, "A")
    impact = await _impact(env, n["A"]["id"])
    r = await env.client.post(
        f"{env.root}/nodes/{n['A']['id']}/delete",
        json={"confirm_fingerprint": impact["fingerprint"]},
        headers={**env.viewer.headers, "If-Match": '"1"'},
    )
    assert r.status_code == 403 and r.json()["type"] == "forbidden_action"
    await _node(env, n["A"]["id"])


async def test_impact_and_delete_foreign_node_404(env: Env, client: AsyncClient) -> None:
    other = await create_test_session("other@synthetic.test")
    ws_b = await create_ws(client, other)
    root_b = f"/api/v1/workspaces/{ws_b}"
    r = await client.post(f"{root_b}/node-types", json={"label": "Person"}, headers=other.headers)
    nt = r.json()
    foreign = (
        await client.post(
            f"{root_b}/nodes",
            json={"node_type_key": nt["key"], "display_name": "Foreign A"},
            headers=other.headers,
        )
    ).json()
    fp = (await client.get(f"{root_b}/nodes/{foreign['id']}/impact", headers=other.cookies)).json()[
        "fingerprint"
    ]

    r = await env.client.get(f"{env.root}/nodes/{foreign['id']}/impact", headers=env.admin.cookies)
    assert r.status_code == 404 and r.json()["type"] == "not_found"
    missing = await env.client.get(
        f"{env.root}/nodes/{uuid.uuid4()}/impact", headers=env.admin.cookies
    )
    assert missing.status_code == 404 and missing.json() == r.json()
    r = await _delete(env, foreign["id"], 1, {"confirm_fingerprint": fp})
    assert r.status_code == 404 and r.json()["type"] == "not_found"
    r = await client.get(f"{root_b}/nodes/{foreign['id']}", headers=other.cookies)
    assert r.status_code == 200


async def test_delete_rejects_bad_fingerprint_input(env: Env) -> None:
    _, n = await _graph(env, "A")
    for bad in ({"confirm_fingerprint": "x" * 65}, {"confirm_fingerprint": "a\u0000b"}, {"x": 1}):
        r = await _delete(env, n["A"]["id"], 1, bad)
        assert r.status_code == 422, (bad, r.text)
    await _node(env, n["A"]["id"])


async def test_delete_racing_relationship_create_never_deletes_unseen(env: Env) -> None:
    rt, n = await _graph(env, "A", "B")
    for _ in range(5):
        impact = await _impact(env, n["A"]["id"])
        deleted, created = await asyncio.gather(
            _delete(
                env, n["A"]["id"], impact["version"], {"confirm_fingerprint": impact["fingerprint"]}
            ),
            env.create(rt["key"], n["A"]["id"], n["B"]["id"]),
        )
        # Serialized by the node row lock: either the delete wins (the create sees no node) or
        # the create wins (the preview is stale and nothing is deleted). Never both.
        assert {deleted.status_code, created.status_code} in ({200, 404}, {409, 201}), (
            deleted.text,
            created.text,
        )
        if deleted.status_code == 200:
            assert deleted.json()["deleted_relationship_ids"] == []
            return
        assert deleted.json()["code"] == "preview_stale"
        rel = created.json()
        assert (await env.act(rel, "archive")).status_code == 200
        r = await env.client.get(
            f"{env.root}/nodes/{n['A']['id']}/impact", headers=env.admin.cookies
        )
        fp = r.json()["fingerprint"]
        r = await _delete(env, n["A"]["id"], r.json()["version"], {"confirm_fingerprint": fp})
        assert r.status_code == 200 and r.json()["deleted_relationship_ids"] == [rel["id"]]
        n["A"] = await env.node(n["B"]["type"]["key"], "Synthetic A")


def test_delete_command_validates_fingerprint_shape() -> None:
    for bad in ("é" * 64, "A" * 64, "a" * 63):
        with pytest.raises(ValidationError):
            DeleteNode(node_id=uuid.uuid4(), expected_version=1, confirm_fingerprint=bad)


def test_delete_node_policy_row() -> None:
    assert POLICY["graph.delete_node"] == Policy("editor", "confirmation", "share")
