"""Members who haven't said which person record is them see a "pick your record" task.

Product owner, 2026-12-25: if "me" isn't set, it is a task in my tasks. The task is computed for
the reader only (never stored), so any role can complete it by picking a record, and it is never
shown to anyone else.
"""

from __future__ import annotations

from httpx import AsyncClient

from tests.conftest import create_test_session
from tests.test_membership import add_member
from tests.test_workspaces import create_ws


def _picks(tasks: list[dict[str, object]]) -> list[dict[str, object]]:
    return [t for t in tasks if t["kind"] == "pick_self_node"]


async def test_each_member_sees_only_their_own_pick_task_until_they_pick(
    client: AsyncClient,
) -> None:
    admin = await create_test_session("pick-admin@synthetic.test", "Pick Admin")
    viewer = await create_test_session("pick-viewer@synthetic.test", "Pick Viewer")
    ws = await create_ws(client, admin)
    root = f"/api/v1/workspaces/{ws}"
    await add_member(client, ws, admin, viewer, "viewer")

    mine = _picks((await client.get(f"{root}/tasks", headers=admin.cookies)).json())
    assert len(mine) == 1
    (task,) = mine
    assert task["title"] == "Pick the person record that is you"
    assert task["status"] == "open" and task["assignee_name"] == "Pick Admin"
    assert task["assignee_user_id"] is not None and task["related_node_id"] is None
    theirs = _picks((await client.get(f"{root}/tasks", headers=viewer.cookies)).json())
    assert len(theirs) == 1 and theirs[0]["assignee_name"] == "Pick Viewer"
    assert theirs[0]["id"] != task["id"]

    # Picking a record (here the admin creates their own person) completes it; the viewer's stays.
    types = (await client.get(f"{root}/node-types", headers=admin.cookies)).json()
    person = next(t for t in types if t["is_person"])
    created = await client.post(
        f"{root}/nodes",
        json={"node_type_key": person["key"], "display_name": "Pick Admin", "mode": "active"},
        headers=admin.headers,
    )
    assert created.status_code == 201, created.text
    linked = await client.put(
        f"{root}/me/node", json={"node_id": created.json()["id"]}, headers=admin.headers
    )
    assert linked.status_code == 200, linked.text
    assert _picks((await client.get(f"{root}/tasks", headers=admin.cookies)).json()) == []
    assert len(_picks((await client.get(f"{root}/tasks", headers=viewer.cookies)).json())) == 1

    # A viewer can complete their own task too: picking is not an editing action.
    other = await client.post(
        f"{root}/nodes",
        json={"node_type_key": person["key"], "display_name": "Pick Viewer", "mode": "active"},
        headers=admin.headers,
    )
    assert other.status_code == 201, other.text
    picked = await client.put(
        f"{root}/me/node", json={"node_id": other.json()["id"]}, headers=viewer.headers
    )
    assert picked.status_code == 200, picked.text
    assert _picks((await client.get(f"{root}/tasks", headers=viewer.cookies)).json()) == []

    # It is not a stored task: it can't be edited through the tasks API.
    edit = await client.patch(
        f"{root}/tasks/{task['id']}",
        json={"title": "x", "expected_version": 1},
        headers=admin.headers,
    )
    assert edit.status_code == 404
