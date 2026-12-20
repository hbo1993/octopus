from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB, group_category
from tests.test_workspaces import create_ws


class Env:
    def __init__(
        self, client: AsyncClient, admin: SignedInUser, ws: str, owner_db: OwnerDB
    ) -> None:
        self.client, self.admin, self.ws, self.owner_db = client, admin, ws, owner_db
        self.root = f"/api/v1/workspaces/{ws}"
        self.person: dict[str, Any] = {}
        self.types: dict[str, dict[str, Any]] = {}

    async def post(self, path: str, body: Any = None, version: int | None = None) -> Any:
        h = dict(self.admin.headers)
        if version is not None:
            h["If-Match"] = f'"{version}"'
        return await self.client.post(f"{self.root}{path}", json=body, headers=h)

    async def node(self, name: str, *groups: str) -> str:
        r = await self.post(
            "/nodes",
            {"node_type_key": self.person["key"], "display_name": name, "groups": list(groups)},
        )
        assert r.status_code == 201, r.text
        return r.json()["id"]

    async def rel_type(self, label: str) -> dict[str, Any]:
        r = await self.post(
            "/relationship-types",
            {"label": label, "forward_label": f"{label} to", "inverse_label": f"{label} from"},
        )
        assert r.status_code == 201, r.text
        self.types[label] = r.json()
        return r.json()

    async def link(self, type_key: str, s: str, t: str) -> str:
        r = await self.post(
            "/relationships", {"relationship_type_key": type_key, "source_id": s, "target_id": t}
        )
        assert r.status_code == 201, r.text
        return r.json()["id"]

    async def bulk(self, rt_id: str, source: str, count: int, prefix: str) -> list[uuid.UUID]:
        """Insert ``count`` neighbours of ``source`` directly (owner connection, synthetic)."""
        ws, user = uuid.UUID(self.ws), self.admin.user_id
        async with self.owner_db.connect(ws, user) as conn:
            ids = [
                r[0]
                for r in (
                    await conn.execute(
                        text(
                            "INSERT INTO node (workspace_id, node_type_id, display_name, "
                            "is_draft, created_by, updated_by, asserted_by) "
                            "SELECT :ws, :nt, :p || g, false, :u, :u, :u "
                            "FROM generate_series(1, :n) g RETURNING id"
                        ),
                        {"ws": ws, "nt": self.person["id"], "p": prefix, "n": count, "u": user},
                    )
                ).all()
            ]
            await conn.execute(
                text(
                    "INSERT INTO relationship (workspace_id, relationship_type_id, source_id, "
                    "target_id, created_by, updated_by, asserted_by) "
                    "SELECT :ws, :rt, :src, x, :u, :u, :u FROM unnest(CAST(:ids AS uuid[])) x"
                ),
                {"ws": ws, "rt": uuid.UUID(rt_id), "src": uuid.UUID(source), "ids": ids, "u": user},
            )
        return ids

    async def nb(self, focus: str, who: SignedInUser | None = None, **params: Any) -> Any:
        return await self.client.get(
            f"{self.root}/graph/neighbourhood",
            params={"focus": focus, **params},
            headers=(who or self.admin).cookies,
        )


@pytest.fixture
async def env(client: AsyncClient, owner_db: OwnerDB) -> Env:
    admin = await create_test_session("admin@synthetic.test")
    e = Env(client, admin, await create_ws(client, admin), owner_db)
    r = await e.post("/node-types", {"label": "Person"})
    e.person = r.json()
    return e


def ids(body: dict[str, Any]) -> set[str]:
    return {n["id"] for n in body["nodes"]}


