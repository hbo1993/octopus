"""The kickoff workflow uses source spans, workspace ontology and reviewed changes."""

import json
from typing import Any
from uuid import uuid4

import httpx
from fastapi import FastAPI
from pydantic import SecretStr

from octopus.modules.ai.anthropic import AnthropicProvider
from octopus.modules.ai.budget import PilotBudget
from tests.conftest import SignedInUser, create_test_session
from tests.test_ai_deals import _apply
from tests.test_ai_pilot import _seed


async def _plan(
    client: httpx.AsyncClient, root: str, actor: SignedInUser, brief: str, **options: Any
) -> httpx.Response:
    return await client.post(
        f"{root}/ai/project-kickoff",
        json={"brief": brief, "request_id": str(uuid4()), **options},
        headers=actor.headers,
    )


async def test_kickoff_prefers_existing_entities_and_stages_only_supported_records(
    client: httpx.AsyncClient,
) -> None:
    root, admin = await _seed(client)
    brief = "\n".join(
        [
            "Entity: Project | Atlas rollout | Move reporting to the new platform",
            "Entity: Person | Programme Lead | Leads delivery",
            "Entity: Project | Education Ontology | Existing project",
            "Entity: Unconfigured service | Reporting API | Receives events",
            "Entity: Person | Alex Example | Platform manager",
            "Entity: Project | Alex Example | Duplicate name",
            "Link: Atlas rollout | led by | Programme Lead",
            "Link: Programme Lead | leads | Atlas rollout",
            "Link: Alex Example | contributes to | Atlas rollout",
            "Link: Atlas rollout | depends on | Reporting API",
            "Link: Programme Lead | leads | Education Ontology",
        ]
    )
    options = {"stage_records": True, "internal_only": True, "request_id": str(uuid4())}
    response = await _plan(client, root, admin, brief, **options)
    assert response.status_code == 200, response.text
    assert response.headers["Cache-Control"] == "no-store"
    plan = response.json()
    assert plan["method"] == "local"
    assert {entity["name"]: entity["status"] for entity in plan["entities"]} == {
        "Atlas rollout": "create",
        "Programme Lead": "reuse",
        "Education Ontology": "reuse",
        "Reporting API": "new_type",
        "Alex Example": "review",
    }
    assert [link["status"] for link in plan["links"]] == [
        "create",
        "review",
        "review",
        "new_type",
        "reuse",
    ]
    assert [row["quote"] for row in [e["source"] for e in plan["entities"]]] == [
        brief[e["source"]["start"] : e["source"]["end"]] for e in plan["entities"]
    ]
    assert plan["draft"]["distribution"] == "internal_only"
    retry = await _plan(client, root, admin, brief, **options)
    assert retry.json()["draft"] == plan["draft"]
    assert retry.json()["sections"] == 0

    before = await client.get(f"{root}/nodes", params={"q": "Atlas rollout"}, headers=admin.cookies)
    assert before.json()["items"] == []
    draft = await client.get(
        f"{root}/change-sets/{plan['draft']['change_set_id']}", headers=admin.cookies
    )
    assert draft.status_code == 200, draft.text
    node, edge = draft.json()["items"]
    assert edge["relationship_type_key"] == "leads"
    assert edge["target"]["id"] == node["id"]
    assert edge["source"]["id"] == plan["entities"][1]["existing_id"]
    assert edge["source_span"]["quote"] == "Link: Atlas rollout | led by | Programme Lead"
    applied = await _apply(client, root, admin, draft.json())
    assert len(applied["application"]["effects"]) == 2


async def test_claude_kickoff_checks_sections_grounding_and_membership(
    client: httpx.AsyncClient, app: FastAPI
) -> None:
    root, admin = await _seed(client)
    calls: list[dict[str, Any]] = []
    one = "The project Northstar is a reporting initiative."
    heading = "Project Northstar staffing"
    last = "Riley Chen is the delivery lead."
    brief = one + "\n" + ("Background detail.\n" * 620) + heading + "\n" + last

    def respond(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        arguments = json.loads(payload["messages"][0]["content"])
        calls.append(arguments)
        section = arguments["brief"]
        entities = []
        links = []
        if one in section:
            entities = [
                {"name": "Northstar", "entity_type": "Project", "description": "", "quote": one},
                {
                    "name": "Fabricated",
                    "entity_type": "Project",
                    "description": "",
                    "quote": "Fabricated is a project.",
                },
            ]
        if last in section:
            entities.append(
                {"name": "Riley Chen", "entity_type": "Person", "description": "", "quote": last}
            )
            links = [
                {
                    "source": "Riley Chen",
                    "relationship": "leads",
                    "target": "Northstar",
                    "quote": last,
                    "context_quote": heading,
                },
                {
                    "source": "Riley",
                    "relationship": "belongs to",
                    "target": "Fabricated",
                    "quote": last,
                },
            ]
        return httpx.Response(
            200,
            json={
                "stop_reason": "end_turn",
                "content": [
                    {"type": "text", "text": json.dumps({"entities": entities, "links": links})},
                ],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
        provider = AnthropicProvider(
            SecretStr("synthetic-test-key"), "claude-test", client=transport
        )
        app.state.llm_provider = PilotBudget(provider, project_extractor=provider)
        app.state.llm_mode = "anthropic"
        denied = await _plan(client, root, admin, brief, use_claude=True, internal_only=True)
        assert denied.status_code == 422
        assert not calls
        viewer = await create_test_session("project-viewer@synthetic.test")
        member = await client.post(
            f"{root}/members",
            headers=admin.headers,
            json={"email": viewer.email, "role": "viewer", "reason": "Project preview test"},
        )
        assert member.status_code == 201, member.text
        assert (await _plan(client, root, viewer, brief, use_claude=True)).status_code == 403
        outside = await create_test_session("project-outsider@synthetic.test")
        assert (await _plan(client, root, outside, brief, use_claude=True)).status_code == 404
        assert not calls

        response = await _plan(client, root, admin, brief, use_claude=True)
        assert response.status_code == 200, response.text
        data = response.json()
        assert len(calls) == data["sections"] == 2
        assert "".join(call["brief"] for call in calls) == brief
        assert all("Demo PM" not in json.dumps(call["ontology"]) for call in calls)
        assert [record["name"] for record in data["entities"]] == ["Northstar", "Riley Chen"]
        assert [link["status"] for link in data["links"]] == ["create"]
        assert data["links"][0]["evidence"]["start"] == brief.index(last)
        assert data["links"][0]["supporting_source"]["quote"] == heading
        assert "Excluded 2 candidates" in data["review"][0]
        assert data["draft"] is None

        staged = await _plan(client, root, admin, brief, use_claude=True, stage_records=True)
        assert staged.status_code == 200, staged.text
        draft_id = staged.json()["draft"]["change_set_id"]
        draft = await client.get(f"{root}/change-sets/{draft_id}", headers=admin.cookies)
        assert draft.status_code == 200, draft.text
        edge = draft.json()["items"][-1]
        assert edge["source_span"]["quote"] == last
        assert [span["quote"] for span in edge["supporting_spans"]] == [heading]
