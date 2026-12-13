"""Grounded Q&A on synthetic data through the real API and database."""

from collections.abc import Sequence
from typing import Any

from fastapi import FastAPI
from httpx import AsyncClient, Response

from octopus.modules.ai.fake import FakeProvider
from octopus.modules.ai.schemas import Finding
from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB
from tests.test_workspaces import create_ws


async def _ask(
    client: AsyncClient,
    base: str,
    user: SignedInUser,
    question: str,
    **extras: Any,
) -> Response:
    return await client.post(
        f"{base}/ai/ask", headers=user.headers, json={"question": question, **extras}
    )


async def _seeded(client: AsyncClient) -> tuple[str, SignedInUser, str]:
    admin = await create_test_session("qa-admin@synthetic.test")
    ws = await create_ws(client, admin)
    root = f"/api/v1/workspaces/{ws}"
    response = await client.post(f"{root}/demo-seed", headers=admin.headers)
    assert response.status_code == 200, response.text
    return root, admin, response.json()["focus_node_id"]


async def test_cited_qa_and_unsupported_answers(client: AsyncClient) -> None:
    root, admin, focus_id = await _seeded(client)
    viewer = await create_test_session("qa-viewer@synthetic.test")
    member = await client.post(
        f"{root}/members",
        headers=admin.headers,
        json={"email": viewer.email, "role": "viewer", "reason": "Synthetic QA test"},
    )
    assert member.status_code == 201, member.text
    answer = await _ask(client, root, viewer, "Who leads Education Ontology?")
    assert answer.status_code == 200, answer.text
    assert answer.headers["Cache-Control"] == "no-store"
    response = answer.json()
    assert response["kind"] == "answer"
    (finding,) = response["findings"]
    (citation,) = finding["citations"]
    assert "Education Ontology led by Demo PM" in finding["statement"]
    assert "uncertain" in finding["statement"]
    assert citation["kind"] == "relationship"
    assert citation["claim_type"] == "fact"
    assert citation["focus_node_id"] == focus_id
    related = await client.get(f"{root}/relationships/{citation['id']}", headers=viewer.cookies)
    assert related.status_code == 200

    alias = await _ask(client, root, viewer, "What do we know about Delivery Engineer?")
    assert alias.status_code == 200, alias.text
    assert any("Demo FDE A" in row["statement"] for row in alias.json()["findings"])
    about = await _ask(
        client,
        root,
        viewer,
        "What do we know about this entity?",
        focus_node_id=focus_id,
        internal_only=True,
    )
    assert about.status_code == 200, about.text
    assert about.json()["scope"]["focus_name"] == "Education Ontology"
    assert about.json()["distribution"] == "internal_only"
    path = await _ask(client, root, viewer, "How are Demo FDE A and Service Operations connected?")
    assert path.status_code == 200, path.text
    assert path.json()["connection"]["from_id"]
    assert path.json()["connection"]["as_of"]
    assert path.json()["summary"] == ""
    assert any("validity dates uncertain" in row["statement"] for row in path.json()["findings"])
    assert all(row["citations"] for row in path.json()["findings"])

    for question, kind in (
        ("Who approves Education Ontology?", "unknown"),
        ("Create an entity named New Team", "unknown"),
        ("Tell me about the private motives of Demo PM", "decline"),
    ):
        reply = await _ask(client, root, viewer, question)
        assert reply.json()["kind"] == kind
        assert reply.json()["findings"] == []
    records = await client.get(f"{root}/nodes", params={"q": "New Team"}, headers=viewer.cookies)
    assert records.json()["items"] == []


async def test_qa_scope_and_internal_only(client: AsyncClient, owner_db: OwnerDB) -> None:
    root, admin, focus_id = await _seeded(client)
    outside = await create_test_session("qa-outside@synthetic.test")
    other = await create_ws(client, outside)
    assert (await _ask(client, root, outside, "Who leads Education Ontology?")).status_code == 404
    own_root = f"/api/v1/workspaces/{other}"
    unknown = await _ask(client, own_root, outside, "Who leads Education Ontology?")
    assert unknown.json()["kind"] == "unknown"
    assert "Demo PM" not in unknown.text
    foreign_focus = await _ask(
        client, own_root, outside, "Describe this entity", focus_node_id=focus_id
    )
    assert foreign_focus.status_code == 404
    csrf = await client.post(
        f"{root}/ai/ask", headers=admin.cookies, json={"question": "Who leads Education Ontology?"}
    )
    assert csrf.status_code == 403
    real = await owner_db.insert_workspace("Real flag test", admin.user_id, data_flag="real")
    refused = await _ask(client, f"/api/v1/workspaces/{real}", admin, "Describe any entity")
    assert refused.status_code == 403

    entity = await client.get(f"{root}/nodes/{focus_id}", headers=admin.cookies)
    updated = await client.patch(
        f"{root}/nodes/{focus_id}",
        json={"distribution": "internal_only"},
        headers={**admin.headers, "If-Match": f'"{entity.json()["version"]}"'},
    )
    assert updated.status_code == 200, updated.text
    answer = await _ask(client, root, admin, "Who leads Education Ontology?")
    assert answer.status_code == 200, answer.text
    assert answer.json()["distribution"] == "internal_only"