async def test_depth_1_and_2(env: Env) -> None:
    rt = await env.rel_type("Knows")
    a, b, c, d = [await env.node(n) for n in ("A", "B", "C", "D")]
    await env.link(rt["key"], a, b)
    await env.link(rt["key"], c, b)  # incoming to b
    await env.link(rt["key"], c, d)
    r = await env.nb(a)  # default depth 1
    body = r.json()
    assert r.status_code == 200 and body["focus_id"] == a
    assert ids(body) == {a, b} and body["truncated"] is False and body["total_nodes"] == 2
    by_id = {n["id"]: n for n in body["nodes"]}
    assert by_id[a]["depth"] == 0 and by_id[b]["depth"] == 1
    assert by_id[b]["expandable"] is True  # has a neighbour (c) beyond the frontier
    assert by_id[a]["expandable"] is False
    assert by_id[a]["type"]["key"] == "person" and "color" in by_id[a]["type"]
    edge = body["edges"][0]
    assert (edge["source_id"], edge["target_id"], edge["type_key"]) == (a, b, "knows")
    assert (edge["label"], edge["inverse_label"], edge["is_symmetric"]) == (
        "Knows to",
        "Knows from",
        False,
    )
    body = (await env.nb(a, depth=2)).json()
    assert ids(body) == {a, b, c}  # d is at depth 3
    assert {n["id"]: n["depth"] for n in body["nodes"]}[c] == 2
    assert len(body["edges"]) == 2
    assert (await env.nb(a, depth=3)).status_code == 422
    assert (await env.nb(a, limit=0)).status_code == 422


async def test_type_filter(env: Env) -> None:
    knows, works = await env.rel_type("Knows"), await env.rel_type("Works")
    a, b, c = [await env.node(n) for n in ("A", "B", "C")]
    await env.link(knows["key"], a, b)
    await env.link(works["key"], a, c)
    assert ids((await env.nb(a, types="knows")).json()) == {a, b}
    assert ids((await env.nb(a, types="knows,works")).json()) == {a, b, c}
    r = await env.nb(a, types="knows,nonexistent")  # unknown is not zero
    assert r.status_code == 422 and r.json()["type"] == "validation_failed"
    assert r.json()["code"] == "unknown_relationship_type"
    assert r.json()["errors"][0]["loc"] == ["query", "types"]
    r = await env.nb(a, types=",".join(f"k{i}" for i in range(51)))
    assert r.status_code == 422 and r.json()["code"] == "too_many_filters"
    assert r.json()["errors"][0]["loc"] == ["query", "types"]
    body = (await env.nb(a, types="works")).json()
    assert [e["type_key"] for e in body["edges"]] == ["works"]


async def test_graph_secondary_display_property_is_scoped_and_optional(env: Env) -> None:
    type_path = f"/node-types/{env.person['id']}"
    prop = await env.post(
        f"{type_path}/properties", {"label": "Function", "datatype": "short_text"}
    )
    assert prop.status_code == 201, prop.text
    assert prop.json()["key"] == "function"
    created = await env.post(
        "/nodes",
        {
            "node_type_key": "person",
            "display_name": "Demo Engineer",
            "properties": {"function": {"state": "value", "value": "Delivery Lead"}},
        },
    )
    assert created.status_code == 201, created.text
    entity = created.json()["id"]
    without_value = await env.node("Demo Analyst")
    rt = await env.rel_type("Knows")
    await env.link(rt["key"], entity, without_value)

    types = await env.client.get(f"{env.root}/node-types", headers=env.admin.cookies)
    version = next(row["version"] for row in types.json() if row["id"] == env.person["id"])

    async def set_secondary(prop_id: str | None, version: int):
        return await env.client.patch(
            f"{env.root}{type_path}",
            headers={**env.admin.headers, "If-Match": f'"{version}"'},
            json={"secondary_display_property_id": prop_id},
        )

    invalid = await set_secondary(str(uuid.uuid4()), version)
    assert invalid.status_code == 422
    configured = await set_secondary(prop.json()["id"], version)
    assert configured.status_code == 200, configured.text
    graph = (await env.nb(entity)).json()
    titles = {node["id"]: node["secondary_display"] for node in graph["nodes"]}
    assert titles == {
        entity: {"property_id": prop.json()["id"], "value": "Delivery Lead"},
        without_value: None,
    }
    cleared = await set_secondary(None, configured.json()["version"])
    assert cleared.status_code == 200, cleared.text
    assert all(node["secondary_display"] is None for node in (await env.nb(entity)).json()["nodes"])


