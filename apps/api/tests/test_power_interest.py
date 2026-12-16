"""Power / interest: an opt-in flag on a node type and one optional value per node."""

import uuid
from typing import Any

from httpx import AsyncClient

from tests.conftest import create_test_session
from tests.helpers import Env, OwnerDB
from tests.test_ai_conversations import (  # pyright: ignore[reportPrivateUsage]
    Scripted,
    _apply,
    _seed,
    _stage,
)
from tests.test_ai_conversations import agent as agent
from tests.test_relationships import env as env
from tests.test_workspaces import create_ws


async def _type(env: Env, label: str = "Person", **flag: bool) -> dict[str, Any]:
    return await env.admin_post("/node-types", {"label": label, **flag})


async def _patch(env: Env, node: dict[str, Any], body: dict[str, Any], who: str = "editor") -> Any:
    return await env.client.patch(
        f"{env.root}/nodes/{node['id']}",
        json=body,
        headers={**getattr(env, who).headers, "If-Match": f'"{node["version"]}"'},
    )


async def _set_flag(env: Env, node_type: dict[str, Any], on: bool, who: str = "admin") -> Any:
    return await env.client.patch(
        f"{env.root}/node-types/{node_type['id']}",
        json={"has_power_interest": on},
        headers={**getattr(env, who).headers, "If-Match": f'"{node_type["version"]}"'},
    )


async def test_flag_is_off_by_default_and_admin_only(env: Env) -> None:
    person = await _type(env)
    assert person["has_power_interest"] is False
    denied = await _set_flag(env, person, True, who="editor")
    assert denied.status_code == 403, denied.text
    enabled = await _set_flag(env, person, True)
    assert enabled.status_code == 200, enabled.text
    assert enabled.json()["has_power_interest"] is True
    created = await _type(env, "Stakeholder", has_power_interest=True)
    assert created["has_power_interest"] is True


async def test_values_are_rejected_unless_enabled_and_known(env: Env) -> None:
    plain = await _type(env, "Organization")
    response = await env.client.post(
        f"{env.root}/nodes",
        headers=env.editor.headers,
        json={"node_type_key": plain["key"], "display_name": "Acme", "power_interest": "monitor"},
    )
    assert response.status_code == 422, response.text
    assert response.json()["code"] == "power_interest_not_enabled"
    acme = await env.node(plain["key"], "Acme")
    assert acme["power_interest"] is None
    refused = await _patch(env, acme, {"power_interest": "monitor"})
    assert refused.status_code == 422 and refused.json()["code"] == "power_interest_not_enabled"

    person = await _type(env, has_power_interest=True)
    unknown = await env.client.post(
        f"{env.root}/nodes",
        headers=env.editor.headers,
        json={"node_type_key": person["key"], "display_name": "Ada", "power_interest": "high"},
    )
    assert unknown.status_code == 422, unknown.text


async def test_set_change_clear_with_audit(env: Env, owner_db: OwnerDB) -> None:
    person = await _type(env, has_power_interest=True)
    created = await env.client.post(
        f"{env.root}/nodes",
        headers=env.editor.headers,
        json={
            "node_type_key": person["key"],
            "display_name": "Ada",
            "power_interest": "keep_informed",
        },
    )
    assert created.status_code == 201, created.text
    ada = created.json()
    assert ada["power_interest"] == "keep_informed"

    changed = await _patch(env, ada, {"power_interest": "manage_closely"})
    assert changed.status_code == 200, changed.text
    assert changed.json()["power_interest"] == "manage_closely"
    kept = await _patch(env, changed.json(), {"display_name": "Ada L."})
    assert kept.json()["power_interest"] == "manage_closely"  # omitted keeps the value
    cleared = await _patch(env, kept.json(), {"power_interest": "clear"})
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["power_interest"] is None
    same = await _patch(env, cleared.json(), {"power_interest": "clear"})
    assert same.json()["version"] == cleared.json()["version"]  # no change, no new version

    audit = await owner_db.fetch(
        "SELECT * FROM audit_event "
        "WHERE command IN ('graph.create_node', 'graph.update_node') ORDER BY occurred_at, id",
        None,
        uuid.UUID(env.ws),
    )
    keys = [list(row["field_keys"]) for row in audit]
    assert keys[0][-1] == "power_interest"
    assert keys[1:] == [["power_interest"], ["display_name"], ["power_interest"]]
    dump = repr(audit)
    for value in ("keep_informed", "manage_closely"):
        assert value not in dump  # audit holds field keys, never values