async def test_lead_connection_follow_up_and_opportunity_scope(client: AsyncClient) -> None:
    root, admin, focus_id = await _seeded(client)
    lead = (
        await _ask(client, root, admin, "Who leads this project?", focus_node_id=focus_id)
    ).json()
    lead_id = lead["follow_up_node_id"]
    assert lead_id and lead_id != focus_id

    path = await _ask(
        client, root, admin, "And how are they connected to Demo FDE B?", focus_node_id=lead_id
    )
    assert path.status_code == 200, path.text
    assert path.json()["connection"]["from_id"] == lead_id

    combined = await _ask(
        client,
        root,
        admin,
        "Who leads Education Ontology, and how are they connected to Demo FDE B?",
    )
    assert combined.status_code == 200, combined.text
    body = combined.json()
    assert body["connection"] == path.json()["connection"]
    assert body["findings"] == [*lead["findings"], *path.json()["findings"]]
    unresolved = await _ask(
        client,
        root,
        admin,
        "Who leads Education Ontology and how are they connected to Missing Team?",
    )
    assert unresolved.json()["connection"] is None
    assert unresolved.json()["findings"] == lead["findings"]
    assert "couldn't identify the connection target" in unresolved.json()["summary"]

    manager = await _ask(client, root, admin, "Who does Demo FDE A report to?")
    assert manager.json()["follow_up_node_id"] == lead_id
    assert "Demo FDE A reports to Demo PM" in manager.json()["findings"][0]["statement"]

    opportunity = await client.get(
        f"{root}/nodes", params={"q": "Education Ontology Extension"}, headers=admin.cookies
    )
    op_id = opportunity.json()["items"][0]["id"]
    champion = await _ask(client, root, admin, "Who is the champion?", focus_node_id=op_id)
    assert champion.status_code == 200, champion.text
    assert champion.json()["findings"][0]["statement"] == (
        "Demo PM is a recorded champion for Education Ontology Extension."
    )
    assert champion.json()["follow_up_node_id"] == lead_id
    assert {item["id"] for item in champion.json()["findings"][0]["citations"]} == {op_id, lead_id}


async def test_future_relationship_is_not_presented_as_current(client: AsyncClient) -> None:
    root, admin, focus_id = await _seeded(client)
    nodes = await client.get(f"{root}/nodes", params={"q": "Demo FDE B"}, headers=admin.cookies)
    future_lead = nodes.json()["items"][0]["id"]
    future = await client.post(
        f"{root}/relationships",
        headers=admin.headers,
        json={
            "relationship_type_key": "leads",
            "source_id": future_lead,
            "target_id": focus_id,
            "validity": {
                "from": {"date": "2099-01-01", "precision": "day"},
                "to": {"status": "open"},
            },
        },
    )
    assert future.status_code == 201, future.text
    answer = await _ask(client, root, admin, "Who leads Education Ontology?")
    assert answer.status_code == 200, answer.text
    assert "Demo FDE B" not in answer.text
    path = await _ask(client, root, admin, "How are Demo FDE B and Education Ontology connected?")
    assert path.status_code == 200, path.text
    assert all(
        citation["id"] != future.json()["id"]
        for finding in path.json()["findings"]
        for citation in finding["citations"]
    )


class BadCitationProvider(FakeProvider):
    async def select_findings(self, question: str, findings: Sequence[Finding]) -> Sequence[int]:
        findings[0].statement = "Fabricated answer"
        return [len(findings)]


async def test_provider_cannot_inject_findings(app: FastAPI, client: AsyncClient) -> None:
    root, admin, _ = await _seeded(client)
    app.state.llm_provider = BadCitationProvider()
    answer = await _ask(client, root, admin, "Who leads Education Ontology?")
    assert answer.status_code == 200, answer.text
    assert answer.json()["kind"] == "unknown"
    assert answer.json()["findings"] == []
    assert "Fabricated answer" not in answer.text


