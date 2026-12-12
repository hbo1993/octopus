"""Reviewed opportunity and task writes share the existing workspace transaction."""

from datetime import date
from typing import Any
from uuid import uuid4

from httpx import AsyncClient

from tests.conftest import SignedInUser, create_test_session
from tests.test_ai_pilot import _seed
from tests.test_workspaces import create_ws


async def _draft(
    client: AsyncClient, root: str, actor: SignedInUser, request: str
) -> dict[str, Any]:
    response = await client.post(
        f"{root}/ai/chat",
        headers=actor.headers,
        json={"request": request, "request_id": str(uuid4())},
    )
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["kind"] == "draft", result
    detail = await client.get(
        f"{root}/change-sets/{result['draft']['change_set_id']}", headers=actor.cookies
    )
    assert detail.status_code == 200, detail.text
    return detail.json()


async def _apply(
    client: AsyncClient,
    root: str,
    actor: SignedInUser,
    draft: dict[str, Any],
    approved: list[str] | None = None,
) -> dict[str, Any]:
    response = await client.post(
        f"{root}/change-sets/{draft['id']}/apply",
        json={
            "fingerprint": draft["fingerprint"],
            "approve": approved
            if approved is not None
            else [item["id"] for item in draft["items"]],
        },
        headers=actor.headers,
    )
    assert response.status_code == 200, response.text
    return response.json()


async def _undo(
    client: AsyncClient, root: str, actor: SignedInUser, applied: dict[str, Any]
) -> None:
    response = await client.post(
        f"{root}/change-sets/{applied['id']}/undo",
        json={"fingerprint": applied["undo_fingerprint"]},
        headers=actor.headers,
    )
    assert response.status_code == 200, response.text


async def test_chat_reviews_new_opportunity_and_linked_task_together(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    draft = await _draft(
        client,
        root,
        admin,
        "Create an opportunity named DGE Renewal, set its pain to Manual validation, "
        "set its champion to Demo PM, set its economic buyer to Demo FDE B, and "
        "create a task named Confirm buying process for it assigned to Demo FDE A due on Friday",
    )
    opportunity, task = draft["items"]
    assert opportunity["action"] == "create_opportunity"
    assert opportunity["notes"]["identify_pain"] == "Manual validation"
    assert task["related"] == {"kind": "temporary", "id": opportunity["id"]}
    assert date.fromisoformat(task["due_on"]).weekday() == 4
    assert (await client.get(f"{root}/tasks", headers=admin.cookies)).json() == []
    missing = await client.get(f"{root}/nodes", params={"q": "DGE Renewal"}, headers=admin.cookies)
    assert missing.json()["items"] == []

    applied = await _apply(client, root, admin, draft)
    assert await _apply(client, root, admin, draft) == applied
    op_effect, task_effect = applied["application"]["effects"]
    detail = (
        await client.get(f"{root}/opportunities/{op_effect['id']}", headers=admin.cookies)
    ).json()
    assert detail["notes"]["identify_pain"] == "Manual validation"
    assert [person["display_name"] for person in detail["champion"]] == ["Demo PM"]
    assert [person["display_name"] for person in detail["economic_buyer"]] == ["Demo FDE B"]
    [stored_task] = (await client.get(f"{root}/tasks", headers=admin.cookies)).json()
    assert stored_task["assignee_name"] == "Demo FDE A"
    assert stored_task["related_node_id"] == op_effect["id"]
    assert stored_task["id"] == task_effect["id"]

    status = await _draft(client, root, admin, "Mark task Confirm buying process done")
    changed = await _apply(client, root, admin, status)
    assert (await client.get(f"{root}/tasks", headers=admin.cookies)).json()[0]["status"] == "done"
    await _undo(client, root, admin, changed)
    assert (await client.get(f"{root}/tasks", headers=admin.cookies)).json()[0]["status"] == "open"


async def test_changes_cannot_apply_when_transitive_dependencies_are_rejected(
    client: AsyncClient,
) -> None:
    root, admin = await _seed(client)
    draft = await _draft(
        client,
        root,
        admin,
        "Create a Person named Taylor, create an opportunity named New Deal, "
        "set its champion to Taylor, and create a task named Call Sponsor for the opportunity",
    )
    _, opportunity, task = draft["items"]
    result = await _apply(client, root, admin, draft, [opportunity["id"], task["id"]])
    assert result["status"] == "rejected"
    assert result["application"]["blocked"] == [opportunity["id"], task["id"]]
    assert (await client.get(f"{root}/tasks", headers=admin.cookies)).json() == []


async def test_update_medpicc_and_task_tenant_access(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    draft = await _draft(
        client,
        root,
        admin,
        "Set Education Ontology Extension's Decision process to Review in January",
    )
    [item] = draft["items"]
    op_id = item["node"]["id"]
    applied = await _apply(client, root, admin, draft)
    url = f"{root}/opportunities/{op_id}"
    detail = (await client.get(url, headers=admin.cookies)).json()
    assert detail["notes"]["decision_process"] == "Review in January"
    assert detail["champion"][0]["display_name"] == "Demo PM"
    await _undo(client, root, admin, applied)
    assert (await client.get(url, headers=admin.cookies)).json()["notes"]["decision_process"] == ""

    other = await create_test_session("task-outsider@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, other)}"
    response = await client.post(
        f"{other_root}/tasks",
        json={"title": "Foreign link", "related_node_id": op_id},
        headers=other.headers,
    )
    assert response.status_code == 404
    assert (await client.get(f"{root}/tasks", headers=other.cookies)).status_code == 404
