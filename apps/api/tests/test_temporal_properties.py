"""Temporal property values carry business validity (plan M1.4 decision 9)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from tests.conftest import create_test_session
from tests.helpers import Env, OwnerDB
from tests.test_workspaces import create_ws

SINCE_MARCH = {"from": {"date": "2026-03-01", "precision": "month"}, "to": {"status": "open"}}
UNTIL_JUNE = {
    "from": {"date": "2026-03-01", "precision": "month"},
    "to": {"date": "2026-06-30", "precision": "day"},
}
UNKNOWN_OPEN = {"from": {"status": "unknown"}, "to": {"status": "open"}}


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


async def _person_type(env: Env) -> dict[str, Any]:
    nt = await env.node_type("Person")
    for body in (
        {"label": "Title", "datatype": "short_text", "is_temporal": True},
        {"label": "Budget", "datatype": "short_text"},
    ):
        await env.admin_post(f"/node-types/{nt['id']}/properties", body)
    return nt


def _text(value: str) -> dict[str, Any]:
    return {"state": "value", "value": value}


async def _create(env: Env, nt: dict[str, Any], **body: Any) -> Any:
    return await env.client.post(
        f"{env.root}/nodes",
        json={"node_type_key": nt["key"], "display_name": "Demo PM", **body},
        headers=env.editor.headers,
    )


async def _patch(env: Env, node: dict[str, Any], **body: Any) -> Any:
    return await env.client.patch(
        f"{env.root}/nodes/{node['id']}",
        json=body,
        headers={**env.editor.headers, "If-Match": f'"{node["version"]}"'},
    )


async def test_temporal_value_carries_validity(env: Env) -> None:
    nt = await _person_type(env)
    r = await _create(
        env,
        nt,
        properties={"title": _text("Programme lead"), "budget": _text("Synthetic")},
        property_validity={"title": SINCE_MARCH},
    )
    assert r.status_code == 201, r.text
    props = r.json()["properties"]
    assert props["title"]["validity"] == SINCE_MARCH
    assert "validity" not in props["budget"]
    # A temporal value written without validity is unknown -> open.
    r = await _create(env, nt, properties={"title": _text("Advisor")}, acknowledge_duplicates=True)
    assert r.json()["properties"]["title"]["validity"] == UNKNOWN_OPEN
    for validity, loc_key, code in (
        ({"budget": SINCE_MARCH}, "budget", "not_temporal"),
        ({"nickname": SINCE_MARCH}, "nickname", "unknown_property"),
    ):
        r = await _create(
            env,
            nt,
            properties={"title": _text("Lead"), "budget": _text("Synthetic")},
            property_validity=validity,
            acknowledge_duplicates=True,
        )
        assert r.status_code == 422, r.text
        assert r.json()["errors"][0]["code"] == code
        assert r.json()["errors"][0]["loc"] == ["property_validity", loc_key]
    r = await _create(
        env, nt, property_validity={"title": SINCE_MARCH}, acknowledge_duplicates=True
    )
    assert r.status_code == 422
    assert r.json()["errors"][0] == {
        "loc": ["property_validity", "title"],
        "code": "validity_without_value",
        "msg": r.json()["errors"][0]["msg"],
    }
    bad = {"from": {"date": "2026-03-02", "precision": "month"}, "to": {"status": "open"}}
    r = await _create(
        env,
        nt,
        properties={"title": _text("Lead")},
        property_validity={"title": bad},
        acknowledge_duplicates=True,
    )
    assert r.status_code == 422
    assert r.json()["errors"][0]["code"] == "invalid_date"
    assert r.json()["errors"][0]["loc"][:4] == ["body", "property_validity", "title", "from"]


async def test_update_validity_alone_supersedes_value(env: Env, owner_db: OwnerDB) -> None:
    nt = await _person_type(env)
    node = (
        await _create(
            env, nt, properties={"title": _text("Programme lead")},
            property_validity={"title": SINCE_MARCH},
        )
    ).json()  # fmt: skip
    before = node["properties"]["title"]
    r = await _patch(env, node, property_validity={"title": UNTIL_JUNE})
    assert r.status_code == 200, r.text
    updated = r.json()
    after = updated["properties"]["title"]
    assert after["id"] != before["id"] and after["value"] == "Programme lead"
    assert after["validity"] == UNTIL_JUNE and after["version"] == before["version"] + 1
    assert updated["version"] == node["version"] + 1
    rows = await owner_db.fetch(
        "SELECT field_keys FROM audit_event WHERE command = 'graph.update_node' "
        "ORDER BY occurred_at, id",
        workspace_id=uuid.UUID(env.ws),
    )
    assert "title" in list(rows[-1]["field_keys"])
    old = await owner_db.fetch(
        "SELECT lifecycle, superseded_by_id FROM property_value WHERE id = :id",
        {"id": uuid.UUID(before["id"])},
        workspace_id=uuid.UUID(env.ws),
    )
    assert old == [{"lifecycle": "superseded", "superseded_by_id": uuid.UUID(after["id"])}]
    # Same validity again: a no-op (no version bump).
    r = await _patch(env, updated, property_validity={"title": UNTIL_JUNE})
    assert r.status_code == 200 and r.json()["version"] == updated["version"]
    # A new value alone keeps the validity.
    r = await _patch(env, updated, properties={"title": _text("Sponsor")})
    assert r.status_code == 200, r.text
    kept = r.json()["properties"]["title"]
    assert kept["value"] == "Sponsor" and kept["validity"] == UNTIL_JUNE
    # Clearing the value while setting a validity is validity_without_value.
    r = await _patch(
        env, r.json(), properties={"title": None}, property_validity={"title": SINCE_MARCH}
    )
    assert r.status_code == 422
    assert r.json()["errors"][0]["code"] == "validity_without_value"
    # Validity for a property without an active value is validity_without_value.
    bare = (
        await _create(env, nt, display_name="Demo FDE A", properties={"budget": _text("x")})
    ).json()
    r = await _patch(env, bare, property_validity={"title": SINCE_MARCH})
    assert r.status_code == 422
    assert r.json()["errors"][0]["loc"] == ["property_validity", "title"]
    r = await _patch(env, bare, property_validity={"budget": SINCE_MARCH})
    assert r.status_code == 422 and r.json()["errors"][0]["code"] == "not_temporal"


async def test_non_temporal_values_have_no_validity_key(env: Env) -> None:
    nt = await _person_type(env)
    node = (
        await _create(
            env, nt, properties={"title": _text("Lead"), "budget": _text("Synthetic")},
        )
    ).json()  # fmt: skip
    r = await env.client.get(f"{env.root}/nodes/{node['id']}", headers=env.viewer.cookies)
    props = r.json()["properties"]
    assert "validity" not in props["budget"]
    assert props["title"]["validity"] == UNKNOWN_OPEN
    r = await env.client.get(
        f"{env.root}/nodes",
        params={"type": nt["key"], "with_properties": "true"},
        headers=env.viewer.cookies,
    )
    item = r.json()["items"][0]["properties"]
    assert "validity" not in item["budget"] and item["title"]["validity"] == UNKNOWN_OPEN
