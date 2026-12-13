"""Meeting notes retain evidence and stage opportunity suggestions for approval."""

from uuid import uuid4

from httpx import AsyncClient

from tests.test_ai_deals import _apply, _draft
from tests.test_ai_pilot import _seed


async def test_review_note_actions_and_graph_backed_suggestion(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    note = (
        "  - Decision: Create a Person named Demo Analyst.\n"
        "Action: Demo FDE A to Confirm buying process for Education Ontology Extension "
        "by 2027-01-15.\n"
        "Education Ontology Extension's decision process is Board review.\n"
        "Education Ontology pain: Manual reviews.\n"
        "Education Ontology potential sponsor: Demo PM.\n"
        "Education Ontology upcoming decision: January board review."
    )
    body = {"request": note, "request_id": str(uuid4())}
    response = await client.post(f"{root}/ai/chat", headers=admin.headers, json=body)
    assert response.status_code == 200, response.text
    receipt = response.json()["draft"]
    assert receipt["ignored_lines"] == 0
    retry = await client.post(f"{root}/ai/chat", headers=admin.headers, json=body)
    assert retry.json() == response.json()
    draft = (
        await client.get(f"{root}/change-sets/{receipt['change_set_id']}", headers=admin.cookies)
    ).json()
    entity, task, updated, suggestion = draft["items"]
    assert entity["node"]["display_name"] == "Demo Analyst"
    assert task["title"] == "Confirm buying process"
    assert task["due_on"] == "2027-01-15"
    assert task["related"]["id"] == updated["node"]["id"]
    assert updated["notes"]["decision_process"] == "Board review"
    assert suggestion["display_name"] == "Education Ontology follow-up"
    assert suggestion["champion"] == []
    assert [draft["labels"]["nodes"][node] for node in receipt["evidence_node_ids"]] == [
        "Education Ontology",
        "Demo PM",
    ]
    assert len(suggestion["supporting_spans"]) == 2
    for item in draft["items"]:
        for span in [item["source_span"], *item["supporting_spans"]]:
            assert note[span["start"] : span["end"]] == span["quote"]

    search = {"q": suggestion["display_name"]}
    missing = await client.get(f"{root}/nodes", params=search, headers=admin.cookies)
    assert missing.json()["items"] == []
    applied = await _apply(client, root, admin, draft)
    assert len(applied["application"]["effects"]) == 4
    found = await client.get(f"{root}/nodes", params=search, headers=admin.cookies)
    (created,) = found.json()["items"]
    node = (await client.get(f"{root}/nodes/{created['id']}", headers=admin.cookies)).json()
    assert node["claim"]["origin"] == "ai_inferred"
    assert node["claim"]["evidence_count"] == 3
    opportunity = (
        await client.get(f"{root}/opportunities/{created['id']}", headers=admin.cookies)
    ).json()
    assert opportunity["notes"]["identify_pain"] == "Manual reviews"
    assert opportunity["champion"] == []

    retry = await client.post(
        f"{root}/ai/chat", headers=admin.headers, json={**body, "request_id": str(uuid4())}
    )
    assert retry.status_code == 200, retry.text
    next_draft = (
        await client.get(
            f"{root}/change-sets/{retry.json()['draft']['change_set_id']}", headers=admin.cookies
        )
    ).json()
    assert all(item["action"] != "create_opportunity" for item in next_draft["items"])


async def test_conflicting_notes_exclude_the_disputed_change(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    first = "Demo PM is now the Delivery Coordinator."
    second = "Demo PM is now the Procurement Lead."
    draft = await _draft(
        client, root, admin, f"{first}\n{second}\nDecision: Create a Person named Demo Analyst."
    )
    assert [item["action"] for item in draft["items"]] == ["create_node"]
    (conflict,) = draft["labels"]["capture_conflicts"]
    assert [span["quote"] for span in conflict["quotes"]] == [first, second]
    await _apply(client, root, admin, draft)
    (person,) = (
        await client.get(f"{root}/nodes", params={"q": "Demo PM"}, headers=admin.cookies)
    ).json()["items"]
    detail = (await client.get(f"{root}/nodes/{person['id']}", headers=admin.cookies)).json()
    assert detail["properties"]["role"]["value"] == "Project Manager"
    clarification = await client.post(
        f"{root}/ai/chat",
        headers=admin.headers,
        json={"request": f"{first}\n{second}", "request_id": str(uuid4())},
    )
    assert clarification.status_code == 200, clarification.text
    assert clarification.json()["kind"] == "clarification"
    assert first in clarification.json()["message"]
    assert second in clarification.json()["message"]
