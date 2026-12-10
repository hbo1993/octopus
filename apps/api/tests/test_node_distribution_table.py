"""M1.3: record-level distribution on nodes and the type table view (plan decisions 5 and 6)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.commands.policy import POLICY
from octopus.modules.graph.commands import UpdateNode, handle_update_node
from octopus.platform.errors import ForbiddenAction
from tests.conftest import create_test_session
from tests.helpers import OwnerDB
from tests.test_nodes import EMPTY, NONE, Env, val
from tests.test_workspaces import create_ws


@pytest.fixture
async def env(client: AsyncClient) -> Env:
    admin = await create_test_session("admin@synthetic.test")
    editor = await create_test_session("editor@synthetic.test")
    ws = await create_ws(client, admin)
    r = await client.post(
        f"/api/v1/workspaces/{ws}/members",
        json={"email": editor.email, "role": "editor", "reason": "Synthetic setup"},
        headers=admin.headers,
    )
    assert r.status_code == 201, r.text
    return Env(client, admin, editor, ws)


async def _type(env: Env, label: str, **body: Any) -> dict[str, Any]:
    r = await env.admin_post("/node-types", {"label": label, **body})
    assert r.status_code == 201, r.text
    return r.json()


async def _create(env: Env, type_key: str, name: str, **extra: Any) -> Any:
    return await env.client.post(
        f"{env.root}/nodes",
        json={"node_type_key": type_key, "display_name": name, **extra},
        headers=env.editor.headers,
    )


async def _stored_distribution(owner_db: OwnerDB, env: Env, node_id: str) -> str:
    rows = await owner_db.fetch(
        "SELECT distribution::text AS d FROM node WHERE id = :id",
        {"id": uuid.UUID(node_id)},
        uuid.UUID(env.ws),
    )
    return str(rows[0]["d"])


def _ai(env: Env, user_id: uuid.UUID) -> WorkspaceContext:
    return WorkspaceContext(
        workspace_id=uuid.UUID(env.ws), user_id=user_id, request_id="r-ai", origin="ai"
    )


async def test_record_distribution_rules(env: Env, owner_db: OwnerDB) -> None:
    plain = await _type(env, "Synthetic Plain")
    secret = await _type(env, "Synthetic Internal", distribution_default="internal_only")

    r = await _create(env, plain["key"], "Demo Internal Record", distribution="internal_only")
    assert r.status_code == 201, r.text
    created = r.json()
    assert created["distribution"] == "internal_only"
    assert created["claim"]["distribution"] == "internal_only"
    audit = await owner_db.fetch(
        "SELECT field_keys FROM audit_event WHERE command = 'graph.create_node'",
        None,
        uuid.UUID(env.ws),
    )
    assert "distribution" in list(audit[0]["field_keys"])

    # Explicit standard on a standard type equals the default, so it is not audited as a choice.
    r = await _create(env, plain["key"], "Demo Standard Record", distribution="standard")
    assert r.status_code == 201, r.text
    standard = r.json()
    assert standard["distribution"] == "standard"
    audit = await owner_db.fetch(
        "SELECT field_keys FROM audit_event WHERE command = 'graph.create_node' "
        "ORDER BY occurred_at, id",
        None,
        uuid.UUID(env.ws),
    )
    assert "distribution" not in list(audit[1]["field_keys"])
    # Omitted = the type default.
    r = await _create(env, secret["key"], "Demo Defaulted Record")
    assert r.status_code == 201, r.text
    assert r.json()["distribution"] == "internal_only"

    r = await _create(env, secret["key"], "Demo Below Default", distribution="standard")
    assert r.status_code == 422, r.text
    assert r.json()["type"] == "validation_failed"
    assert [(e["loc"], e["code"]) for e in r.json()["errors"]] == [
        (["distribution"], "distribution_below_default")
    ]

    # Upgrade: an editor action, audited by key.
    r = await env.patch(standard["id"], {"distribution": "internal_only"}, standard["version"])
    assert r.status_code == 200, r.text
    upgraded = r.json()
    assert upgraded["distribution"] == "internal_only"
    assert upgraded["version"] == standard["version"] + 1
    audit = await owner_db.fetch(
        "SELECT field_keys FROM audit_event WHERE command = 'graph.update_node'",
        None,
        uuid.UUID(env.ws),
    )
    assert [list(a["field_keys"]) for a in audit] == [["distribution"]]

    # Downgrade: refused for every role and origin, nothing written.
    for who in ("editor", "admin"):
        r = await env.patch(
            upgraded["id"], {"distribution": "standard"}, upgraded["version"], who=who
        )
        assert r.status_code == 403, r.text
        assert r.json()["type"] == "forbidden_action"
        assert "administrator governance" in r.json()["detail"]
    for user in (env.editor, env.admin):
        with pytest.raises(ForbiddenAction):
            await dispatch(
                _ai(env, user.user_id),
                UpdateNode(
                    node_id=uuid.UUID(upgraded["id"]),
                    expected_version=upgraded["version"],
                    distribution="standard",
                ),
                handle_update_node,
            )
    assert await _stored_distribution(owner_db, env, upgraded["id"]) == "internal_only"
    after = (await env.get(upgraded["id"])).json()
    assert after["version"] == upgraded["version"]

    # Same value again is a no-op (no version bump).
    r = await env.patch(upgraded["id"], {"distribution": "internal_only"}, upgraded["version"])
    assert r.status_code == 200, r.text
    assert r.json()["version"] == upgraded["version"]


async def test_distribution_on_summaries(env: Env) -> None:
    plain = await _type(env, "Synthetic Plain")
    r = await _create(env, plain["key"], "Demo A", distribution="internal_only")
    assert r.status_code == 201, r.text
    assert (await _create(env, plain["key"], "Demo B")).status_code == 201
    r = await env.list(type=plain["key"])
    assert r.status_code == 200, r.text
    assert [(i["display_name"], i["distribution"]) for i in r.json()["items"]] == [
        ("Demo A", "internal_only"),
        ("Demo B", "standard"),
    ]
    assert all("properties" not in i for i in r.json()["items"])
    # M1.6 Task 3: summaries carry the effective classification with its reasons.
    assert [
        (i["claim"]["effective_distribution"], i["claim"]["effective_reasons"])
        for i in r.json()["items"]
    ] == [("internal_only", ["record"]), ("standard", [])]


async def _person(env: Env) -> dict[str, Any]:
    return await env.make_type(
        "Person",
        [
            {"label": "Title", "datatype": "short_text"},
            {"label": "Budget", "datatype": "number"},
            {"label": "Notes", "datatype": "long_text"},
        ],
    )


async def test_list_with_properties(env: Env) -> None:
    person = await _person(env)
    assert person["key"] == "person"
    other = await _type(env, "Synthetic Other")
    r = await env.create(
        "person", "Demo Person", {"title": val("Synthetic PM"), "budget": EMPTY, "notes": NONE}
    )
    assert r.status_code == 201, r.text
    assert (await env.create("person", "Demo Unknown")).status_code == 201
    assert (await env.create(other["key"], "Demo Other")).status_code == 201

    r = await env.list(type="person", with_properties="true")
    assert r.status_code == 200, r.text
    items = {i["display_name"]: i for i in r.json()["items"]}
    assert set(items) == {"Demo Person", "Demo Unknown"}
    props = items["Demo Person"]["properties"]
    assert set(props) == {"title", "budget", "notes"}
    assert props["title"]["state"] == "value"
    assert props["title"]["value"] == "Synthetic PM"
    assert props["budget"]["state"] == "empty"
    assert "value" not in props["budget"]
    assert props["notes"]["state"] == "none"
    assert items["Demo Unknown"]["properties"] == {}  # unknown = absent

    r = await env.list(type="person")
    assert all("properties" not in i for i in r.json()["items"])

    r = await env.list(with_properties="true")
    assert r.status_code == 422, r.text
    assert [(e["loc"], e["code"]) for e in r.json()["errors"]] == [
        (["query", "with_properties"], "type_required")
    ]


async def test_list_with_properties_respects_archived_filter_and_paging(env: Env) -> None:
    await _person(env)
    ids: dict[str, dict[str, Any]] = {}
    for i in range(3):
        r = await env.create("person", f"Demo {i}", {"title": val(f"Title {i}")})
        assert r.status_code == 201, r.text
        ids[f"Demo {i}"] = r.json()
    gone = ids["Demo 1"]
    r = await env.act(gone["id"], "archive", gone["version"])
    assert r.status_code == 200, r.text

    r = await env.list(type="person", with_properties="true", limit=1)
    page1 = r.json()
    assert [i["display_name"] for i in page1["items"]] == ["Demo 0"]
    assert page1["items"][0]["properties"]["title"]["value"] == "Title 0"
    assert page1["next_cursor"]
    r = await env.list(type="person", with_properties="true", limit=1, cursor=page1["next_cursor"])
    page2 = r.json()
    assert [i["display_name"] for i in page2["items"]] == ["Demo 2"]
    assert page2["items"][0]["properties"]["title"]["value"] == "Title 2"
    assert page2["next_cursor"] is None

    r = await env.list(type="person", with_properties="true", include_archived="true")
    items = {i["display_name"]: i for i in r.json()["items"]}
    assert set(items) == {"Demo 0", "Demo 1", "Demo 2"}
    assert items["Demo 1"]["properties"]["title"]["value"] == "Title 1"


async def test_update_distribution_parity_policy_unchanged(env: Env, owner_db: OwnerDB) -> None:
    assert POLICY["graph.update_node"].ai_exposure == "direct_eligible"
    assert POLICY["graph.update_node"].required_role == "editor"
    plain = await _type(env, "Synthetic Plain")
    created = (await _create(env, plain["key"], "Demo AI Upgrade")).json()
    out = await dispatch(
        _ai(env, env.editor.user_id),
        UpdateNode(
            node_id=uuid.UUID(created["id"]),
            expected_version=created["version"],
            distribution="internal_only",
        ),
        handle_update_node,
    )
    assert out.value.distribution == "internal_only"
    rows = await owner_db.fetch(
        "SELECT field_keys, source FROM audit_event WHERE command = 'graph.update_node'",
        None,
        uuid.UUID(env.ws),
    )
    assert [(list(r["field_keys"]), r["source"]) for r in rows] == [(["distribution"], "ai")]


async def test_distribution_upgrade_with_stale_if_match_conflicts(
    env: Env, owner_db: OwnerDB
) -> None:
    plain = await _type(env, "Synthetic Plain")
    node = (await _create(env, plain["key"], "Demo Stale")).json()
    r = await env.patch(node["id"], {"display_name": "Demo Stale Renamed"}, node["version"])
    assert r.status_code == 200, r.text
    r = await env.patch(node["id"], {"distribution": "internal_only"}, node["version"])
    assert r.status_code == 409, r.text
    assert r.json()["type"] == "version_conflict"
    assert await _stored_distribution(owner_db, env, node["id"]) == "standard"


async def test_viewer_cannot_change_distribution(env: Env, owner_db: OwnerDB) -> None:
    viewer = await create_test_session("viewer@synthetic.test")
    r = await env.client.post(
        f"{env.root}/members",
        json={"email": viewer.email, "role": "viewer", "reason": "Synthetic setup"},
        headers=env.admin.headers,
    )
    assert r.status_code == 201, r.text
    plain = await _type(env, "Synthetic Plain")
    node = (await _create(env, plain["key"], "Demo Viewer Target")).json()
    r = await env.client.patch(
        f"{env.root}/nodes/{node['id']}",
        json={"distribution": "internal_only"},
        headers={**viewer.headers, "If-Match": f'"{node["version"]}"'},
    )
    assert r.status_code == 403, r.text
    assert r.json()["type"] == "forbidden_action"
    assert await _stored_distribution(owner_db, env, node["id"]) == "standard"


async def test_with_properties_across_workspaces(env: Env, client: AsyncClient) -> None:
    """Same semantics as the plain list: a foreign type key matches nothing, an outsider 404s."""
    await _person(env)
    r = await env.create("person", "Demo Person", {"title": val("Synthetic PM")})
    assert r.status_code == 201, r.text
    other_admin = await create_test_session("other@synthetic.test")
    ws_b = await create_ws(client, other_admin, "Synthetic B")
    r = await client.post(
        f"/api/v1/workspaces/{ws_b}/node-types",
        json={"label": "Synthetic Foreign"},
        headers=other_admin.headers,
    )
    assert r.status_code == 201, r.text
    foreign_key = r.json()["key"]
    r = await client.post(
        f"/api/v1/workspaces/{ws_b}/nodes",
        json={"node_type_key": foreign_key, "display_name": "Demo Foreign Node"},
        headers=other_admin.headers,
    )
    assert r.status_code == 201, r.text

    # A member of A asking for B's type key in A: no rows, exactly like the plain list.
    for params in ({"type": foreign_key}, {"type": foreign_key, "with_properties": "true"}):
        r = await env.list(**params)
        assert r.status_code == 200, r.text
        assert r.json()["items"] == [], params

    # B's admin asking for A's table: 404, identical to a missing workspace.
    for ws in (env.ws, str(uuid.uuid4())):
        r = await client.get(
            f"/api/v1/workspaces/{ws}/nodes",
            params={"type": "person", "with_properties": "true"},
            headers=other_admin.cookies,
        )
        assert r.status_code == 404, r.text
        assert r.json()["type"] == "not_found"
