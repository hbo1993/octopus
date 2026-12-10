"""Path view (G04, plan M1.5 decision 6): a bounded, workspace-scoped read. Synthetic names only."""

from __future__ import annotations

import itertools
import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from tests.conftest import SignedInUser, create_test_session
from tests.helpers import Env as GraphEnv
from tests.helpers import OwnerDB
from tests.test_associations import Scene
from tests.test_neighbourhood import Env as NeighbourhoodEnv
from tests.test_workspaces import create_ws

PAST_END = {"date": "2026-01-31", "precision": "day"}


class Env(NeighbourhoodEnv):
    async def paths(self, a: str, b: str, who: SignedInUser | None = None, **params: Any) -> Any:
        return await self.client.get(
            f"{self.root}/graph/paths",
            params={"from_id": a, "to_id": b, **params},
            headers=(who or self.admin).cookies,
        )

    async def ok(self, a: str, b: str, **params: Any) -> dict[str, Any]:
        r = await self.paths(a, b, **params)
        assert r.status_code == 200, r.text
        body: dict[str, Any] = r.json()
        return body


@pytest.fixture
async def env(client: AsyncClient, owner_db: OwnerDB) -> Env:
    admin = await create_test_session("admin@synthetic.test")
    e = Env(client, admin, await create_ws(client, admin), owner_db)
    r = await e.post("/node-types", {"label": "Person"})
    e.person = r.json()
    return e


def node_paths(body: dict[str, Any]) -> list[list[str]]:
    return [p["node_ids"] for p in body["paths"]]


def assert_consistent(body: dict[str, Any]) -> None:
    """relationship_ids[i] joins node_ids[i] and node_ids[i+1]; every element is described."""
    edges = {e["id"]: e for e in body["edges"]}
    nodes = {n["id"] for n in body["nodes"]}
    for p in body["paths"]:
        assert p["node_ids"][0] == body["from_id"] and p["node_ids"][-1] == body["to_id"]
        assert len(p["relationship_ids"]) == len(p["node_ids"]) - 1
        for i, rel in enumerate(p["relationship_ids"]):
            e = edges[rel]
            assert {e["source_id"], e["target_id"]} == {p["node_ids"][i], p["node_ids"][i + 1]}
        assert set(p["node_ids"]) <= nodes
    on_paths = {r for p in body["paths"] for r in p["relationship_ids"]}
    assert set(edges) == on_paths
    assert nodes == {n for p in body["paths"] for n in p["node_ids"]}


async def test_shortest_paths_first_and_ordered(env: Env) -> None:
    rt = await env.rel_type("Knows")
    a, b, c, d, x = [await env.node(f"Demo {n}") for n in ("A", "B", "C", "D", "X")]
    await env.link(rt["key"], a, b)
    await env.link(rt["key"], b, c)
    await env.link(rt["key"], c, d)
    await env.link(rt["key"], a, x)
    await env.link(rt["key"], x, d)
    body = await env.ok(a, d)
    assert (body["from_id"], body["to_id"], body["max_length"]) == (a, d, 4)
    assert node_paths(body) == [[a, x, d], [a, b, c, d]]
    assert body["truncated"] is False
    assert_consistent(body)
    depth = {n["id"]: n["depth"] for n in body["nodes"]}
    assert depth == {a: 0, x: 1, d: 2, b: 1, c: 2}
    assert all(n["type"]["key"] == "person" for n in body["nodes"])


async def test_direction_ignored(env: Env) -> None:
    rt = await env.rel_type("Reports")
    a, b = await env.node("Demo A"), await env.node("Demo B")
    rel = await env.link(rt["key"], b, a)  # B is the source
    body = await env.ok(a, b)
    assert node_paths(body) == [[a, b]]
    assert body["paths"][0]["relationship_ids"] == [rel]
    edge = body["edges"][0]
    assert (edge["source_id"], edge["target_id"]) == (b, a)
    assert (edge["label"], edge["inverse_label"]) == ("Reports to", "Reports from")


async def test_parallel_relationships_are_distinct_paths(env: Env) -> None:
    knows, works = await env.rel_type("Knows"), await env.rel_type("Works")
    a, b = await env.node("Demo A"), await env.node("Demo B")
    r1 = await env.link(knows["key"], a, b)
    r2 = await env.link(works["key"], a, b)
    body = await env.ok(a, b)
    assert node_paths(body) == [[a, b], [a, b]]
    assert [p["relationship_ids"] for p in body["paths"]] == [[r] for r in sorted([r1, r2])]
    assert_consistent(body)


