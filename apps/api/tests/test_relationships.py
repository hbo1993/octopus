from __future__ import annotations

import asyncio
import uuid

import pytest
from httpx import AsyncClient

from octopus.modules.graph.rules import anchor_key
from tests.conftest import create_test_session
from tests.helpers import Env, OwnerDB, builtin_person, race_on_anchor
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


async def test_editor_creates_relationship(env: Env) -> None:
    person = await builtin_person(env.client, env.root, env.admin)  # key "person"
    a, b = await env.node(person["key"], "Ada"), await env.node(person["key"], "Bo")
    rt = await env.rel_type()
    r = await env.create(rt["key"], a["id"], b["id"])
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["type"]["key"] == "reports_to" and out["type"]["is_symmetric"] is False
    assert out["source"] == {"id": a["id"], "display_name": "Ada", "type_key": "person"}
    assert out["target"]["id"] == b["id"]
    assert out["label_from_source"] == "reports to" and out["label_from_target"] == "manages"
    assert out["lifecycle"] == "active" and out["version"] == 1
    assert out["claim"]["claim_type"] == "fact" and out["claim"]["origin"] == "manual"
    got = await env.client.get(f"{env.root}/relationships/{out['id']}", headers=env.viewer.cookies)
    assert got.status_code == 200 and got.json() == out


async def test_viewer_cannot_create(env: Env) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Ada"), await env.node(person["key"], "Bo")
    rt = await env.rel_type()
    r = await env.create(rt["key"], a["id"], b["id"], who="viewer")
    assert r.status_code == 403 and r.json()["type"] == "forbidden_action"


async def test_endpoint_rules_enforced(env: Env) -> None:
    person, org = await env.node_type("Person"), await env.node_type("Org")
    p, o = await env.node(person["key"], "Ada"), await env.node(org["key"], "Acme")
    rt = await env.rel_type(source_type_ids=[person["id"]], target_type_ids=[org["id"]])
    r = await env.create(rt["key"], o["id"], o["id"])
    assert r.status_code == 422 and r.json()["code"] == "endpoint_not_allowed"
    assert r.json()["errors"][0]["loc"] == ["body", "source_id"]
    r = await env.create(rt["key"], p["id"], p["id"])
    assert r.status_code == 422 and r.json()["code"] == "endpoint_not_allowed"
    assert r.json()["errors"][0]["loc"] == ["body", "target_id"]
    r = await env.create(rt["key"], o["id"], p["id"])  # both wrong; source reported first
    assert r.json()["errors"][0]["loc"] == ["body", "source_id"]
    assert (await env.create(rt["key"], p["id"], o["id"])).status_code == 201


async def test_any_endpoint_allows_all_types(env: Env) -> None:
    person, org = await env.node_type("Person"), await env.node_type("Org")
    p, o = await env.node(person["key"], "Ada"), await env.node(org["key"], "Acme")
    rt = await env.rel_type("Related")
    assert (await env.create(rt["key"], p["id"], o["id"])).status_code == 201
    assert (await env.create(rt["key"], o["id"], p["id"])).status_code == 201


async def test_self_loop_rule(env: Env) -> None:
    person = await env.node_type("Person")
    a = await env.node(person["key"], "Ada")
    no = await env.rel_type("No Loop")
    r = await env.create(no["key"], a["id"], a["id"])
    assert r.status_code == 422 and r.json()["code"] == "self_loop_not_allowed"
    yes = await env.rel_type("Loop", allow_self_loop=True)
    r = await env.create(yes["key"], a["id"], a["id"])
    assert r.status_code == 201
    rels = await env.node_rels(a["id"])
    assert len(rels) == 1 and rels[0]["other"]["id"] == a["id"]


