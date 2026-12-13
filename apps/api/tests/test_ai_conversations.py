"""Saved chat is scoped to one member and workspace, independently of Change Sets."""

from uuid import uuid4

from httpx import AsyncClient

from tests.conftest import create_test_session
from tests.test_ai_pilot import _seed
from tests.test_workspaces import create_ws


async def test_chat_history_restore_isolation_and_reset(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    path = f"{root}/ai/chat/history"
    initial = await client.get(path, headers=admin.cookies)
    assert initial.json() == {"generation": 0, "turns": []}
    assert initial.headers["cache-control"] == "no-store"

    question = {
        "request": "Who leads Education Ontology?",
        "request_id": str(uuid4()),
        "history_generation": 0,
    }
    answer = await client.post(f"{root}/ai/chat", headers=admin.headers, json=question)
    assert answer.status_code == 200, answer.text
    retry = await client.post(f"{root}/ai/chat", headers=admin.headers, json=question)
    assert retry.json() == answer.json()

    different = await client.post(
        f"{root}/ai/chat", headers=admin.headers, json={**question, "request": "Who leads Demo PM?"}
    )
    assert different.status_code == 409
    note = "Action: Demo FDE A to Check the approval route by 2027-01-15."
    draft = await client.post(
        f"{root}/ai/chat",
        headers=admin.headers,
        json={**question, "request": note, "request_id": str(uuid4())},
    )
    assert draft.status_code == 200, draft.text
    draft_id = draft.json()["draft"]["change_set_id"]
    restored = await client.get(path, headers=admin.cookies)
    said, captured = restored.json()["turns"]
    assert said["result"] == answer.json()
    assert captured["message"] == "Meeting notes"
    assert note not in restored.text
    assert captured["result"]["draft"]["change_set_id"] == draft_id

    viewer = await create_test_session("history-viewer@synthetic.test")
    foreign = await client.get(path, headers=viewer.cookies)
    assert foreign.status_code == 404
    joined = await client.post(
        f"{root}/members",
        headers=admin.headers,
        json={"email": viewer.email, "role": "viewer", "reason": "Chat history test"},
    )
    assert joined.status_code == 201
    assert (await client.get(path, headers=viewer.cookies)).json()["turns"] == []
    personal = await client.post(f"{root}/ai/chat", headers=viewer.headers, json=question)
    assert personal.status_code == 200, personal.text
    other = await create_ws(client, admin)
    assert (
        await client.get(f"/api/v1/workspaces/{other}/ai/chat/history", headers=admin.cookies)
    ).json()["turns"] == []

    assert (await client.delete(path, headers=admin.cookies)).status_code == 403
    cleared = await client.delete(path, headers=admin.headers)
    assert cleared.json() == {"generation": 1, "turns": []}
    assert (await client.get(path, headers=viewer.cookies)).json()["turns"][0]["id"] == question[
        "request_id"
    ]
    assert (
        await client.get(f"{root}/change-sets/{draft_id}", headers=admin.cookies)
    ).status_code == 200
    stale = await client.post(f"{root}/ai/chat", headers=admin.headers, json=question)
    assert stale.status_code == 409
    assert (await client.get(path, headers=admin.cookies)).json()["turns"] == []
