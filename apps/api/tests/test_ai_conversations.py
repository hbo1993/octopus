"""Octopilot is one scripted-Claude agent: cited reads, prepared (never applied) changes."""

import copy
import json
from collections import deque
from collections.abc import Sequence
from datetime import date
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from httpx import AsyncClient, Response
from sqlalchemy import text

from octopus.modules.ai.provider import AgentTurn, ProviderUnavailable, ToolCall
from octopus.modules.ai.service import AiUnavailable
from octopus.platform.db import workspace_session
from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB
from tests.test_workspaces import create_ws


def use(*calls: tuple[str, dict[str, Any]]) -> AgentTurn:
    blocks = [
        {"type": "tool_use", "id": f"call-{i}", "name": name, "input": args}
        for i, (name, args) in enumerate(calls)
    ]
    return AgentTurn(
        content=blocks, calls=[ToolCall(b["id"], b["name"], b["input"]) for b in blocks]
    )


def say(message: str) -> AgentTurn:
    return AgentTurn(content=[{"type": "text", "text": message}], text=message)


def finish(message: str) -> AgentTurn:
    return use(("finish_answer", {"message": message}))


class Scripted:
    """A scripted provider that records what Claude was sent."""

    def __init__(self) -> None:
        self.queue: deque[AgentTurn | Exception] = deque()
        self.calls: list[dict[str, Any]] = []

    def script(self, *turns: AgentTurn | Exception) -> None:
        self.queue.extend(turns)

    async def converse(
        self,
        *,
        system: str,
        tools: Sequence[dict[str, object]],
        messages: Sequence[dict[str, object]],
        model: str | None = None,
    ) -> AgentTurn:
        self.calls.append(
            {
                "model": model,
                "system": system,
                "tools": [tool["name"] for tool in tools],
                "messages": copy.deepcopy(list(messages)),
            }
        )
        item = self.queue.popleft()
        if isinstance(item, Exception):
            raise item
        return item

    def tool_results(self, call: int) -> list[dict[str, Any]]:
        last = self.calls[call]["messages"][-1]
        assert last["role"] == "user" and isinstance(last["content"], list)
        return last["content"]


async def _seed(client: AsyncClient) -> tuple[str, SignedInUser]:
    admin = await create_test_session("agent-admin@synthetic.test")
    workspace = await create_ws(client, admin)
    root = f"/api/v1/workspaces/{workspace}"
    seeded = await client.post(f"{root}/demo-seed", headers=admin.headers)
    assert seeded.status_code == 200, seeded.text
    return root, admin


@pytest.fixture
def agent(app: FastAPI) -> Scripted:
    provider = Scripted()
    app.state.llm_provider = provider
    app.state.llm_mode = "anthropic"
    return provider


async def chat(
    client: AsyncClient, root: str, user: SignedInUser, message: str, **extra: Any
) -> Response:
    body = {"request": message, "request_id": str(uuid4()), **extra}
    return await client.post(f"{root}/ai/chat", headers=user.headers, json=body)


async def _viewer(client: AsyncClient, root: str, admin: SignedInUser) -> SignedInUser:
    viewer = await create_test_session("agent-viewer@synthetic.test")
    joined = await client.post(
        f"{root}/members",
        headers=admin.headers,
        json={"email": viewer.email, "role": "viewer", "reason": "Agent test"},
    )
    assert joined.status_code == 201, joined.text
    return viewer


async def _stage(
    client: AsyncClient,
    agent: Scripted,
    root: str,
    admin: SignedInUser,
    title: str,
    actions: list[dict[str, Any]],
) -> dict[str, Any]:
    agent.script(use(("propose_changes", {"title": title, "actions": actions})), say("Prepared."))
    response = await chat(client, root, admin, title)
    assert response.status_code == 200, response.text
    assert response.json()["kind"] == "draft", response.json()
    detail = await client.get(
        f"{root}/change-sets/{response.json()['draft']['change_set_id']}", headers=admin.cookies
    )
    return detail.json()


async def _apply(
    client: AsyncClient, root: str, admin: SignedInUser, draft: dict[str, Any]
) -> dict[str, Any]:
    response = await client.post(
        f"{root}/change-sets/{draft['id']}/apply",
        headers=admin.headers,
        json={
            "fingerprint": draft["fingerprint"],
            "approve": [item["id"] for item in draft["items"]],
        },
    )
    assert response.status_code == 200, response.text
    return response.json()