async def test_symmetric_stored_once_and_reverse_is_duplicate(env: Env) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Ada"), await env.node(person["key"], "Bo")
    sym = await env.rel_type(
        "Peer",
        forward_label="peer of",
        inverse_label="peer of",
        is_symmetric=True,
        duplicate_policy="reject_overlapping",
    )
    lo, hi = sorted((a["id"], b["id"]))
    r = await env.create(sym["key"], hi, lo)
    assert r.status_code == 201
    assert r.json()["source"]["id"] == lo and r.json()["target"]["id"] == hi  # normalised
    first = r.json()
    for s, t in ((lo, hi), (hi, lo)):
        r = await env.create(sym["key"], s, t)
        assert r.status_code == 422 and r.json()["code"] == "duplicate_relationship"
        assert r.json()["conflicting_ids"] == [first["id"]]


async def test_duplicate_rejected_with_conflicting_ids(env: Env) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Ada"), await env.node(person["key"], "Bo")
    rt = await env.rel_type(duplicate_policy="reject_overlapping")
    first = (await env.create(rt["key"], a["id"], b["id"])).json()
    r = await env.create(rt["key"], a["id"], b["id"])
    assert r.status_code == 422 and r.json()["code"] == "duplicate_relationship"
    assert r.json()["conflicting_ids"] == [first["id"]]
    # the opposite direction of a directed type is a different relationship
    assert (await env.create(rt["key"], b["id"], a["id"])).status_code == 201
    # a different type between the same pair is allowed
    other = await env.rel_type("Mentors", duplicate_policy="reject_overlapping")
    assert (await env.create(other["key"], a["id"], b["id"])).status_code == 201
    # archived duplicates do not conflict; restoring one over an active one does
    archived = (await env.act(first, "archive")).json()
    again = await env.create(rt["key"], a["id"], b["id"])
    assert again.status_code == 201
    r = await env.act(archived, "restore")
    assert r.status_code == 422 and r.json()["code"] == "duplicate_relationship"
    assert r.json()["conflicting_ids"] == [again.json()["id"]]


async def test_concurrent_duplicate_creates_one_wins(env: Env, owner_db: OwnerDB) -> None:
    """Deterministic: the create waits on the pair's advisory lock while a duplicate commits."""
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Ada"), await env.node(person["key"], "Bo")
    rt = await env.rel_type(duplicate_policy="reject_overlapping")
    r, other = await race_on_anchor(
        owner_db,
        env.ws,
        env.admin.user_id,
        anchor_key(env.ws, rt["id"], "pair", a["id"], b["id"]),
        lambda: env.create(rt["key"], a["id"], b["id"]),
        {"rt": rt["id"], "s": a["id"], "t": b["id"]},
    )
    assert r.status_code == 422 and r.json()["code"] == "duplicate_relationship"
    assert r.json()["conflicting_ids"] == [str(other)]


async def test_archived_type_rejects_new_relationships(env: Env) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Ada"), await env.node(person["key"], "Bo")
    rt = await env.rel_type()
    assert (await env.create(rt["key"], a["id"], b["id"])).status_code == 201
    r = await env.client.post(
        f"{env.root}/relationship-types/{rt['id']}/archive",
        headers={**env.admin.headers, "If-Match": f'"{rt["version"]}"'},
    )
    assert r.status_code == 200, r.text
    r = await env.create(rt["key"], b["id"], a["id"])
    assert r.status_code == 422 and r.json()["code"] == "relationship_type_archived"
    assert len(await env.node_rels(a["id"])) == 1  # existing stays listed
    missing = await env.create("no_such_type", a["id"], b["id"])
    assert missing.status_code == 404