async def test_opportunity_brief_linked_tasks_and_evidence_stay_in_workspace(
    app: FastAPI, client: AsyncClient
) -> None:
    root, admin, project_id = await _seeded(client)
    opener = await client.get(f"{root}/nodes", params={"q": "Demo PM"}, headers=admin.cookies)
    champion_id = opener.json()["items"][0]["id"]
    created = await client.post(
        f"{root}/opportunities",
        json={
            "display_name": "Pilot Renewal",
            "notes": {
                "description": "Extend the scope of the pilot.",
                "identify_pain": "Manual reviews",
                "metrics": "Save 20 hours per month",
                "decision_criteria": "Existing workflow support",
                "decision_process": "Steering committee",
                "paper_process": "Purchase order",
                "competition": "Current tooling",
            },
            "champion": [champion_id],
            "economic_buyer": [champion_id],
        },
        headers=admin.headers,
    )
    assert created.status_code == 201, created.text
    op_id = created.json()["id"]
    for title, node in (("Prepare scope", op_id), ("Review unrelated project", project_id)):
        task = await client.post(
            f"{root}/tasks",
            json={
                "title": title,
                "related_node_id": node,
                "due_on": "2027-01-15",
                "assignee_id": champion_id,
            },
            headers=admin.headers,
        )
        assert task.status_code == 201, task.text
    attached = await client.post(
        f"{root}/evidence",
        json={
            "target": {"kind": "node", "id": op_id},
            "source_type": "note",
            "title": "Pilot sponsor interview",
            "body": "Raw notes stay in the evidence inspector.",
            "observed_on": "2026-12-01",
            "distribution": "internal_only",
        },
        headers=admin.headers,
    )
    assert attached.status_code == 201, attached.text

    viewer = await create_test_session("opportunity-viewer@synthetic.test")
    member = await client.post(
        f"{root}/members",
        headers=admin.headers,
        json={"email": viewer.email, "role": "viewer", "reason": "Opportunity read test"},
    )
    assert member.status_code == 201, member.text
    app.state.llm_mode = "anthropic"
    app.state.llm_provider = BadCitationProvider()

    brief = await _ask(client, root, viewer, "Summarize the Pilot Renewal opportunity")
    assert brief.status_code == 200, brief.text
    data = brief.json()
    assert data["kind"] == "answer"
    assert data["provider"] == "fake"
    assert data["follow_up_node_id"] == op_id
    assert {f["statement"] for f in data["findings"]} == {
        "Description: Extend the scope of the pilot.",
        "Identified pain: Manual reviews",
        "Metrics: Save 20 hours per month",
        "Decision criteria: Existing workflow support",
        "Decision process: Steering committee",
        "Paper process: Purchase order",
        "Competition: Current tooling",
        "Champions: Demo PM",
        "Economic buyers: Demo PM",
    }
    assert {c["id"] for f in data["findings"] for c in f["citations"]} == {op_id, champion_id}
    focused = await _ask(client, root, viewer, "Summarize this opportunity", focus_node_id=op_id)
    assert focused.json()["findings"] == data["findings"]
    wrong_focus = await _ask(
        client, root, viewer, "Summarize this opportunity", focus_node_id=project_id
    )
    assert wrong_focus.json()["kind"] == "unknown"

    listed = await _ask(client, root, viewer, "What opportunities do we have?")
    assert {f["statement"] for f in listed.json()["findings"]} == {
        "Education Ontology Extension",
        "Pilot Renewal",
        "Service Operations Expansion",
    }
    tasks = await _ask(client, root, viewer, "What tasks are linked to it?", focus_node_id=op_id)
    assert tasks.status_code == 200, tasks.text
    assert [f["statement"] for f in tasks.json()["findings"]] == [
        "Prepare scope (open, assigned to Demo PM, due 2027-01-15)"
    ]
    assert "Review unrelated project" in (await _ask(client, root, viewer, "List tasks")).text
    attributes = await _ask(client, root, viewer, "Show attributes of Programme Lead")
    assert [f["statement"] for f in attributes.json()["findings"]] == ["Role: Project Manager"]
    evidence = await _ask(client, root, viewer, "Show evidence for Pilot Renewal")
    assert evidence.status_code == 200, evidence.text
    assert evidence.json()["distribution"] == "internal_only"
    assert "Pilot sponsor interview" in evidence.text
    assert "Raw notes stay" not in evidence.text

    other = await create_test_session("opportunity-outsider@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, other)}"
    assert (await _ask(client, root, other, "List opportunities")).status_code == 404
    foreign = await _ask(
        client, other_root, other, "Summarize this opportunity", focus_node_id=op_id
    )
    assert foreign.status_code == 404
    unknown = await _ask(client, other_root, other, "Summarize the Pilot Renewal opportunity")
    assert unknown.json()["kind"] == "unknown"
    assert "Manual reviews" not in unknown.text
