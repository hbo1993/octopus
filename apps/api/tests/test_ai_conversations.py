"""Saved chat is scoped to one member and workspace, independently of Change Sets."""

import json
from collections.abc import Sequence
from uuid import uuid4

from fastapi import FastAPI
from httpx import AsyncClient

from octopus.modules.ai.anthropic import ProviderUnavailable
from octopus.modules.ai.fake import FakeProvider
from octopus.modules.ai.note_provider import NoteCandidate
from octopus.modules.ai.provider import (
    ChatRead,
    EntityRead,
    GraphToolCall,
    GraphToolFinal,
    GraphToolTurn,
    GroundedAnswer,
    NoRead,
    ReadPlan,
    WorkspaceRead,
)
from octopus.modules.ai.schemas import Finding
from tests.conftest import create_test_session
from tests.helpers import OwnerDB
from tests.test_ai_pilot import _seed
from tests.test_workspaces import create_ws


class ChatSpyProvider(FakeProvider):
    def __init__(self) -> None:
        self.messages: list[str] = []
        self.questions: list[str] = []
        self.tool_messages: list[list[dict[str, object]]] = []
        self.selected = 0
        self.answered = 0
        self.note_extractions = 0
        self.answer_indexes: Sequence[int] | None = None

    async def interpret_question(self, question: str, *, has_focus: bool) -> ReadPlan:
        self.questions.append(question)
        if question == "I'm trying to make sense of this handoff":
            return ChatRead()
        if question == "Who is the workspace CEO?":
            return NoRead()
        if question == "How many persons are there?":
            return WorkspaceRead("count", "Person")
        if question == "How many spaceships are there?":
            return WorkspaceRead("count", "Spacecraft")
        return EntityRead("Education Ontology")

    async def respond_chat(self, message: str) -> str:
        self.messages.append(message)
        return "Hello! I can help explore the graph."

    async def graph_tool_turn(self, messages: Sequence[dict[str, object]]) -> GraphToolTurn:
        self.tool_messages.append(list(messages))
        latest = messages[-1]
        content = latest.get("content")
        if isinstance(content, str):
            self.questions.append(content)
            if content == "hello":
                self.messages.append(content)
                return GraphToolTurn(
                    final=GraphToolFinal(kind="chat", message="Hello! How can I help?")
                )
            if content == "How many persons are there?":
                name = "Person"
                tool = "count_nodes"
                input_: dict[str, object] = {"node_type": name}
            elif content == "How many spaceships are there?":
                tool = "count_nodes"
                input_ = {"node_type": "Spacecraft"}
            elif content in {"Who is the workspace CTO?", "Workspace CTO"}:
                return GraphToolTurn(
                    final=GraphToolFinal(kind="chat", message="The workspace CTO is Demo PM.")
                )
            elif content == "Who is the workspace CEO?":
                return GraphToolTurn(final=GraphToolFinal(kind="answer"))
            else:
                tool = "inspect_node"
                input_ = {"name": "Education Ontology", "view": "overview"}
            return GraphToolTurn(
                assistant_content=[
                    {
                        "type": "tool_use",
                        "id": "tool-1",
                        "name": tool,
                        "input": input_,
                    }
                ],
                calls=[GraphToolCall("tool-1", tool, input_)],
            )

        assert isinstance(content, list)
        tool_result = json.loads(content[0]["content"])
        override_indexes = self.answer_indexes
        indexes = (
            override_indexes
            if override_indexes is not None
            else [item["index"] for item in tool_result.get("facts", [])]
        )
        self.answered += 1
        return GraphToolTurn(final=GraphToolFinal(kind="answer", indexes=indexes))

    async def select_findings(self, question: str, findings: Sequence[Finding]) -> Sequence[int]:
        self.selected += 1
        return tuple(range(len(findings)))

    async def answer_from_findings(
        self, question: str, findings: Sequence[Finding]
    ) -> GroundedAnswer:
        self.answered += 1
        return GroundedAnswer(indexes=self.answer_indexes or ())

    async def extract_notes(self, excerpts: Sequence[str]) -> Sequence[NoteCandidate]:
        self.note_extractions += 1
        return []


class FailingChatProvider(ChatSpyProvider):
    def __init__(self, status_code: int | None = None) -> None:
        super().__init__()
        self.status_code = status_code

    async def graph_tool_turn(self, messages: Sequence[dict[str, object]]) -> GraphToolTurn:
        raise ProviderUnavailable(status_code=self.status_code)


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


