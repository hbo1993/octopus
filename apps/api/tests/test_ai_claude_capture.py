"""Claude note capture uses bounded evidence and the existing review transaction."""

import json
from typing import Any
from uuid import uuid4

import httpx
from fastapi import FastAPI
from pydantic import SecretStr

from octopus.modules.ai.anthropic import AnthropicProvider
from octopus.modules.ai.budget import PilotBudget
from tests.conftest import OwnerDB, create_test_session
from tests.test_ai_deals import _apply
from tests.test_ai_pilot import _seed


def _candidate(index: int, kind: str, subject: str, value: str, **extra: str) -> dict[str, Any]:
    return {
        "index": index,
        "kind": kind,
        "subject": subject,
        "value": value,
        "related": None,
        "due": None,
        **extra,
    }


async def test_claude_capture_checks_evidence_scope_and_review(
    client: httpx.AsyncClient, app: FastAPI, owner_db: OwnerDB
) -> None:
    root, admin = await _seed(client)
    calls: list[dict[str, Any]] = []
    note = (
        "  - By group agreement, Demo PM will take over as Delivery Coordinator.\n"
        "Demo FDE A agreed to confirm the buying process for Education Ontology Extension "
        "by 2027-01-15.\n"
        "The group confirmed Board review as the decision process for "
        "Education Ontology Extension.\n"
        "The room discussed staffing."
    )
    changes = [
        _candidate(0, "role", "Demo PM", "Delivery Coordinator"),
        _candidate(
            1,
            "task",
            "Demo FDE A",
            "confirm the buying process",
            related="Education Ontology Extension",
            due="2027-01-15",
        ),
        _candidate(2, "decision process", "Education Ontology Extension", "Board review"),
        _candidate(3, "role", "Demo FDE B", "Project Manager"),
        _candidate(-1, "role", "Demo PM", "Delivery Coordinator"),
        _candidate(0, "task", "Demo PM", "take over", due="2028-01-15"),
    ]

    def respond(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://api.anthropic.com/v1/messages"
        calls.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={
                "stop_reason": "end_turn",
                "content": [{"type": "text", "text": json.dumps({"changes": changes})}],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
        app.state.llm_provider = PilotBudget(
            AnthropicProvider(SecretStr("synthetic-test-key"), "claude-test", client=transport)
        )
        app.state.llm_mode = "anthropic"

        async def send(**options: object) -> httpx.Response:
            return await client.post(
                f"{root}/ai/chat",
                headers=admin.headers,
                json={"request": note, "request_id": str(uuid4()), **options},
            )

        assert (await send()).json()["kind"] == "clarification"
        assert (await send(allow_model_capture=True, internal_only=True)).json()[
            "kind"
        ] == "clarification"
        local = await send(
            allow_model_capture=True, request="Demo PM is now the Delivery Coordinator."
        )
        assert local.json()["kind"] == "draft", local.text

        viewer = await create_test_session("claude-notes-viewer@synthetic.test")
        member = await client.post(
            f"{root}/members",
            headers=admin.headers,
            json={"email": viewer.email, "role": "viewer", "reason": "Capture access test"},
        )
        assert member.status_code == 201
        real = await owner_db.insert_workspace("Real flag test", admin.user_id, data_flag="real")
        body = {"request": note, "request_id": str(uuid4()), "allow_model_capture": True}
        denied_viewer = await client.post(f"{root}/ai/chat", headers=viewer.headers, json=body)
        denied_real = await client.post(
            f"/api/v1/workspaces/{real}/ai/capture", headers=admin.headers, json=body
        )
        assert denied_viewer.status_code == denied_real.status_code == 403
        assert calls == []

        response = await send(request_id=body["request_id"], allow_model_capture=True)
        assert response.status_code == 200, response.text
        receipt = response.json()
        assert receipt["kind"] == "draft"
        retry = await client.post(f"{root}/ai/chat", headers=admin.headers, json=body)
        assert retry.json() == receipt
        (call,) = calls
        prompt = json.loads(call["messages"][0]["content"])
        assert list(prompt) == ["excerpts"]
        assert all(row["text"] in note for row in prompt["excerpts"])
        assert str(real) not in json.dumps(call)
        assert root not in json.dumps(call)

        url = f"{root}/change-sets/{receipt['draft']['change_set_id']}"
        draft = (await client.get(url, headers=admin.cookies)).json()
        assert [item["action"] for item in draft["items"]] == [
            "set_node_role",
            "update_opportunity",
            "create_task",
        ]
        assert draft["items"][1]["notes"]["decision_process"] == "Board review"
        assert draft["items"][2]["due_on"] == "2027-01-15"
        for item in draft["items"]:
            span = item["source_span"]
            assert note[span["start"] : span["end"]] == span["quote"]
            assert item["rationale"] == "Extracted by Claude from the source passage."
        assert (await client.get(f"{root}/tasks", headers=admin.cookies)).json() == []
        await _apply(client, root, admin, draft, [draft["items"][2]["id"]])
        (task,) = (await client.get(f"{root}/tasks", headers=admin.cookies)).json()
        assert task["title"] == "confirm the buying process"
        assert task["assignee_name"] == "Demo FDE A"


async def test_claude_capture_handles_competing_claims_and_provider_errors(
    client: httpx.AsyncClient, app: FastAPI
) -> None:
    root, admin = await _seed(client)
    first = "The first team recorded Delivery Coordinator as the new role for Demo PM."
    second = "The second team recorded Procurement Lead as the new role for Demo PM."
    reply: dict[str, Any] = {
        "changes": [
            _candidate(0, "role", "Demo PM", "Delivery Coordinator"),
            _candidate(1, "role", "Demo PM", "Procurement Lead"),
        ]
    }

    def respond(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "stop_reason": "end_turn",
                "content": [{"type": "text", "text": json.dumps(reply)}],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
        app.state.llm_provider = PilotBudget(
            AnthropicProvider(SecretStr("synthetic-test-key"), "claude-test", client=transport)
        )
        app.state.llm_mode = "anthropic"

        async def send() -> httpx.Response:
            return await client.post(
                f"{root}/ai/chat",
                headers=admin.headers,
                json={
                    "request": f"{first}\n{second}",
                    "request_id": str(uuid4()),
                    "allow_model_capture": True,
                },
            )

        conflict = await send()
        assert conflict.json()["kind"] == "clarification"
        assert first in conflict.json()["message"]
        assert second in conflict.json()["message"]

        reply["changes"][0]["kind"] = "unsupported-private-provider-text"
        bad = await send()
        assert bad.status_code == 503
        assert "unsupported-private-provider-text" not in bad.text
        assert (await client.get(f"{root}/change-sets", headers=admin.cookies)).json() == []