async def test_medpicc_stakeholder_edges_follow_the_opportunity_assignments(env: Env) -> None:
    kind = await env.post("/node-types", {"label": "Opportunity"})
    assert kind.status_code == 201, kind.text
    one, two = [
        (await env.post("/nodes", {"node_type_key": "opportunity", "display_name": name})).json()[
            "id"
        ]
        for name in ("First opportunity", "Second opportunity")
    ]
    person, other = [await env.node(name) for name in ("Demo Champion A", "Demo Champion B")]
    path = f"/opportunities/{one}/medpicc/{person}"
    body = {"tags": ["champion", "economic_buyer"], "expected_version": 0}
    first = await env.client.patch(env.root + path, json=body, headers=env.admin.headers)
    assert first.status_code == 200, first.text
    assert first.json() == {"tags": body["tags"], "version": 1}
    stale = await env.client.patch(env.root + path, json=body, headers=env.admin.headers)
    assert stale.status_code == 409
    second = await env.client.patch(
        f"{env.root}/opportunities/{two}/medpicc/{other}", json=body, headers=env.admin.headers
    )
    assert second.status_code == 200, second.text
    graph = (await env.nb(one, opportunity_id=one)).json()
    assert ids(graph) == {one, person}
    assert graph["medpicc"] == {person: first.json()}
    assert {
        (item["source_id"], item["target_id"], item["stakeholder_role"]) for item in graph["edges"]
    } == {(one, person, "champion"), (one, person, "economic_buyer")}
    merged = await env.client.get(
        f"{env.root}/graph/edges", params={"ids": f"{one},{person}"}, headers=env.admin.cookies
    )
    assert merged.status_code == 200, merged.text
    assert merged.json()["edges"] == graph["edges"]
    filtered = await env.nb(person, types="medpicc:champion")
    assert filtered.status_code == 200, filtered.text
    assert ids(filtered.json()) == {one, person}
    assert [item["stakeholder_role"] for item in filtered.json()["edges"]] == ["champion"]
    assert (await env.nb(two, opportunity_id=two)).json()["medpicc"] == {other: second.json()}
    assert (await env.nb(one)).json()["medpicc"] == {}
    connected = await env.node("Untagged contact")
    isolated = await env.node("Isolated untagged contact")
    relationship = await env.rel_type("Coordinates")
    edge = await env.link(relationship["key"], two, connected)
    extra = await env.client.patch(
        f"{env.root}/opportunities/{two}/medpicc/{person}",
        json={"tags": ["champion", "competition"], "expected_version": 0},
        headers=env.admin.headers,
    )
    assert extra.status_code == 200, extra.text
    overview = await env.nb(one, medpicc_overview=True)
    assert overview.status_code == 200, overview.text
    summary = overview.json()
    assert ids(summary) == {one, two, person, other, connected, isolated}
    assert set(summary["medpicc"][person]["tags"]) == {"champion", "competition", "economic_buyer"}
    assert set(summary["medpicc"][other]["tags"]) == set(body["tags"])
    assert [item["id"] for item in summary["edges"] if "stakeholder_role" not in item] == [edge]
    assert {
        (item["source_id"], item["target_id"], item["stakeholder_role"])
        for item in summary["edges"]
        if "stakeholder_role" in item
    } == {
        (one, person, "champion"),
        (one, person, "economic_buyer"),
        (two, other, "champion"),
        (two, other, "economic_buyer"),
        (two, person, "champion"),
    }
    assert (await env.nb(person, opportunity_id=person)).status_code == 404

    viewer = await create_test_session("medpicc-viewer@synthetic.test")
    assert (
        await env.post("/members", {"email": viewer.email, "role": "viewer", "reason": "Read tags"})
    ).status_code == 201
    denied = await env.client.patch(env.root + path, json=body, headers=viewer.headers)
    assert denied.status_code == 403
    assert (await env.nb(one, who=viewer, opportunity_id=one)).json()["medpicc"] == {
        person: first.json()
    }
    untagged = await env.client.patch(
        env.root + path, json={"tags": [], "expected_version": 1}, headers=env.admin.headers
    )
    assert untagged.json() == {"tags": [], "version": 2}
    cleared = (await env.nb(one, opportunity_id=one)).json()
    assert cleared["medpicc"] == {}
    assert cleared["edges"] == []