async def test_chat_claude_requires_opt_in_and_graph_reads_stay_cited(
    app: FastAPI, client: AsyncClient
) -> None:
    root, admin = await _seed(client)
    spy = ChatSpyProvider()
    app.state.llm_provider = spy
    app.state.llm_mode = "anthropic"

    async def send(message: str, **flags: object):
        return await client.post(
            f"{root}/ai/chat",
            headers=admin.headers,
            json={"request": message, "request_id": str(uuid4()), **flags},
        )

    local_greeting = await send("hello")
    assert local_greeting.json()["kind"] == "clarification"
    assert not spy.messages and not spy.questions and spy.selected == 0

    greeting = await send("hello", allow_chat_to_claude=True, allow_model_capture=True)
    assert greeting.status_code == 200, greeting.text
    assert greeting.json() == {
        "kind": "message",
        "message": "Hello! How can I help?",
    }
    assert spy.messages == ["hello"]
    assert spy.note_extractions == 0

    local_question = await send("Could you explain who works on Education Ontology?")
    assert local_question.status_code == 200
    assert spy.questions == ["hello"]
    assert spy.selected == 0

    question = await send(
        "Which people are connected to the education work?", allow_chat_to_claude=True
    )
    assert question.status_code == 200, question.text
    answer = question.json()["answer"]
    assert answer["provider"] == "anthropic"
    assert answer["summary"] == ""
    assert answer["findings"]
    assert all(finding["citations"] for finding in answer["findings"])
    citation = answer["findings"][0]["citations"][0]
    citation_path = (
        f"{root}/nodes/{citation['id']}"
        if citation["kind"] == "node"
        else f"{root}/relationships/{citation['id']}"
    )
    assert (await client.get(citation_path, headers=admin.cookies)).status_code == 200
    assert spy.questions == [
        "hello",
        "Which people are connected to the education work?",
    ]
    assert spy.answered == 1 and spy.selected == 0

    count = await send("How many persons are there?", allow_chat_to_claude=True)
    assert count.status_code == 200, count.text
    count_answer = count.json()["answer"]
    expected_nodes = await client.get(
        f"{root}/nodes", headers=admin.cookies, params={"type": "person"}
    )
    expected_count = len(expected_nodes.json()["items"])
    assert count_answer["kind"] == "answer"
    assert count_answer["summary"] == (
        f"There are {expected_count} active Person records."
        if expected_count != 1
        else "There is 1 active Person record."
    )
    assert count_answer["distribution"] == "internal_only"
    assert count_answer["provider"] == "local"
    assert spy.tool_messages[-1] == [{"role": "user", "content": "How many persons are there?"}]
    assert spy.answered == 1 and spy.selected == 0

    unknown_type = await send("How many spaceships are there?", allow_chat_to_claude=True)
    assert unknown_type.status_code == 200, unknown_type.text
    unknown_answer = unknown_type.json()["answer"]
    assert unknown_answer["kind"] == "unknown"
    assert unknown_answer["summary"] == "I couldn't identify one active node type named Spacecraft."
    assert unknown_answer["provider"] == "anthropic"
    assert spy.answered == 2 and spy.selected == 0

    too_long = await send("x" * 1001, allow_chat_to_claude=True)
    assert too_long.status_code == 422
    assert len(spy.questions) == 4

    unsupported = await send("Who is the workspace CEO?", allow_chat_to_claude=True)
    assert unsupported.status_code == 200
    assert unsupported.json()["answer"]["kind"] == "unknown"
    assert unsupported.json()["answer"]["findings"] == []
    assert spy.answered == 2

    spy.answer_indexes = (999,)
    invalid = await send(
        "Could you explain who works on Education Ontology?", allow_chat_to_claude=True
    )
    assert invalid.status_code == 200
    assert invalid.json()["answer"]["kind"] == "unknown"
    assert invalid.json()["answer"]["findings"] == []
    assert invalid.json()["answer"]["summary"] == (
        "I couldn't support an answer with cited graph data."
    )

    uncited_graph_claim = await send("Who is the workspace CTO?", allow_chat_to_claude=True)
    assert uncited_graph_claim.status_code == 200
    assert uncited_graph_claim.json()["kind"] == "answer"
    assert uncited_graph_claim.json()["answer"]["kind"] == "unknown"
    assert "Demo PM" not in uncited_graph_claim.text

    unpunctuated_graph_query = await send("Workspace CTO", allow_chat_to_claude=True)
    assert unpunctuated_graph_query.status_code == 200
    assert unpunctuated_graph_query.json()["answer"]["kind"] == "unknown"
    assert "Demo PM" not in unpunctuated_graph_query.text


async def test_note_extraction_opt_in_is_independent_of_chat_routing(
    app: FastAPI, client: AsyncClient
) -> None:
    root, admin = await _seed(client)
    spy = ChatSpyProvider()
    app.state.llm_provider = spy
    app.state.llm_mode = "anthropic"
    response = await client.post(
        f"{root}/ai/chat",
        headers=admin.headers,
        json={
            "request": "The team discussed possible next steps.",
            "request_id": str(uuid4()),
            "allow_chat_to_claude": True,
            "allow_model_capture": True,
        },
    )
    assert response.status_code == 200, response.text
    assert spy.note_extractions == 1
    assert spy.questions == [] and spy.messages == []


