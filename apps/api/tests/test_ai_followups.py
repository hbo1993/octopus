"""Chat resolves draft references inside the user's workspace and revision."""

from typing import Any
from uuid import uuid4

from httpx import AsyncClient, Response

from tests.conftest import SignedInUser, create_test_session
from tests.test_ai_deals import _apply
from tests.test_ai_pilot import _seed


async def _send(
    client: AsyncClient,
    root: str,
    actor: SignedInUser,
    message: str,
    draft: dict[str, Any] | None = None,
    *,
    request_id: str | None = None,
) -> Response:
    body: dict[str, Any] = {"request": message, "request_id": request_id or str(uuid4())}
    if draft:
        body["draft_context"] = {
            "change_set_id": draft["change_set_id"],
            "fingerprint": draft["fingerprint"],
        }
    return await client.post(f"{root}/ai/chat", headers=actor.headers, json=body)


async def test_review_revised_task_in_existing_draft(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    quote = "Action: Demo FDE A to Confirm buying process by 2027-01-15."
    first = await _send(client, root, admin, quote)
    receipt = first.json()["draft"]
    url = f"{root}/change-sets/{receipt['change_set_id']}"
    original = (await client.get(url, headers=admin.cookies)).json()
    change = "Assign that task to Demo PM instead"
    request_id = str(uuid4())
    followup = await _send(client, root, admin, change, receipt, request_id=request_id)
    assert followup.status_code == 200, followup.text
    revised = followup.json()["draft"]
    assert revised["change_set_id"] == receipt["change_set_id"]
    assert revised["fingerprint"] != receipt["fingerprint"]
    replay = await _send(client, root, admin, change, receipt, request_id=request_id)
    assert replay.json() == followup.json()

    stale = await _send(client, root, admin, "Assign that task to Demo FDE B", receipt)
    assert stale.status_code == 409, stale.text
    due = await _send(client, root, admin, "Make that task due on 2027-02-01", revised)
    assert due.status_code == 200, due.text
    ready = (await client.get(url, headers=admin.cookies)).json()
    assert ready["fingerprint"] == due.json()["draft"]["fingerprint"]
    (item,) = ready["items"]
    assert item["id"] == original["items"][0]["id"]
    assert ready["labels"]["nodes"][item["assignee"]["id"]] == "Demo PM"
    assert item["due_on"] == "2027-02-01"
    assert item["source_span"] == original["items"][0]["source_span"]
    assert item["source_span"]["quote"] == quote
    assert (await client.get(f"{root}/tasks", headers=admin.cookies)).json() == []
    await _apply(client, root, admin, ready)
    (task,) = (await client.get(f"{root}/tasks", headers=admin.cookies)).json()
    assert task["assignee_name"] == "Demo PM"
    assert task["due_on"] == "2027-02-01"
    closed = await _send(client, root, admin, change, due.json()["draft"])
    assert closed.json()["kind"] == "clarification"
    assert "already been reviewed" in closed.json()["message"]


async def test_followup_requires_an_unambiguous_task_and_own_proposal(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    change = "Assign that task to Demo PM instead"
    absent = await _send(client, root, admin, change)
    assert absent.json()["kind"] == "clarification"
    first = await _send(
        client,
        root,
        admin,
        ("Create a task named Review criteria and create a task named Confirm funding"),
    )
    receipt = first.json()["draft"]
    ambiguous = await _send(client, root, admin, change, receipt)
    assert ambiguous.json()["message"] == "Name the draft task you want to change."
    named = await _send(client, root, admin, "Assign task Confirm funding to Demo PM", receipt)
    assert named.json()["kind"] == "draft"

    editor = await create_test_session("other-follow-up@synthetic.test")
    member = await client.post(
        f"{root}/members",
        headers=admin.headers,
        json={"email": editor.email, "role": "editor", "reason": "Follow-up test"},
    )
    assert member.status_code == 201
    assert (
        await _send(client, root, editor, "Assign task Confirm funding to Demo FDE B", receipt)
    ).status_code == 404


async def test_opportunity_followup_explains_note_evidence(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    pain = "Education Ontology pain: Manual reviews."
    sponsor = "Education Ontology potential sponsor: Demo PM."
    proposal = await _send(client, root, admin, f"{pain}\n{sponsor}")
    draft = proposal.json()["draft"]
    explanation = await _send(
        client, root, admin, "Show me why you proposed that opportunity", draft
    )
    assert explanation.status_code == 200, explanation.text
    answer = explanation.json()
    assert answer["kind"] == "draft_explanation"
    assert answer["title"] == "Education Ontology follow-up"
    assert answer["passages"] == [pain, sponsor]
    assert [source["id"] for source in answer["sources"]] == draft["evidence_node_ids"]
    assert [source["label"] for source in answer["sources"]] == ["Education Ontology", "Demo PM"]
    assert answer["open_questions"]