async def test_neighbour_counts_are_distinct_and_independent_of_graph_filters(env: Env) -> None:
    for group in ("Delivery", "Training", "Client"):
        await group_category(
            env.client, env.root, env.admin, f"{group} kind", [env.person["id"]], (group,)
        )
    knows = await env.rel_type("Knows")
    works = await env.rel_type("Works")
    navigation = await env.rel_type("Present on map")
    focus = await env.node("Focus", "Delivery", "Training")
    shared = await env.node("Shared", "Training")
    external = await env.node("External", "Client")
    ungrouped = await env.node("Ungrouped")
    map_entry = await env.node("Map entry", "Client")

    await env.link(knows["key"], focus, shared)
    await env.link(works["key"], shared, focus)  # Same neighbour, different type and direction.
    await env.link(works["key"], external, focus)
    await env.link(works["key"], focus, ungrouped)
    await env.link(navigation["key"], map_entry, focus)

    response = await env.nb(focus, types=knows["key"], limit=2)
    assert response.status_code == 200, response.text
    nodes = {node["id"]: node for node in response.json()["nodes"]}
    assert set(nodes) == {focus, shared}
    assert nodes[focus]["neighbour_count"] == 3
    assert nodes[focus]["cross_group_neighbour_count"] == 1
    assert nodes[shared]["neighbour_count"] == 1
    assert nodes[shared]["cross_group_neighbour_count"] == 0


async def test_neighbourhood_caps_and_hub_guard(env: Env) -> None:
    rt = await env.rel_type("Knows")
    focus = await env.node("Focus")
    await env.bulk(rt["id"], focus, 350, "N")
    response = await env.nb(focus)
    assert response.status_code == 200, response.text
    body = response.json()
    assert len(body["nodes"]) == 300 and body["truncated"] is True
    assert body["total_nodes"] == 351
    assert body["nodes"][0]["id"] == focus
    assert all(e["source_id"] in ids(body) and e["target_id"] in ids(body) for e in body["edges"])
    assert len(body["edges"]) == 299
    assert next(n for n in body["nodes"] if n["id"] == focus)["expandable"] is True

    # hub: 210 relationships; its own neighbours must not be expanded at depth 2
    root = await env.node("Root")
    hub = await env.node("Hub")
    await env.link(rt["key"], root, hub)
    leaves = await env.bulk(rt["id"], hub, 209, "H")  # 210 relationships in total
    body = (await env.nb(root, depth=2)).json()
    assert ids(body) == {root, hub}  # hub's neighbours are not expanded
    assert next(n for n in body["nodes"] if n["id"] == hub)["expandable"] is True
    # a node beyond the hub's neighbours is not reached either
    far = await env.node("Far")
    await env.link(rt["key"], str(leaves[0]), far)
    assert far not in ids((await env.nb(root, depth=2)).json())
    # but focusing the hub itself expands it (depth 1); 211 nodes is under the 300 cap
    body = (await env.nb(hub)).json()
    assert len(body["nodes"]) == 211 and body["truncated"] is False


async def test_excludes_archived_nodes_and_relationships(env: Env) -> None:
    rt = await env.rel_type("Knows")
    a, b, c = [await env.node(n) for n in ("A", "B", "C")]
    await env.link(rt["key"], a, b)
    rel_ac = await env.link(rt["key"], a, c)
    assert ids((await env.nb(a)).json()) == {a, b, c}
    r = await env.post(f"/relationships/{rel_ac}/archive", version=1)
    assert r.status_code == 200
    assert ids((await env.nb(a)).json()) == {a, b}
    r = await env.post(f"/nodes/{b}/archive", version=1)
    assert r.status_code == 200
    body = (await env.nb(a)).json()
    assert ids(body) == {a} and body["edges"] == []
    assert next(iter(body["nodes"]))["expandable"] is False  # archived neighbour is not "more"
    r = await env.nb(b)  # archived focus
    assert r.status_code == 422 and r.json()["code"] == "node_archived"


async def test_edges_only_among_returned_nodes(env: Env) -> None:
    rt = await env.rel_type("Knows")
    a, b, c = [await env.node(n) for n in ("A", "B", "C")]
    await env.link(rt["key"], a, b)
    await env.link(rt["key"], b, c)
    await env.link(rt["key"], a, c)
    body = (await env.nb(a)).json()
    assert len(body["edges"]) == 3  # b-c is among returned nodes
    body = (await env.nb(a, types="knows", limit=2)).json()
    assert len(body["nodes"]) == 2 and body["truncated"] is True
    returned = ids(body)
    assert all(e["source_id"] in returned and e["target_id"] in returned for e in body["edges"])
    assert len(body["edges"]) == 1