async def test_max_length_and_limit(env: Env) -> None:
    rt = await env.rel_type("Knows")
    chain = [await env.node(f"Demo C{i}") for i in range(6)]  # length 5
    for s, t in itertools.pairwise(chain):
        await env.link(rt["key"], s, t)
    body = await env.ok(chain[0], chain[5], max_length=4)
    assert body["paths"] == [] and body["truncated"] is False
    assert body["nodes"] == [] and body["edges"] == []
    body = await env.ok(chain[0], chain[4], max_length=4)
    assert node_paths(body) == [chain[:5]]
    body = await env.ok(chain[0], chain[2], max_length=1)
    assert body["paths"] == [] and body["max_length"] == 1
    # limit
    x = await env.node("Demo X")
    await env.link(rt["key"], chain[0], x)
    await env.link(rt["key"], x, chain[2])
    assert len((await env.ok(chain[0], chain[2]))["paths"]) == 2
    assert len((await env.ok(chain[0], chain[2], limit=1))["paths"]) == 1
    for name, value in (("max_length", 0), ("max_length", 5), ("limit", 0), ("limit", 6)):
        r = await env.paths(chain[0], chain[2], None, **{name: value})
        assert r.status_code == 422 and r.json()["type"] == "validation_failed", r.text
        assert r.json()["errors"][0]["loc"] == ["query", name]
        assert r.json()["errors"][0]["code"] == "out_of_range"


async def test_query_function_enforces_bounds(env: Env) -> None:
    from octopus.modules.commands.bus import WorkspaceContext
    from octopus.modules.graph import queries
    from octopus.platform.errors import ValidationFailed

    ctx = WorkspaceContext(
        user_id=env.admin.user_id, workspace_id=uuid.UUID(env.ws), role="admin", request_id="t"
    )
    a, b = uuid.uuid4(), uuid.uuid4()
    for kwargs, loc in (
        ({"max_length": 5}, "max_length"),
        ({"max_length": 0}, "max_length"),
        ({"limit": 6}, "limit"),
        ({"limit": 0}, "limit"),
    ):
        with pytest.raises(ValidationFailed) as exc:
            await queries.find_paths(ctx, a, b, **kwargs)  # type: ignore[arg-type]
        assert exc.value.extra["errors"][0]["loc"] == ["query", loc]


async def test_ended_and_archived_not_traversed(env: Env) -> None:
    rt = await env.rel_type("Knows")
    a, b, c = [await env.node(f"Demo {n}") for n in ("A", "B", "C")]
    await env.link(rt["key"], a, b)
    bc = await env.link(rt["key"], b, c)
    assert node_paths(await env.ok(a, c)) == [[a, b, c]]
    r = await env.client.post(
        f"{env.root}/relationships/{bc}/end",
        json={"valid_to": PAST_END},
        headers={**env.admin.headers, "If-Match": '"1"'},
    )
    assert r.status_code == 200, r.text
    body = await env.ok(a, c)
    assert body["paths"] == [] and body["truncated"] is False

    d, x, e = [await env.node(f"Demo {n}") for n in ("D", "X", "E")]
    await env.link(rt["key"], d, x)
    await env.link(rt["key"], x, e)
    assert node_paths(await env.ok(d, e)) == [[d, x, e]]
    r = await env.post(f"/nodes/{x}/archive", version=1)
    assert r.status_code == 200, r.text
    body = await env.ok(d, e)
    assert body["paths"] == [] and body["truncated"] is False


async def test_hub_not_expanded_sets_truncated(env: Env) -> None:
    rt = await env.rel_type("Knows")
    a, hub, b = [await env.node(f"Demo {n}") for n in ("A", "Hub", "B")]
    await env.link(rt["key"], a, hub)
    await env.link(rt["key"], hub, b)
    await env.bulk(rt["id"], hub, 199, "Demo Leaf ")  # 201 relationships in total
    body = await env.ok(a, b)
    assert node_paths(body) == [[a, hub, b]]  # meeting at the hub
    assert body["truncated"] is True  # the hub was reached but not expanded
    assert_consistent(body)


async def test_hub_side_exhausted_other_side_continues(env: Env) -> None:
    """A frontier holding only hubs exhausts that side; the other side keeps searching, so the
    two can still meet at the hub (A-H-Y-B). Walking through the hub is still not allowed."""
    rt = await env.rel_type("Knows")
    a, hub, y, b = [await env.node(f"Demo {n}") for n in ("A", "Hub", "Y", "B")]
    await env.link(rt["key"], a, hub)
    await env.link(rt["key"], hub, y)
    await env.link(rt["key"], y, b)
    await env.bulk(rt["id"], hub, 199, "Demo Leaf ")
    for x, z in ((a, b), (b, a)):
        body = await env.ok(x, z)
        assert node_paths(body) == [[x, hub, y, z] if x == a else [x, y, hub, z]]
        assert body["truncated"] is True
        assert_consistent(body)