async def test_chat_opt_in_does_not_send_internal_only_graph_context(
    app: FastAPI, client: AsyncClient
) -> None:
    root, admin = await _seed(client)
    entity = (
        await client.get(f"{root}/nodes", headers=admin.cookies, params={"q": "Education Ontology"})
    ).json()["items"][0]
    updated = await client.patch(
        f"{root}/nodes/{entity['id']}",
        headers={**admin.headers, "If-Match": f'"{entity["version"]}"'},
        json={"distribution": "internal_only"},
    )
    assert updated.status_code == 200, updated.text

    spy = ChatSpyProvider()
    app.state.llm_provider = spy
    app.state.llm_mode = "anthropic"
    answer = await client.post(
        f"{root}/ai/chat",
        headers=admin.headers,
        json={
            "request": "What do we know about this entity?",
            "request_id": str(uuid4()),
            "focus_node_id": entity["id"],
            "allow_chat_to_claude": True,
        },
    )
    assert answer.status_code == 200, answer.text
    assert answer.json()["answer"]["distribution"] == "internal_only"
    assert answer.json()["answer"]["provider"] == "local"
    assert spy.questions == [] and spy.selected == 0


async def test_chat_keeps_internal_only_relationship_participants_local(
    app: FastAPI, client: AsyncClient
) -> None:
    root, admin = await _seed(client)
    person = (
        await client.get(
            f"{root}/nodes",
            headers=admin.cookies,
            params={"q": "Demo PM", "type": "person"},
        )
    ).json()["items"][0]
    updated = await client.patch(
        f"{root}/nodes/{person['id']}",
        headers={**admin.headers, "If-Match": f'"{person["version"]}"'},
        json={"distribution": "internal_only"},
    )
    assert updated.status_code == 200, updated.text

    spy = ChatSpyProvider()
    app.state.llm_provider = spy
    app.state.llm_mode = "anthropic"
    response = await client.post(
        f"{root}/ai/chat",
        headers=admin.headers,
        json={
            "request": "Which people are connected to the education work?",
            "request_id": str(uuid4()),
            "allow_chat_to_claude": True,
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["answer"]["distribution"] == "internal_only"
    assert response.json()["answer"]["provider"] == "local"
    assert len(spy.tool_messages) == 1
    assert "Demo PM" not in json.dumps(spy.tool_messages)


async def test_chat_internal_only_request_without_focus_stays_local(
    app: FastAPI, client: AsyncClient
) -> None:
    root, admin = await _seed(client)
    spy = ChatSpyProvider()
    app.state.llm_provider = spy
    app.state.llm_mode = "anthropic"
    response = await client.post(
        f"{root}/ai/chat",
        headers=admin.headers,
        json={
            "request": "Who leads Education Ontology?",
            "request_id": str(uuid4()),
            "internal_only": True,
            "allow_chat_to_claude": True,
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["answer"]["distribution"] == "internal_only"
    assert response.json()["answer"]["provider"] == "local"
    assert spy.questions == [] and spy.selected == 0 and spy.answered == 0


async def test_chat_opt_in_cannot_read_foreign_workspace_graph(
    app: FastAPI,
    client: AsyncClient,
) -> None:
    root, admin = await _seed(client)
    spy = ChatSpyProvider()
    app.state.llm_provider = spy
    app.state.llm_mode = "anthropic"
    other_user = await create_test_session("chat-other-workspace@synthetic.test")
    other_workspace = await create_ws(client, other_user)
    seeded = await client.post(
        f"/api/v1/workspaces/{other_workspace}/demo-seed", headers=other_user.headers
    )
    foreign_id = seeded.json()["focus_node_id"]
    response = await client.post(
        f"{root}/ai/chat",
        headers=admin.headers,
        json={
            "request": "Describe this entity",
            "request_id": str(uuid4()),
            "focus_node_id": foreign_id,
            "allow_chat_to_claude": True,
        },
    )
    assert response.status_code == 404
    assert spy.questions == []


async def test_chat_greeting_keeps_anthropic_synthetic_only(
    app: FastAPI, client: AsyncClient, owner_db: OwnerDB
) -> None:
    _, admin = await _seed(client)
    real_workspace = await owner_db.insert_workspace("Real chat", admin.user_id, data_flag="real")
    spy = ChatSpyProvider()
    app.state.llm_provider = spy
    app.state.llm_mode = "anthropic"
    response = await client.post(
        f"/api/v1/workspaces/{real_workspace}/ai/chat",
        headers=admin.headers,
        json={
            "request": "hello",
            "request_id": str(uuid4()),
            "allow_chat_to_claude": True,
        },
    )
    assert response.status_code == 403
    assert spy.messages == []
    graph_question = await client.post(
        f"/api/v1/workspaces/{real_workspace}/ai/chat",
        headers=admin.headers,
        json={
            "request": "Who leads Education Ontology?",
            "request_id": str(uuid4()),
            "allow_chat_to_claude": True,
        },
    )
    assert graph_question.status_code == 403
    assert spy.questions == []


async def test_chat_surfaces_model_provider_failure(app: FastAPI, client: AsyncClient) -> None:
    root, admin = await _seed(client)
    app.state.llm_provider = FailingChatProvider()
    app.state.llm_mode = "anthropic"
    response = await client.post(
        f"{root}/ai/chat",
        headers=admin.headers,
        json={
            "request": "Could you explain who works on Education Ontology?",
            "request_id": str(uuid4()),
            "allow_chat_to_claude": True,
        },
    )
    assert response.status_code == 503
    assert "model provider" in response.json()["detail"]

    app.state.llm_provider = FailingChatProvider(401)
    auth_error = await client.post(
        f"{root}/ai/chat",
        headers=admin.headers,
        json={
            "request": "hello",
            "request_id": str(uuid4()),
            "allow_chat_to_claude": True,
            "allow_model_capture": True,
        },
    )
    assert auth_error.status_code == 503
    assert auth_error.json()["detail"] == (
        "Claude rejected the configured credentials or account access (HTTP 401). "
        "Check the synthetic Anthropic account configuration."
    )


async def test_chat_sends_only_eligible_prior_turns_to_claude(
    app: FastAPI, client: AsyncClient
) -> None:
    root, admin = await _seed(client)
    spy = ChatSpyProvider()
    app.state.llm_provider = spy
    app.state.llm_mode = "anthropic"

    async def send(message: str):
        return await client.post(
            f"{root}/ai/chat",
            headers=admin.headers,
            json={
                "request": message,
                "request_id": str(uuid4()),
                "history_generation": 0,
                "allow_chat_to_claude": True,
            },
        )

    greeting = await send("hello")
    assert greeting.status_code == 200, greeting.text
    assert greeting.json()["kind"] == "message"

    first = await send("Which people are connected to the education work?")
    assert first.status_code == 200, first.text
    assert first.json()["answer"]["distribution"] == "standard"
    assert "hello" not in json.dumps(spy.tool_messages[-1])

    count = await send("How many persons are there?")
    assert count.status_code == 200, count.text
    assert count.json()["answer"]["provider"] == "local"

    follow_up = await send("What do we know about those people?")
    assert follow_up.status_code == 200, follow_up.text
    prior_context = spy.tool_messages[-2]
    assert prior_context[0] == {
        "role": "user",
        "content": "Which people are connected to the education work?",
    }
    assert prior_context[-2]["role"] == "assistant"
    assert prior_context[-1] == {
        "role": "user",
        "content": "What do we know about those people?",
    }
    assert "active Person records" not in json.dumps(prior_context)


async def test_chat_drops_history_when_a_cited_record_becomes_internal_only(
    app: FastAPI, client: AsyncClient
) -> None:
    root, admin = await _seed(client)
    spy = ChatSpyProvider()
    app.state.llm_provider = spy
    app.state.llm_mode = "anthropic"

    async def send(message: str):
        return await client.post(
            f"{root}/ai/chat",
            headers=admin.headers,
            json={
                "request": message,
                "request_id": str(uuid4()),
                "history_generation": 0,
                "allow_chat_to_claude": True,
            },
        )

    first = await send("Which people are connected to the education work?")
    assert first.status_code == 200, first.text
    citations = first.json()["answer"]["findings"][0]["citations"]
    citation = citations[0]
    if citation["kind"] == "node":
        node_id = citation["id"]
    else:
        relationship = (
            await client.get(f"{root}/relationships/{citation['id']}", headers=admin.cookies)
        ).json()
        node_id = relationship["source"]["id"]

    node = (await client.get(f"{root}/nodes/{node_id}", headers=admin.cookies)).json()
    updated = await client.patch(
        f"{root}/nodes/{node_id}",
        headers={**admin.headers, "If-Match": f'"{node["version"]}"'},
        json={"distribution": "internal_only"},
    )
    assert updated.status_code == 200, updated.text

    follow_up = await send("What do we know about those people?")
    assert follow_up.status_code == 200, follow_up.text
    sent_history = json.dumps(spy.tool_messages[-1])
    assert "Which people are connected to the education work?" not in sent_history