async def test_cross_workspace_never_traversed(client: AsyncClient, env: Env) -> None:
    rt = await env.rel_type("Knows")
    a, b = await env.node("A"), await env.node("B")
    await env.link(rt["key"], a, b)
    other = await create_test_session("other@synthetic.test")
    ws_b = await create_ws(client, other)
    r = await client.post(
        f"/api/v1/workspaces/{ws_b}/node-types", json={"label": "Person"}, headers=other.headers
    )
    r = await client.post(
        f"/api/v1/workspaces/{ws_b}/nodes",
        json={"node_type_key": r.json()["key"], "display_name": "Foreign"},
        headers=other.headers,
    )
    foreign = r.json()["id"]
    body = (await env.nb(a, depth=2)).json()
    assert foreign not in ids(body)
    r = await env.nb(foreign)  # foreign focus through my workspace route
    assert r.status_code == 404
    r = await client.get(
        f"/api/v1/workspaces/{ws_b}/graph/neighbourhood",
        params={"focus": a},
        headers=other.cookies,
    )
    assert r.status_code == 404
    r = await client.get(
        f"/api/v1/workspaces/{ws_b}/graph/neighbourhood",
        params={"focus": a},
        headers=env.admin.cookies,
    )
    assert r.status_code == 404  # non-member of B


async def test_viewer_can_read_neighbourhood(client: AsyncClient, env: Env) -> None:
    rt = await env.rel_type("Knows")
    a, b = await env.node("A"), await env.node("B")
    await env.link(rt["key"], a, b)
    viewer = await create_test_session("viewer@synthetic.test")
    r = await client.post(
        f"{env.root}/members",
        json={"email": viewer.email, "role": "viewer", "reason": "Synthetic setup"},
        headers=env.admin.headers,
    )
    assert r.status_code == 201, r.text
    r = await env.nb(a, who=viewer)
    assert r.status_code == 200 and ids(r.json()) == {a, b}


async def test_limit_above_300_rejected(env: Env) -> None:
    a = await env.node("A")
    r = await env.nb(a, limit=301)
    assert r.status_code == 422 and r.json()["type"] == "validation_failed"
    assert (await env.nb(a, limit=300)).status_code == 200