async def test_path_through_two_hubs_is_cut_short(env: Env) -> None:
    rt = await env.rel_type("Knows")
    a, h1, h2, b = [await env.node(f"Demo {n}") for n in ("A", "H1", "H2", "B")]
    await env.link(rt["key"], a, h1)
    await env.link(rt["key"], h1, h2)
    await env.link(rt["key"], h2, b)
    await env.bulk(rt["id"], h1, 199, "Demo Leaf1 ")
    await env.bulk(rt["id"], h2, 199, "Demo Leaf2 ")
    body = await env.ok(a, b)
    # Unknown is not zero: the only path walks from one hub to another, which neither side does.
    assert body["paths"] == [] and body["truncated"] is True


async def test_hub_endpoints_are_expanded(env: Env) -> None:
    rt = await env.rel_type("Knows")
    a, x, b = [await env.node(f"Demo {n}") for n in ("A", "X", "B")]
    await env.link(rt["key"], a, x)
    await env.link(rt["key"], x, b)
    await env.bulk(rt["id"], a, 200, "Demo LeafA ")
    await env.bulk(rt["id"], b, 200, "Demo LeafB ")
    body = await env.ok(a, b)
    assert node_paths(body) == [[a, x, b]]
    assert body["truncated"] is False


async def test_equal_length_ties_ordered_by_node_ids(env: Env) -> None:
    rt = await env.rel_type("Knows")
    a, b = await env.node("Demo A"), await env.node("Demo B")
    mids = [await env.node(f"Demo M{i}") for i in range(4)]
    for m in mids:
        await env.link(rt["key"], a, m)
        await env.link(rt["key"], m, b)
    expected = [[a, m, b] for m in sorted(mids)]
    assert node_paths(await env.ok(a, b, limit=5)) == expected
    assert node_paths(await env.ok(a, b, limit=2)) == expected[:2]


async def test_type_filter(env: Env) -> None:
    knows, works = await env.rel_type("Knows"), await env.rel_type("Works")
    a, b, c = [await env.node(f"Demo {n}") for n in ("A", "B", "C")]
    await env.link(knows["key"], a, b)
    await env.link(works["key"], a, c)
    await env.link(works["key"], c, b)
    assert node_paths(await env.ok(a, b)) == [[a, b], [a, c, b]]
    assert node_paths(await env.ok(a, b, types="knows")) == [[a, b]]
    assert node_paths(await env.ok(a, b, types="works")) == [[a, c, b]]
    r = await env.paths(a, b, types="knows,nonexistent")
    assert r.status_code == 422 and r.json()["code"] == "unknown_relationship_type"
    assert r.json()["errors"][0]["loc"] == ["query", "types"]


async def test_endpoint_rules(env: Env) -> None:
    rt = await env.rel_type("Knows")
    a, b = await env.node("Demo A"), await env.node("Demo B")
    await env.link(rt["key"], a, b)
    r = await env.paths(a, a)
    assert r.status_code == 422 and r.json()["code"] == "same_endpoints"
    assert r.json()["errors"][0]["loc"] == ["query", "to_id"]
    r = await env.post(f"/nodes/{b}/archive", version=1)
    assert r.status_code == 200, r.text
    for x, y in ((a, b), (b, a)):
        r = await env.paths(x, y)
        assert r.status_code == 422 and r.json()["code"] == "node_archived", r.text


async def _foreign_node(client: AsyncClient) -> tuple[str, str, SignedInUser]:
    other = await create_test_session("other@synthetic.test")
    ws_b = await create_ws(client, other)
    r = await client.post(
        f"/api/v1/workspaces/{ws_b}/node-types", json={"label": "Person"}, headers=other.headers
    )
    r = await client.post(
        f"/api/v1/workspaces/{ws_b}/nodes",
        json={"node_type_key": r.json()["key"], "display_name": "Demo Foreign"},
        headers=other.headers,
    )
    assert r.status_code == 201, r.text
    return ws_b, r.json()["id"], other


async def test_foreign_and_missing_ids_404_identical(client: AsyncClient, env: Env) -> None:
    a = await env.node("Demo A")
    _, foreign, _ = await _foreign_node(client)
    missing = str(uuid.uuid4())
    bodies = []
    for x, y in ((foreign, a), (missing, a), (a, foreign), (a, missing)):
        r = await env.paths(x, y)
        assert r.status_code == 404
        bodies.append(r.content)
    assert len(set(bodies)) == 1


async def test_cross_workspace_never_traversed(client: AsyncClient, env: Env) -> None:
    rt = await env.rel_type("Knows")
    a, b = await env.node("Demo A"), await env.node("Demo B")
    await env.link(rt["key"], a, b)
    ws_b, foreign, other = await _foreign_node(client)
    assert node_paths(await env.ok(a, b)) == [[a, b]]
    r = await client.get(
        f"/api/v1/workspaces/{ws_b}/graph/paths",
        params={"from_id": a, "to_id": b},
        headers=other.cookies,
    )
    assert r.status_code == 404  # my nodes through the foreign workspace's route
    r = await client.get(
        f"/api/v1/workspaces/{ws_b}/graph/paths",
        params={"from_id": foreign, "to_id": a},
        headers=env.admin.cookies,
    )
    assert r.status_code == 404  # non-member of B


