"""Configurable node appearance on node types: defaults, set, reset, validation, roles, audit."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from tests.conftest import create_test_session
from tests.helpers import OwnerDB
from tests.test_nodes import Env
from tests.test_workspaces import create_ws

DEFAULTS = {
    "shape": "circle",
    "size": "medium",
    "border": "none",
    "fill": "solid",
    "show_label": True,
    "show_secondary_label": True,
}


@pytest.fixture
async def env(client: AsyncClient) -> Env:
    admin = await create_test_session("appearance-admin@synthetic.test")
    editor = await create_test_session("appearance-editor@synthetic.test")
    ws = await create_ws(client, admin)
    r = await client.post(
        f"/api/v1/workspaces/{ws}/members",
        json={"email": editor.email, "role": "editor", "reason": "Synthetic setup"},
        headers=admin.headers,
    )
    assert r.status_code == 201, r.text
    return Env(client, admin, editor, ws)


async def _type(env: Env, **body: Any) -> dict[str, Any]:
    r = await env.admin_post("/node-types", {"label": "Synthetic Look", **body})
    assert r.status_code == 201, r.text
    return r.json()


async def test_existing_and_new_types_get_the_default_appearance(env: Env) -> None:
    nt = await _type(env)
    assert nt["appearance"] == DEFAULTS
    listed = (await env.client.get(f"{env.root}/node-types", headers=env.admin.headers)).json()
    assert all(t["appearance"] == DEFAULTS for t in listed if t["key"] != "synthetic_look")


async def test_appearance_is_set_on_create_changed_and_reset(env: Env, owner_db: OwnerDB) -> None:
    nt = await _type(env, appearance={"shape": "hexagon", "size": "large", "fill": "tinted"})
    assert nt["appearance"] == {**DEFAULTS, "shape": "hexagon", "size": "large", "fill": "tinted"}
    r = await env.admin_patch(
        f"/node-types/{nt['id']}",
        {"appearance": {"shape": "diamond", "border": "dashed", "show_label": False}},
        nt["version"],
    )
    assert r.status_code == 200, r.text
    changed = r.json()
    assert changed["appearance"] == {
        **DEFAULTS,
        "shape": "diamond",
        "border": "dashed",
        "show_label": False,
    }
    r = await env.admin_patch(f"/node-types/{nt['id']}", {"appearance": None}, changed["version"])
    assert r.status_code == 200, r.text
    assert r.json()["appearance"] == DEFAULTS
    audit = await owner_db.fetch(
        "SELECT field_keys FROM audit_event WHERE command = 'ontology.update_node_type' "
        "ORDER BY occurred_at",
        workspace_id=uuid.UUID(env.ws),
    )
    assert [a["field_keys"] for a in audit] == [["appearance"], ["appearance"]]


@pytest.mark.parametrize(
    "appearance",
    [{"shape": "star"}, {"size": "huge"}, {"fill": "gradient"}, {"border": "dotted"}, {"x": 1}],
)
async def test_unknown_appearance_values_are_refused(env: Env, appearance: dict[str, Any]) -> None:
    r = await env.admin_post("/node-types", {"label": "Synthetic Bad", "appearance": appearance})
    assert r.status_code == 422, r.text


async def test_an_editor_cannot_change_a_types_appearance(env: Env) -> None:
    nt = await _type(env)
    r = await env.client.patch(
        f"{env.root}/node-types/{nt['id']}",
        json={"appearance": {"shape": "square"}},
        headers={**env.editor.headers, "If-Match": f'"{nt["version"]}"'},
    )
    assert r.status_code == 403, r.text


async def test_a_foreign_workspaces_type_is_not_found(env: Env, client: AsyncClient) -> None:
    nt = await _type(env)
    other = await create_test_session("appearance-other@synthetic.test")
    foreign = await create_ws(client, other)
    r = await client.patch(
        f"/api/v1/workspaces/{foreign}/node-types/{nt['id']}",
        json={"appearance": {"shape": "square"}},
        headers={**other.headers, "If-Match": f'"{nt["version"]}"'},
    )
    assert r.status_code == 404, r.text