async def test_traversal_timeout_is_503_without_detail(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    rt = await env.rel_type("Knows")
    a, b = await env.node("A"), await env.node("B")
    await env.link(rt["key"], a, b)
    from octopus.modules.graph import queries

    edges: str = getattr(queries, "_EDGES_OF")  # noqa: B009
    slow = edges.replace(
        "WHERE r.workspace_id", "WHERE pg_sleep(0.2) IS NOT NULL AND r.workspace_id"
    )
    monkeypatch.setattr(queries, "_EDGES_OF", slow)
    monkeypatch.setattr(queries, "TIMEOUT_SQL", "SET LOCAL statement_timeout = '50ms'")
    r = await env.nb(a)
    assert r.status_code == 503 and r.json()["type"] == "traversal_timeout"
    assert set(r.json()) == {"type", "title", "status"}


async def test_opportunity_form_creates_and_updates_the_same_graph_assignments(env: Env) -> None:
    champion = await env.node("Demo Champion")
    buyer = await env.node("Demo Buyer")
    editor = await create_test_session("opportunity-editor@synthetic.test")
    assert (
        await env.post("/members", {"email": editor.email, "role": "editor", "reason": "Test"})
    ).status_code == 201

    payload = {
        "display_name": "Education expansion",
        "notes": {"metrics": "Cut onboarding time by 30%", "identify_pain": "Manual reviews"},
        "champion": [champion],
        "economic_buyer": [buyer],
    }
    path = f"{env.root}/opportunities"
    created = await env.client.post(path, json=payload, headers=editor.headers)
    assert created.status_code == 201, created.text
    opportunity = created.json()
    opportunity_id = opportunity["id"]
    detail_path = f"{path}/{opportunity_id}"
    assert opportunity["champion"] == [{"id": champion, "display_name": "Demo Champion"}]
    assert opportunity["notes"]["metrics"] == payload["notes"]["metrics"]
    graph = await env.nb(opportunity_id, opportunity_id=opportunity_id)
    assert graph.status_code == 200, graph.text
    assert graph.json()["medpicc"][buyer]["tags"] == ["economic_buyer"]
    assert graph.json()["medpicc"][champion]["tags"] == ["champion"]

    assignment = await env.client.patch(
        f"{detail_path}/medpicc/{champion}",
        json={"tags": ["champion", "decision_process"], "expected_version": 1},
        headers=editor.headers,
    )
    assert assignment.status_code == 200, assignment.text
    update = {
        **payload,
        "display_name": "Education expansion revised",
        "champion": [],
        "expected_version": opportunity["version"],
        "expected_node_version": opportunity["node_version"],
        "previous_champion": [champion],
        "previous_economic_buyer": [buyer],
    }
    saved = await env.client.patch(detail_path, json=update, headers=editor.headers)
    assert saved.status_code == 200, saved.text
    assert saved.json()["display_name"] == update["display_name"]
    assert saved.json()["champion"] == []
    graph = (await env.nb(opportunity_id, opportunity_id=opportunity_id)).json()
    assert graph["medpicc"][champion]["tags"] == ["decision_process"]
    assert (
        await env.client.patch(detail_path, json=update, headers=editor.headers)
    ).status_code == 409
    entities = await env.client.get(
        f"{env.root}/nodes", params={"exclude_opportunities": True}, headers=editor.cookies
    )
    assert {item["id"] for item in entities.json()["items"]} == {champion, buyer}
    rejected = await env.client.post(
        path,
        json={**payload, "display_name": "Invalid stakeholder", "champion": [str(uuid.uuid4())]},
        headers=editor.headers,
    )
    assert rejected.status_code == 404, rejected.text
    listed = await env.client.get(
        f"{env.root}/nodes", params={"type": "opportunity"}, headers=editor.cookies
    )
    assert [item["id"] for item in listed.json()["items"]] == [opportunity_id]


async def test_show_all_adds_unconnected_records_most_connected_first_up_to_the_limit(
    client: AsyncClient, env: Env
) -> None:
    rt = await env.rel_type("Knows")
    focus, friend = await env.node("Focus"), await env.node("Friend")
    await env.link(rt["key"], focus, friend)
    hub, loner = await env.node("Hub"), await env.node("Loner")
    spokes = await env.bulk(rt["id"], hub, 3, "Spoke ")
    # A record in another workspace must never appear.
    other = await create_test_session("other@synthetic.test")
    ws_b = await create_ws(client, other)
    r = await client.post(
        f"/api/v1/workspaces/{ws_b}/node-types", json={"label": "Person"}, headers=other.headers
    )
    r = await client.post(
        f"/api/v1/workspaces/{ws_b}/nodes",
        json={"node_type_key": r.json()["key"], "display_name": "Foreign"},
        headers=other.headers,
    )
    foreign = r.json()["id"]

    plain = (await env.nb(focus)).json()
    assert ids(plain) == {focus, friend}

    body = (await env.nb(focus, show_all=True)).json()
    order = [n["id"] for n in body["nodes"]]
    assert set(order) == {focus, friend, hub, loner, *map(str, spokes)}
    assert foreign not in order
    assert order[:2] == [focus, friend]  # the focus and its neighbours come first
    assert order[2] == hub  # then the most connected record
    assert loner in order[3:]
    # Links among every record shown, not only around the focus.
    assert {(e["source_id"], e["target_id"]) for e in body["edges"]} >= {
        (hub, str(s)) for s in spokes
    }
    assert body["truncated"] is False

    # At most the chosen number of records, and the response says when more exist.
    await env.bulk(rt["id"], hub, 120, "More ")
    capped = (await env.nb(focus, show_all=True, limit=100)).json()
    assert len(capped["nodes"]) == 100
    assert capped["truncated"] is True
    assert capped["total_nodes"] == 2 + 2 + 3 + 120  # every active record in the workspace
    assert capped["nodes"][0]["id"] == focus

    # Viewers can use it: it is a view, not an action.
    viewer = await create_test_session("viewer@synthetic.test")
    r = await env.post(
        "/members", {"email": viewer.email, "role": "viewer", "reason": "Synthetic setup"}
    )
    assert r.status_code == 201, r.text
    seen = await env.nb(focus, who=viewer, show_all=True, limit=50)
    assert seen.status_code == 200 and len(seen.json()["nodes"]) == 50
    # Never more than 300, whatever the limit asked.
    everything = (await env.nb(focus, show_all=True)).json()
    assert len(everything["nodes"]) == 2 + 2 + 3 + 120 and everything["truncated"] is False