async def test_viewer_can_find_paths(client: AsyncClient, env: Env) -> None:
    rt = await env.rel_type("Knows")
    a, b = await env.node("Demo A"), await env.node("Demo B")
    await env.link(rt["key"], a, b)
    viewer = await create_test_session("viewer@synthetic.test")
    r = await client.post(
        f"{env.root}/members",
        json={"email": viewer.email, "role": "viewer", "reason": "Synthetic setup"},
        headers=env.admin.headers,
    )
    assert r.status_code == 201, r.text
    r = await env.paths(a, b, who=viewer)
    assert r.status_code == 200 and node_paths(r.json()) == [[a, b]]


async def test_paths_timeout_is_503_without_detail(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    rt = await env.rel_type("Knows")
    a, b = await env.node("Demo A"), await env.node("Demo B")
    await env.link(rt["key"], a, b)
    from octopus.modules.graph import queries

    adj: str = getattr(queries, "_ADJ_OF")  # noqa: B009
    slow = adj.replace("WHERE r.workspace_id", "WHERE pg_sleep(0.2) IS NOT NULL AND r.workspace_id")
    monkeypatch.setattr(queries, "_ADJ_OF", slow)
    monkeypatch.setattr(queries, "TIMEOUT_SQL", "SET LOCAL statement_timeout = '50ms'")
    r = await env.paths(a, b)
    assert r.status_code == 503 and r.json()["type"] == "traversal_timeout"
    assert set(r.json()) == {"type", "title", "status"}


async def test_association_counts_as_hop(client: AsyncClient) -> None:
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
    genv = GraphEnv(client, admin, editor, viewer, ws)
    s = await Scene(genv).build()
    assignment = (await s.assign(s.both())).json()
    r = await client.get(
        f"{genv.root}/graph/paths",
        params={"from_id": s.fde["id"], "to_id": s.edu["id"]},
        headers=viewer.cookies,
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert node_paths(body) == [[s.fde["id"], assignment["id"], s.edu["id"]]]
    nodes = {n["id"]: n for n in body["nodes"]}
    collapse = nodes[assignment["id"]]["collapse"]
    assert collapse is not None
    assert (collapse["source_id"], collapse["target_id"]) == (s.fde["id"], s.edu["id"])
    assert_consistent(body)


async def test_search_bounds_set_truncated(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    """A level over TOTAL_NODES_BOUND or enumeration over PATH_CANDIDATE_BOUND is cut short."""
    from octopus.modules.graph import queries

    rt = await env.rel_type("Knows")
    a, b, x, y = [await env.node(f"Demo {n}") for n in ("A", "B", "X", "Y")]
    for mid in (x, y):
        await env.link(rt["key"], a, mid)
        await env.link(rt["key"], mid, b)
    body = await env.ok(a, b)
    assert len(body["paths"]) == 2 and body["truncated"] is False
    monkeypatch.setattr(queries, "PATH_CANDIDATE_BOUND", 1)
    body = await env.ok(a, b)
    assert body["truncated"] is True
    monkeypatch.setattr(queries, "PATH_CANDIDATE_BOUND", 1000)
    monkeypatch.setattr(queries, "TOTAL_NODES_BOUND", 1)
    body = await env.ok(a, b)
    assert body["truncated"] is True


async def test_candidate_bound_returns_only_finished_lengths(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Hitting PATH_CANDIDATE_BOUND mid-length drops that length's partial batch: a listed
    length is always complete, so no shorter-but-unlisted path hides behind a longer one."""
    from octopus.modules.graph import queries

    rt = await env.rel_type("Knows")
    a, b, x, y = [await env.node(f"Demo {n}") for n in ("A", "B", "X", "Y")]
    await env.link(rt["key"], a, b)
    for mid in (x, y):
        await env.link(rt["key"], a, mid)
        await env.link(rt["key"], mid, b)
    body = await env.ok(a, b)
    assert len(body["paths"]) == 3 and body["truncated"] is False
    # Length 1 uses 1 candidate; length 2 pushes A-X, A-Y, then one A-?-B (one path found),
    # then the second A-?-B crosses the bound of 4 before it is popped.
    monkeypatch.setattr(queries, "PATH_CANDIDATE_BOUND", 4)
    body = await env.ok(a, b)
    assert node_paths(body) == [[a, b]] and body["truncated"] is True
    assert_consistent(body)