async def test_archived_node_hides_relationships(env: Env) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Ada"), await env.node(person["key"], "Bo")
    rt = await env.rel_type()
    rel = (await env.create(rt["key"], a["id"], b["id"])).json()
    nb = f"{env.root}/graph/neighbourhood"

    async def edge_count() -> int:
        r = await env.client.get(nb, params={"focus": a["id"]}, headers=env.admin.cookies)
        assert r.status_code == 200, r.text
        return len(r.json()["edges"])

    assert await edge_count() == 1
    r = await env.client.post(
        f"{env.root}/nodes/{b['id']}/archive", headers={**env.editor.headers, "If-Match": '"1"'}
    )
    assert r.status_code == 200
    assert await env.node_rels(a["id"]) == []
    assert await edge_count() == 0
    assert len(await env.node_rels(a["id"], include_archived=True)) == 1
    # M1.3: archiving the node cascaded to the relationship (same batch)
    got = await env.client.get(f"{env.root}/relationships/{rel['id']}", headers=env.admin.cookies)
    assert got.json()["lifecycle"] == "archived"
    # new relationships to an archived node, and restoring the relationship, are refused
    assert (await env.create(rt["key"], a["id"], b["id"])).json()["code"] == "node_archived"
    r = await env.act(got.json(), "restore")
    assert r.status_code == 422 and r.json()["code"] == "node_archived"
    r = await env.client.post(
        f"{env.root}/nodes/{b['id']}/restore", headers={**env.editor.headers, "If-Match": '"2"'}
    )
    assert r.status_code == 200
    assert [x["id"] for x in await env.node_rels(a["id"])] == [rel["id"]]  # back with its node
    assert len(await env.node_rels(a["id"])) == 1
    assert await edge_count() == 1


async def test_archive_restore_relationship_with_if_match(env: Env) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Ada"), await env.node(person["key"], "Bo")
    rt = await env.rel_type()
    rel = (await env.create(rt["key"], a["id"], b["id"])).json()
    stale = await env.act(rel, "archive", version=5)
    assert stale.status_code == 409 and stale.json()["type"] == "version_conflict"
    no_header = await env.client.post(
        f"{env.root}/relationships/{rel['id']}/archive", headers=env.editor.headers
    )
    assert no_header.status_code == 422
    r = await env.act(rel, "archive")
    assert r.status_code == 200 and r.json()["lifecycle"] == "archived" and r.json()["version"] == 2
    assert (await env.act(r.json(), "archive")).json()["code"] == "relationship_archived"
    assert await env.node_rels(a["id"]) == []
    assert len(await env.node_rels(a["id"], include_archived=True)) == 1
    assert (await env.act(r.json(), "restore", version=1)).status_code == 409
    r = await env.act(r.json(), "restore")
    assert r.status_code == 200 and r.json()["lifecycle"] == "active" and r.json()["version"] == 3
    assert (await env.act(r.json(), "restore")).json()["code"] == "relationship_not_archived"


async def test_node_relationships_labels_from_each_side(env: Env) -> None:
    person = await env.node_type("Person")
    org = await env.node_type("Org")
    a, b = await env.node(person["key"], "Ada"), await env.node(person["key"], "Bo")
    o = await env.node(org["key"], "Acme")
    rt = await env.rel_type()
    sym = await env.rel_type(
        "Peer", forward_label="peer of", inverse_label="peer of", is_symmetric=True
    )
    await env.create(rt["key"], a["id"], b["id"])
    await env.create(sym["key"], a["id"], o["id"])
    on_a = await env.node_rels(a["id"])
    assert [(x["label"], x["direction"], x["other"]["display_name"]) for x in on_a] == [
        ("peer of", "symmetric", "Acme"),
        ("reports to", "outgoing", "Bo"),
    ]
    assert on_a[0]["other"]["type"]["key"] == "org" and "color" in on_a[0]["other"]["type"]
    assert on_a[1]["relationship_type"]["key"] == "reports_to"
    on_b = await env.node_rels(b["id"])
    assert [(x["label"], x["direction"]) for x in on_b] == [("manages", "incoming")]
    on_o = await env.node_rels(o["id"])
    assert [(x["label"], x["direction"]) for x in on_o] == [("peer of", "symmetric")]
    r = await env.client.get(
        f"{env.root}/nodes/{uuid.uuid4()}/relationships", headers=env.admin.cookies
    )
    assert r.status_code == 404