async def test_turning_the_flag_off_hides_but_keeps_values(env: Env) -> None:
    person = await _type(env, has_power_interest=True)
    ada = await env.node(person["key"], "Ada")
    ada = (await _patch(env, ada, {"power_interest": "keep_satisfied"})).json()
    off = await _set_flag(env, person, False)
    assert off.status_code == 200, off.text
    hidden = await env.client.get(f"{env.root}/nodes/{ada['id']}", headers=env.viewer.cookies)
    assert hidden.json()["power_interest"] is None
    # A hidden value cannot be cleared unseen.
    cleared = await _patch(env, hidden.json(), {"power_interest": "clear"})
    assert cleared.status_code == 422 and cleared.json()["code"] == "power_interest_not_enabled"
    on = await _set_flag(env, off.json(), True)
    assert on.status_code == 200, on.text
    shown = await env.client.get(f"{env.root}/nodes/{ada['id']}", headers=env.viewer.cookies)
    assert shown.json()["power_interest"] == "keep_satisfied"


async def test_roles_graph_read_and_workspace_isolation(env: Env, client: AsyncClient) -> None:
    person = await _type(env, has_power_interest=True)
    ada = await env.node(person["key"], "Ada")
    viewer_edit = await _patch(env, ada, {"power_interest": "monitor"}, who="viewer")
    assert viewer_edit.status_code == 403, viewer_edit.text
    ada = (await _patch(env, ada, {"power_interest": "monitor"})).json()

    graph = await env.client.get(
        f"{env.root}/graph/neighbourhood", params={"focus": ada["id"]}, headers=env.viewer.cookies
    )
    assert graph.status_code == 200, graph.text
    (node,) = [n for n in graph.json()["nodes"] if n["id"] == ada["id"]]
    assert node["power_interest"] == "monitor"

    stranger = await create_test_session("power-interest-stranger@synthetic.test")
    await create_ws(client, stranger)
    foreign = f"{env.root}/nodes/{ada['id']}"
    assert (await client.get(foreign, headers=stranger.cookies)).status_code == 404
    write = await client.patch(
        foreign,
        json={"power_interest": "clear"},
        headers={**stranger.headers, "If-Match": f'"{ada["version"]}"'},
    )
    assert write.status_code == 404, write.text
    still = await env.client.get(foreign, headers=env.viewer.cookies)
    assert still.json()["power_interest"] == "monitor"


async def test_ai_proposes_power_interest_as_a_reviewed_change_set(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    types = (await client.get(f"{root}/node-types", headers=admin.cookies)).json()
    person = next(t for t in types if t["key"] == "person")
    enabled = await client.patch(
        f"{root}/node-types/{person['id']}",
        json={"has_power_interest": True},
        headers={**admin.headers, "If-Match": f'"{person["version"]}"'},
    )
    assert enabled.status_code == 200, enabled.text

    draft = await _stage(
        client,
        agent,
        root,
        admin,
        "Demo PM is high power and high interest",
        [{"kind": "set_power_interest", "name": "Demo PM", "value": "manage_closely"}],
    )
    (item,) = draft["items"]
    assert item["action"] == "edit_node_fields"
    assert item["power_interest"] == "manage_closely"
    node_url = f"{root}/nodes/{item['node']['id']}"
    before = (await client.get(node_url, headers=admin.cookies)).json()
    assert before["power_interest"] is None  # staged, not applied

    # A manual value set meanwhile makes the proposal stale; restage from the new state.
    earlier = await client.patch(
        node_url,
        json={"power_interest": "monitor", "mode": "active"},
        headers={**admin.headers, "If-Match": f'"{before["version"]}"'},
    )
    assert earlier.status_code == 200, earlier.text
    draft = await _stage(
        client,
        agent,
        root,
        admin,
        "Demo PM is now high power and high interest",
        [{"kind": "set_power_interest", "name": "Demo PM", "value": "manage_closely"}],
    )

    applied = await _apply(client, root, admin, draft)
    assert (await client.get(node_url, headers=admin.cookies)).json()[
        "power_interest"
    ] == "manage_closely"
    undo = await client.post(
        f"{root}/change-sets/{draft['id']}/undo",
        headers=admin.headers,
        json={"fingerprint": applied["undo_fingerprint"]},
    )
    assert undo.status_code == 200, undo.text
    restored = (await client.get(node_url, headers=admin.cookies)).json()
    assert restored["power_interest"] == "monitor"  # the earlier value, not just empty