# --- reads and citations -------------------------------------------------------------------


async def test_reads_produce_cited_answers_and_drop_invalid_sources(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    agent.script(
        use(("inspect_node", {"name": "Education Ontology", "view": "overview"})),
        finish("[Demo PM](cite:1) leads [it](cite:0), as [shown](cite:1) and [bogus](cite:999)."),
    )
    response = await chat(client, root, admin, "Who works on the education ontology?")
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    result = response.json()
    assert result["kind"] == "answer"
    answer = result["answer"]
    # Links are renumbered to the cited findings in order of appearance; invalid ones are plain.
    assert answer["summary"] == (
        "[Demo PM](cite:0) leads [it](cite:1), as [shown](cite:0) and bogus."
    )
    assert len(answer["findings"]) == 2
    assert all(finding["citations"] for finding in answer["findings"])
    citation = answer["findings"][0]["citations"][0]
    kind = "nodes" if citation["kind"] == "node" else "relationships"
    assert (
        await client.get(f"{root}/{kind}/{citation['id']}", headers=admin.cookies)
    ).status_code == 200
    # Claude saw indexed server findings; the system prompt marks them untrusted.
    facts = json.loads(agent.tool_results(1)[0]["content"])["facts"]
    assert [fact["index"] for fact in facts][:2] == [0, 1]
    assert "untrusted" in agent.calls[0]["system"]
    assert "propose_changes" in agent.calls[0]["tools"]


async def test_plain_text_ends_the_turn_without_citations(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    agent.script(say("Hello! Ask me about the graph."))
    greeting = await chat(client, root, admin, "hello")
    assert greeting.json() == {
        "kind": "message",
        "message": "Hello! Ask me about the graph.",
        "web_sources": [],
    }
    agent.script(use(("count_nodes", {"node_type": "Person"})), say("There are some people."))
    counted = await chat(client, root, admin, "How many people?")
    assert counted.json()["kind"] == "answer"
    assert counted.json()["answer"]["findings"] == []
    assert "active Person" in agent.tool_results(2)[0]["content"]


async def test_chat_model_choice_is_limited_to_the_listed_models(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    agent.script(say("Auto."))
    assert (await chat(client, root, admin, "hello")).status_code == 200
    agent.script(say("Opus."))
    assert (await chat(client, root, admin, "hello", model="opus")).status_code == 200
    agent.script(say("Haiku."))
    assert (await chat(client, root, admin, "hello", model="haiku")).status_code == 200
    # Auto keeps the deployment's configured model; a choice maps to one fixed model id.
    assert [call["model"] for call in agent.calls] == [None, "claude-opus-5-5", "claude-haiku-5-5"]
    for other in ("claude-fable-5-2", "gpt-4", "claude-opus-5-5", ""):
        refused = await chat(client, root, admin, "hello", model=other)
        assert refused.status_code == 422, other
    assert len(agent.calls) == 3


async def test_other_read_tools_and_tool_errors_go_back_to_claude(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    agent.script(
        use(
            ("search_nodes", {"query": "Demo"}),
            ("find_connection", {"from_name": "Demo PM", "to_name": "Education Ontology"}),
            ("list_tasks", {}),
            ("get_opportunity", {"name": "Nobody"}),
            ("count_nodes", {"node_type": 5}),
            ("delete_everything", {}),
        ),
        finish("[Done](cite:0)."),
    )
    response = await chat(client, root, admin, "Explore")
    assert response.status_code == 200, response.text
    results = agent.tool_results(1)
    assert [bool(item.get("is_error")) for item in results] == [
        False,
        False,
        False,
        False,
        True,
        True,
    ]
    assert json.loads(results[0]["content"])["facts"]
    assert len(response.json()["answer"]["findings"]) == 1


async def test_tool_call_and_round_caps(client: AsyncClient, agent: Scripted) -> None:
    root, admin = await _seed(client)
    read = ("search_nodes", {"query": "Demo"})
    agent.script(use(*[read] * 7), use(*[read] * 7), say("Stopped."))
    response = await chat(client, root, admin, "Loop")
    assert response.status_code == 200
    capped = agent.tool_results(2)
    assert [bool(item.get("is_error")) for item in capped] == [False] * 5 + [True] * 2
    agent.calls.clear()
    agent.script(*[use(read)] * 10)
    runaway = await chat(client, root, admin, "Never stop")
    assert runaway.status_code == 503
    assert len(agent.calls) == 6


# --- prepared changes ----------------------------------------------------------------------


async def test_propose_changes_stages_unapplied_and_retry_is_idempotent(
    client: AsyncClient, agent: Scripted, owner_db: OwnerDB
) -> None:
    root, admin = await _seed(client)
    actions = [
        {"kind": "create_entity", "entity_type": "Person", "name": "Responsable de livraison"},
        {"kind": "add_to_group", "name": "Responsable de livraison", "group": "Delivery Partner A"},
        {
            "kind": "connect",
            "from_name": "Responsable de livraison",
            "to_name": "Education Ontology",
            "relationship_type": "Contributes to",
        },
    ]
    request_id = str(uuid4())
    body = {"request": "Add a delivery lead", "request_id": request_id}
    agent.script(
        use(("propose_changes", {"title": "Add a delivery lead", "actions": actions})),
        say("I prepared the new person and link."),
    )
    first = await client.post(f"{root}/ai/chat", headers=admin.headers, json=body)
    assert first.status_code == 200, first.text
    receipt = first.json()
    assert receipt["kind"] == "draft"
    assert receipt["message"] == "I prepared the new person and link."
    assert receipt["draft"]["title"] == "Add a delivery lead"
    assert "NOT applied" in agent.tool_results(1)[0]["content"]

    url = f"{root}/change-sets/{receipt['draft']['change_set_id']}"
    draft = (await client.get(url, headers=admin.cookies)).json()
    assert draft["status"] == "draft" and draft["source"] == "ai_command"
    created, linked = draft["items"]
    assert created["node"]["groups"] == ["Delivery Partner A"]
    assert linked["source"] == {"kind": "temporary", "id": created["id"]}
    nodes = await client.get(
        f"{root}/nodes", headers=admin.cookies, params={"q": "Responsable de livraison"}
    )
    assert nodes.json()["items"] == []  # prepared, not applied

    # Retrying the same request ID (even with different tool input) reuses the Change Set.
    agent.script(
        use(("propose_changes", {"title": "Different", "actions": actions[:1]})), say("Again.")
    )
    retry = await client.post(f"{root}/ai/chat", headers=admin.headers, json=body)
    assert retry.json()["draft"]["change_set_id"] == receipt["draft"]["change_set_id"]
    assert len((await client.get(f"{root}/change-sets", headers=admin.cookies)).json()) == 1
    rows = await owner_db.fetch(
        "SELECT actor_kind, source FROM audit_event WHERE command = 'change_set.stage'",
        workspace_id=UUID(root.rsplit("/", 1)[1]),
    )
    assert rows == [{"actor_kind": "ai_for_user", "source": "ai"}]

    applied = await _apply(client, root, admin, draft)
    assert applied["status"] == "applied"
    node_effect, rel_effect = applied["application"]["effects"]
    node = (await client.get(f"{root}/nodes/{node_effect['id']}", headers=admin.cookies)).json()
    assert node["groups"] == ["Delivery Partner A"]
    rel = (
        await client.get(f"{root}/relationships/{rel_effect['id']}", headers=admin.cookies)
    ).json()
    assert rel["target"]["display_name"] == "Education Ontology"


async def test_propose_attribute_and_group_changes_apply_and_undo(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    draft = await _stage(
        client,
        agent,
        root,
        admin,
        "Update Demo PM",
        [
            {
                "kind": "set_attribute",
                "name": "Demo PM",
                "attribute": "Title",
                "value": "Delivery Coordinator",
            },
            {"kind": "add_to_group", "name": "Demo PM", "group": "Delivery Partner A"},
        ],
    )
    (change,) = draft["items"]
    node_url = f"{root}/nodes/{change['node']['id']}"
    applied = await _apply(client, root, admin, draft)
    changed = (await client.get(node_url, headers=admin.cookies)).json()
    assert changed["properties"]["title"]["value"] == "Delivery Coordinator"
    # One value per category: the new Company value replaces Demo Client.
    assert changed["groups"] == ["Delivery Partner A"]
    undo = await client.post(
        f"{root}/change-sets/{draft['id']}/undo",
        headers=admin.headers,
        json={"fingerprint": applied["undo_fingerprint"]},
    )
    assert undo.status_code == 200, undo.text
    restored = (await client.get(node_url, headers=admin.cookies)).json()
    assert restored["properties"]["title"]["value"] == "Project Manager"


async def test_propose_opportunity_task_and_status_changes(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    draft = await _stage(
        client,
        agent,
        root,
        admin,
        "New deal",
        [
            {"kind": "create_opportunity", "name": "DGE Renewal"},
            {
                "kind": "set_attribute",
                "name": "DGE Renewal",
                "attribute": "pain",
                "value": "Manual validation",
            },
            {
                "kind": "set_attribute",
                "name": "DGE Renewal",
                "attribute": "champion",
                "value": "Demo PM",
            },
            {
                "kind": "create_task",
                "title": "Confirm buying process",
                "related": "DGE Renewal",
                "assignee": "Demo FDE A",
                "due_on": "Friday",
            },
        ],
    )
    opportunity, task = draft["items"]
    assert opportunity["notes"]["identify_pain"] == "Manual validation"
    assert task["related"] == {"kind": "temporary", "id": opportunity["id"]}
    assert date.fromisoformat(task["due_on"]).weekday() == 4
    listed = (await client.get(f"{root}/tasks", headers=admin.cookies)).json()
    assert [t for t in listed if t["kind"] != "pick_self_node"] == []
    await _apply(client, root, admin, draft)
    [stored] = [
        t
        for t in (await client.get(f"{root}/tasks", headers=admin.cookies)).json()
        if t["kind"] != "pick_self_node"
    ]
    assert stored["assignee_name"] == "Demo FDE A"

    status = await _stage(
        client,
        agent,
        root,
        admin,
        "Close task",
        [{"kind": "set_task_status", "title": "Confirm buying process", "status": "done"}],
    )
    await _apply(client, root, admin, status)
    closed = [
        t
        for t in (await client.get(f"{root}/tasks", headers=admin.cookies)).json()
        if t["kind"] != "pick_self_node"
    ]
    assert closed[0]["status"] == "done"


async def test_bad_names_and_inputs_return_errors_to_claude_not_http_errors(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    twin = await client.post(
        f"{root}/nodes",
        headers=admin.headers,
        json={"node_type_key": "person", "display_name": "Twin"},
    )
    assert twin.status_code == 201, twin.text
    second = await client.post(
        f"{root}/nodes",
        headers=admin.headers,
        json={"node_type_key": "person", "display_name": "Twin", "acknowledge_duplicates": True},
    )
    assert second.status_code == 201, second.text
    bad_calls = [
        {"kind": "rename_entity", "name": "Nobody Here", "new_name": "X"},
        {"kind": "add_to_group", "name": "Demo PM", "group": "Not A Group"},
        {"kind": "create_entity", "entity_type": "Spaceship", "name": "Voyager"},
        {"kind": "create_entity", "entity_type": "Opportunity", "name": "Deal"},
        # Events and milestones need a date this action can't carry.
        {"kind": "create_entity", "entity_type": "Event", "name": "Kickoff"},
        {"kind": "create_entity", "entity_type": "Milestone", "name": "Go-live"},
        {"kind": "set_attribute", "name": "Demo PM", "attribute": "Shoe size", "value": "42"},
        {"kind": "set_task_status", "title": "No such task", "status": "done"},
        {
            "kind": "connect",
            "from_name": "Demo PM",
            "to_name": "Education Ontology",
            "relationship_type": "Invented link",
        },
    ]
    invalid_shape = {"title": "Try", "actions": [{"kind": "delete_all"}]}
    agent.script(
        use(
            *[("propose_changes", {"title": "Try", "actions": [call]}) for call in bad_calls],
            ("propose_changes", invalid_shape),
        ),
        say("Which one do you mean?"),
    )
    response = await chat(client, root, admin, "Do these")
    assert response.status_code == 200, response.text
    assert response.json()["kind"] == "answer"
    results = agent.tool_results(1)
    assert len(results) == len(bad_calls) + 1 and all(item.get("is_error") for item in results)
    texts = [str(item.get("content")) for item in results]
    assert any("Use create_event" in t for t in texts), texts
    assert any("Use create_milestone" in t for t in texts), texts
    assert (await client.get(f"{root}/change-sets", headers=admin.cookies)).json() == []
    # A duplicated name is ambiguous, never silently picked.
    agent.queue.clear()
    agent.script(
        use(
            (
                "propose_changes",
                {
                    "title": "T",
                    "actions": [{"kind": "rename_entity", "name": "Twin", "new_name": "Solo"}],
                },
            )
        ),
        say("Which Twin?"),
    )
    ambiguous = await chat(client, root, admin, "Rename Twin")
    assert ambiguous.status_code == 200
    message = agent.tool_results(len(agent.calls) - 1)[0]
    assert message["is_error"] and "Twin" in message["content"]


async def test_second_change_set_in_one_turn_is_refused(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    one = {
        "title": "One",
        "actions": [{"kind": "create_entity", "entity_type": "Person", "name": "A1"}],
    }
    two = {
        "title": "Two",
        "actions": [{"kind": "create_entity", "entity_type": "Person", "name": "B1"}],
    }
    agent.script(use(("propose_changes", one), ("propose_changes", two)), say("Done."))
    response = await chat(client, root, admin, "Add A1 and B1")
    assert response.json()["kind"] == "draft"
    results = agent.tool_results(1)
    assert not results[0].get("is_error") and results[1]["is_error"]
    assert len((await client.get(f"{root}/change-sets", headers=admin.cookies)).json()) == 1


async def test_viewer_can_read_but_cannot_stage(client: AsyncClient, agent: Scripted) -> None:
    root, admin = await _seed(client)
    viewer = await _viewer(client, root, admin)
    agent.script(
        use(
            (
                "propose_changes",
                {
                    "title": "Sneaky",
                    "actions": [{"kind": "create_entity", "entity_type": "Person", "name": "Eve"}],
                },
            )
        ),
        say("I cannot prepare changes for you."),
    )
    response = await chat(client, root, viewer, "Add Eve")
    assert response.status_code == 200, response.text
    assert "propose_changes" not in agent.calls[0]["tools"]
    assert "cannot prepare changes" in agent.calls[0]["system"]
    assert agent.tool_results(1)[0]["is_error"]
    assert (await client.get(f"{root}/change-sets", headers=admin.cookies)).json() == []
    agent.script(use(("inspect_node", {"name": "Demo PM"})), finish("[Known](cite:0)."))
    answer = await chat(client, root, viewer, "Who is Demo PM?")
    assert answer.json()["kind"] == "answer" and answer.json()["answer"]["findings"]


# --- boundaries ----------------------------------------------------------------------------


async def test_foreign_focus_is_404_and_real_workspace_refuses(
    client: AsyncClient, agent: Scripted, owner_db: OwnerDB
) -> None:
    root, admin = await _seed(client)
    other = await create_test_session("agent-other@synthetic.test")
    other_ws = await create_ws(client, other)
    seeded = await client.post(f"/api/v1/workspaces/{other_ws}/demo-seed", headers=other.headers)
    foreign = seeded.json()["focus_node_id"]
    response = await chat(client, root, admin, "Describe this", focus_node_id=foreign)
    assert response.status_code == 404
    assert not agent.calls

    own = (await client.get(f"{root}/nodes", headers=admin.cookies)).json()["items"][0]
    agent.script(say("Selected."))
    focused = await chat(client, root, admin, "Describe this", focus_node_id=own["id"])
    assert focused.status_code == 200
    assert own["display_name"] in agent.calls[0]["messages"][-1]["content"]


@pytest.mark.parametrize(
    ("status_code", "fragment"),
    [
        (None, "could not complete"),
        (401, "credentials"),
        (404, "configured model"),
        (429, "rate-limited"),
        (503, "temporarily unavailable"),
        (400, "rejected the request (HTTP 400)"),
    ],
)
async def test_provider_failure_maps_to_503_with_a_status_message(
    client: AsyncClient, agent: Scripted, status_code: int | None, fragment: str
) -> None:
    root, admin = await _seed(client)
    agent.script(ProviderUnavailable(status_code=status_code))
    response = await chat(client, root, admin, "hello")
    assert response.status_code == 503
    assert fragment in response.json()["detail"]


async def test_fake_and_disabled_modes(app: FastAPI, client: AsyncClient) -> None:
    root, admin = await _seed(client)
    app.state.llm_mode = "fake"
    response = await chat(client, root, admin, "Who leads the education ontology?")
    assert response.status_code == 200
    assert response.json()["kind"] == "message"
    assert "OCTOPUS_LLM=anthropic" in response.json()["message"]
    assert (await client.get(f"{root}/ai/status", headers=admin.cookies)).json() == {
        "provider": "fake"
    }
    app.state.llm_mode = "disabled"
    app.state.llm_provider = None
    assert (await chat(client, root, admin, "hello")).status_code == 503


async def test_removed_flags_endpoints_and_long_messages_are_rejected(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    for extra in ({"unknown_flag": True}, {"allow_chat_to_claude": True}, {"draft_context": None}):
        assert (await chat(client, root, admin, "hello", **extra)).status_code == 422
    assert (await chat(client, root, admin, "x" * 2001)).status_code == 422
    assert (await chat(client, root, admin, "   ")).status_code == 422
    for path in ("ask", "propose", "capture", "project-kickoff"):
        gone = await client.post(f"{root}/ai/{path}", headers=admin.headers, json={})
        assert gone.status_code in {404, 405}
    assert not agent.calls
    assert isinstance(AiUnavailable(), Exception)


# --- saved chat ----------------------------------------------------------------------------


async def test_chat_history_restore_isolation_and_reset(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    path = f"{root}/ai/chat/history"
    initial = await client.get(path, headers=admin.cookies)
    assert initial.json() == {"generation": 0, "turns": []}
    assert initial.headers["cache-control"] == "no-store"

    question = {"request": "Who leads?", "request_id": str(uuid4()), "history_generation": 0}
    agent.script(
        use(("inspect_node", {"name": "Education Ontology"})), finish("[Demo PM](cite:0).")
    )
    answer = await client.post(f"{root}/ai/chat", headers=admin.headers, json=question)
    assert answer.status_code == 200, answer.text
    retry = await client.post(f"{root}/ai/chat", headers=admin.headers, json=question)
    assert retry.json() == answer.json()
    assert len(agent.calls) == 2  # the retry is served from the saved turn
    different = await client.post(
        f"{root}/ai/chat", headers=admin.headers, json={**question, "request": "Who is PM?"}
    )
    assert different.status_code == 409

    agent.script(
        use(
            (
                "propose_changes",
                {
                    "title": "New person",
                    "actions": [
                        {"kind": "create_entity", "entity_type": "Person", "name": "Casey"}
                    ],
                },
            )
        ),
        say("Prepared Casey."),
    )
    draft = await client.post(
        f"{root}/ai/chat",
        headers=admin.headers,
        json={**question, "request": "Add Casey", "request_id": str(uuid4())},
    )
    assert draft.status_code == 200, draft.text
    draft_id = draft.json()["draft"]["change_set_id"]
    restored = (await client.get(path, headers=admin.cookies)).json()
    said, prepared = restored["turns"]
    assert said["result"] == answer.json()
    assert prepared["result"]["draft"]["change_set_id"] == draft_id

    # The next turn sends the saved turns to Claude as plain conversation.
    agent.script(say("Casey was prepared."))
    follow = await client.post(
        f"{root}/ai/chat",
        headers=admin.headers,
        json={
            "request": "What did you prepare?",
            "request_id": str(uuid4()),
            "history_generation": 0,
        },
    )
    assert follow.status_code == 200, follow.text
    sent = agent.calls[-1]["messages"]
    assert [m["role"] for m in sent] == ["user", "assistant", "user", "assistant", "user"]
    assert sent[1]["content"] == "Demo PM."
    assert sent[3]["content"] == "Prepared Casey."

    viewer = await _viewer(client, root, admin)
    assert (await client.get(path, headers=viewer.cookies)).json()["turns"] == []
    agent.script(say("Hi."))
    mine = await client.post(f"{root}/ai/chat", headers=viewer.headers, json=question)
    assert mine.status_code == 200, mine.text
    assert agent.calls[-1]["messages"] == [{"role": "user", "content": "Who leads?"}]
    outsider = await create_test_session("agent-outsider@synthetic.test")
    assert (await client.get(path, headers=outsider.cookies)).status_code == 404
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


async def test_only_the_last_eight_turns_are_sent_and_legacy_turns_are_skipped(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    for index in range(10):
        agent.script(say(f"Reply {index}"))
        sent = await chat(client, root, admin, f"Message {index}", history_generation=0)
        assert sent.status_code == 200, sent.text
    agent.script(say("Latest"))
    await chat(client, root, admin, "Final", history_generation=0)
    sent = agent.calls[-1]["messages"]
    assert len(sent) == 17
    assert sent[0]["content"] == "Message 2" and sent[-1]["content"] == "Final"

    # A turn saved by a removed chat flow (e.g. the old timeline answer) must not break history.
    ws_id = UUID(root.rsplit("/", 1)[1])
    legacy = {"kind": "timeline", "title": "x", "message": "y"}
    async with workspace_session(ws_id, admin.user_id) as session:
        await session.execute(
            text(
                "INSERT INTO ai_chat_turn "
                "(workspace_id, user_id, request_id, digest, message, result) "
                "VALUES (:ws, :uid, :id, 'x', 'Legacy', CAST(:r AS jsonb))"
            ),
            {"ws": ws_id, "uid": admin.user_id, "id": uuid4(), "r": json.dumps(legacy)},
        )
    history = (await client.get(f"{root}/ai/chat/history", headers=admin.cookies)).json()
    assert "Legacy" not in [turn["message"] for turn in history["turns"]]
    assert history["turns"][-1]["message"] == "Final"


def test_propose_changes_tool_schema_is_inline_strict_and_bounded() -> None:
    from octopus.modules.ai.changes import PROPOSE_TOOL

    schema = PROPOSE_TOOL["input_schema"]
    assert isinstance(schema, dict)
    dumped = json.dumps(schema)
    assert "$ref" not in dumped and "$defs" not in dumped
    assert schema["additionalProperties"] is False
    assert schema["properties"]["actions"]["maxItems"] == 20
    kinds = {
        option["properties"]["kind"]["const"]
        for option in schema["properties"]["actions"]["items"]["oneOf"]
    }
    assert kinds == {
        "create_entity",
        "rename_entity",
        "connect",
        "set_attribute",
        "set_power_interest",
        "create_event",
        "update_event",
        "create_milestone",
        "update_milestone",
        "add_note",
        "add_client_entry",
        "edit_client_entry",
        "add_to_group",
        "create_task",
        "set_task_status",
        "create_opportunity",
    }


# --- web search (ADR-0028) -----------------------------------------------------------------


async def test_web_search_only_when_asked_resumes_paused_turns_and_keeps_real_links(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    agent.script(say("No web."))
    assert (await chat(client, root, admin, "hello")).status_code == 200
    assert "web_search" not in agent.calls[0]["tools"]
    assert "Web search is on" not in agent.calls[0]["system"]

    searched = [
        {
            "type": "server_tool_use",
            "id": "srvtoolu_1",
            "name": "web_search",
            "input": {"query": "Demo Delivery Office"},
        },
        {
            "type": "web_search_tool_result",
            "tool_use_id": "srvtoolu_1",
            "content": [
                {
                    "type": "web_search_result",
                    "url": "https://example.org/about",
                    "title": "About",
                    "encrypted_content": "x",
                }
            ],
        },
    ]
    agent.script(
        AgentTurn(content=searched, paused=True, web_urls=["https://example.org/about"]),
        say(
            "It is [a delivery office](https://example.org/about), "
            "[says a stranger](https://evil.example/steal)."
        ),
    )
    response = await chat(client, root, admin, "Look up Demo Delivery Office online", web=True)
    assert response.status_code == 200, response.text
    assert response.json() == {
        "kind": "message",
        "message": "It is [a delivery office](https://example.org/about), says a stranger.",
        "web_sources": ["https://example.org/about"],
    }
    first, resumed = agent.calls[1], agent.calls[2]
    assert "web_search" in first["tools"] and "Web search is on" in first["system"]
    # The paused turn goes back unchanged, with no extra user message, so the search resumes.
    assert resumed["messages"][-1] == {"role": "assistant", "content": searched}


def test_only_searched_urls_stay_links_whatever_their_shape() -> None:
    from octopus.modules.ai.agent import keep_web_links

    good = "https://example.org/about"
    long_text = "x" * 300
    long_url = "https://attacker.example/?d=" + "n" * 3000
    text = (
        f"[ok]({good}) [{long_text}](https://attacker.example/a) [y]({long_url}) "
        "[z](https://attacker.example/\x1cb) [j](javascript:alert(1)) [c](cite:0)"
    )
    kept, sources = keep_web_links(text, {good})
    assert sources == [good]
    assert kept == f"[ok]({good}) {long_text} y z j) [c](cite:0)"
    # With web search off nothing is vetted, so no web link survives.
    assert keep_web_links(f"[ok]({good})", set()) == ("ok", [])


async def test_web_search_count_is_capped_per_message(client: AsyncClient, agent: Scripted) -> None:
    root, admin = await _seed(client)
    search = {"type": "server_tool_use", "id": "s", "name": "web_search", "input": {"query": "q"}}
    agent.script(*[AgentTurn(content=[search, search, search], paused=True) for _ in range(4)])
    response = await chat(client, root, admin, "Look everything up", web=True)
    assert response.status_code == 503
    assert "web search limit" in response.text


async def test_web_flag_must_be_a_boolean(client: AsyncClient, agent: Scripted) -> None:
    root, admin = await _seed(client)
    response = await chat(client, root, admin, "hello", web="yes please")
    assert response.status_code == 422


# --- schema discovery ----------------------------------------------------------------------


async def _ontology_type(client: AsyncClient, root: str, admin: SignedInUser) -> None:
    made = await client.post(
        f"{root}/node-types",
        headers=admin.headers,
        json={"label": "Government Organisation Ontology"},
    )
    assert made.status_code == 201, made.text
    for field in (
        {"label": "Description", "datatype": "long_text"},
        {"label": "URL", "datatype": "url"},
        {"label": "Number of objects", "datatype": "number"},
        {"label": "Example object types", "datatype": "text_list"},
    ):
        added = await client.post(
            f"{root}/node-types/{made.json()['id']}/properties", headers=admin.headers, json=field
        )
        assert added.status_code == 201, added.text


async def test_schema_is_readable_and_close_names_create_a_full_record(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    await _ontology_type(client, root, admin)
    # The user's words, not the configured names: Octopilot maps them itself.
    actions = [
        {"kind": "create_entity", "entity_type": "Government Entity Ontology", "name": "DCT"},
        {
            "kind": "set_attribute",
            "name": "DCT",
            "attribute": "URL field",
            "value": "https://dct.example",
        },
        {"kind": "set_attribute", "name": "DCT", "attribute": "number of objects", "value": "41"},
        {
            "kind": "set_attribute",
            "name": "DCT",
            "attribute": "example objects types",
            "value": "visitor\nhotel\nattraction",
        },
        {"kind": "set_attribute", "name": "DCT", "attribute": "description", "value": "Tourism."},
    ]
    agent.script(
        use(("describe_schema", {}), ("describe_schema", {"node_type": "government ontology"})),
        use(("propose_changes", {"title": "Create DCT", "actions": actions})),
        say("Prepared."),
    )
    response = await chat(client, root, admin, "Create DCT")
    assert response.status_code == 200, response.text
    assert response.json()["kind"] == "draft", agent.tool_results(2)
    overview, one = (json.loads(r["content"]) for r in agent.tool_results(1))
    assert "Government Organisation Ontology" in overview["details"]
    assert "Number of objects (number)" in one["details"]
    assert "Example object types (list of short texts" in one["details"]
    assert (
        "Relationship types" in overview["details"]
        and "Group category Company" in overview["details"]
    )
    draft = (
        await client.get(
            f"{root}/change-sets/{response.json()['draft']['change_set_id']}",
            headers=admin.cookies,
        )
    ).json()
    (created,) = draft["items"]
    values = {key: prop["value"] for key, prop in created["node"]["properties"].items()}
    assert sorted(values.values(), key=str) == sorted(
        ["https://dct.example", "41", ["visitor", "hotel", "attraction"], "Tourism."], key=str
    )
    applied = await _apply(client, root, admin, draft)
    assert applied["status"] == "applied", applied


async def test_unknown_field_error_lists_the_types_fields(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    await _ontology_type(client, root, admin)
    actions = [
        {"kind": "create_entity", "entity_type": "Government Organisation Ontology", "name": "DCT"},
        {"kind": "set_attribute", "name": "DCT", "attribute": "Headcount", "value": "3"},
    ]
    agent.script(
        use(("propose_changes", {"title": "Create DCT", "actions": actions})), say("Which field?")
    )
    response = await chat(client, root, admin, "Create DCT")
    assert response.status_code == 200, response.text
    (result,) = agent.tool_results(1)
    assert result.get("is_error")
    assert "Its fields: Description, URL, Number of objects, Example object types" in str(
        result["content"]
    )


def test_closest_names_prefers_exact_and_refuses_ties() -> None:
    from octopus.modules.ai.service import closest_names

    names = ["Government Organisation Ontology", "Government Organisation", "Person"]

    def pick(word: str) -> list[str]:
        return closest_names(word, names, lambda n: [n])

    assert pick("persons") == ["Person"]
    assert pick("government organisation") == ["Government Organisation"]
    assert pick("Government Entity Ontology") == ["Government Organisation Ontology"]
    assert pick("Spaceship") == []
    assert sorted(pick("government")) == [
        "Government Organisation",
        "Government Organisation Ontology",
    ]
    assert len(pick("Government Organisations Ontologies")) >= 1