async def test_foreign_ids_not_found(client: AsyncClient, env: Env) -> None:
    other_admin = await create_test_session("other@synthetic.test")
    ws_b = await create_ws(client, other_admin)
    r = await client.post(
        f"/api/v1/workspaces/{ws_b}/node-types",
        json={"label": "Person"},
        headers=other_admin.headers,
    )
    r = await client.post(
        f"/api/v1/workspaces/{ws_b}/nodes",
        json={"node_type_key": r.json()["key"], "display_name": "Foreign"},
        headers=other_admin.headers,
    )
    foreign = r.json()["id"]
    person = await env.node_type("Person")
    mine = await env.node(person["key"], "Ada")
    rt = await env.rel_type()
    to_foreign = await env.create(rt["key"], mine["id"], foreign)
    from_foreign = await env.create(rt["key"], foreign, mine["id"])
    to_missing = await env.create(rt["key"], mine["id"], str(uuid.uuid4()))
    assert to_foreign.status_code == from_foreign.status_code == to_missing.status_code == 404
    assert to_foreign.json() == from_foreign.json() == to_missing.json()
    for path in (f"/nodes/{foreign}/relationships", f"/graph/neighbourhood?focus={foreign}"):
        r = await client.get(f"{env.root}{path}", headers=env.admin.cookies)
        assert r.status_code == 404 and r.json() == to_missing.json()


async def test_non_member_404_on_relationship_routes(client: AsyncClient, env: Env) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Ada"), await env.node(person["key"], "Bo")
    rt = await env.rel_type()
    rel = (await env.create(rt["key"], a["id"], b["id"])).json()
    outsider = await create_test_session("outsider@synthetic.test")
    h = {**outsider.headers, "If-Match": '"1"'}
    body = {"relationship_type_key": rt["key"], "source_id": a["id"], "target_id": b["id"]}
    calls = [
        client.get(f"{env.root}/relationships/{rel['id']}", headers=h),
        client.post(f"{env.root}/relationships", json=body, headers=h),
        client.post(f"{env.root}/relationships/{rel['id']}/archive", headers=h),
        client.post(f"{env.root}/relationships/{rel['id']}/restore", headers=h),
        client.get(f"{env.root}/nodes/{a['id']}/relationships", headers=h),
        client.get(f"{env.root}/graph/neighbourhood", params={"focus": a["id"]}, headers=h),
    ]
    results = await asyncio.gather(*calls)
    assert {r.status_code for r in results} == {404}
    assert len({r.text for r in results}) == 1


async def test_audit_keys_only(env: Env, owner_db: OwnerDB) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Secret Name"), await env.node(person["key"], "Bo")
    rt = await env.rel_type()
    rel = (await env.create(rt["key"], a["id"], b["id"])).json()
    await env.act(rel, "archive")
    rows = await owner_db.fetch(
        "SELECT command, target_ids, field_keys FROM audit_event "
        "WHERE command LIKE 'graph.%_relationship' ORDER BY occurred_at, id",
        workspace_id=uuid.UUID(env.ws),
    )
    assert [r["command"] for r in rows] == [
        "graph.create_relationship",
        "graph.archive_relationship",
    ]
    assert [list(r["field_keys"]) for r in rows] == [[], ["lifecycle"]]
    assert all([str(t) for t in r["target_ids"]] == [rel["id"]] for r in rows)


async def test_restore_rejected_when_type_archived(env: Env) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Ada"), await env.node(person["key"], "Bo")
    rt = await env.rel_type()
    rel = (await env.create(rt["key"], a["id"], b["id"])).json()
    archived = (await env.act(rel, "archive")).json()
    r = await env.client.post(
        f"{env.root}/relationship-types/{rt['id']}/archive",
        headers={**env.admin.headers, "If-Match": f'"{rt["version"]}"'},
    )
    assert r.status_code == 200, r.text
    r = await env.act(archived, "restore")
    assert r.status_code == 422 and r.json()["code"] == "relationship_type_archived"
