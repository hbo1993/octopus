"""Provider wire contract. MockTransport keeps this suite offline."""

import json
from typing import Any

import httpx
import pytest
from pydantic import SecretStr

from octopus.modules.ai.anthropic import AnthropicProvider, ProviderUnavailable
from octopus.modules.ai.budget import PilotBudget, PilotLimitReached
from octopus.modules.ai.fake import FakeProvider

MODEL = "claude-sonnet-synthetic-test"
TOOLS: list[dict[str, object]] = [{"name": "search_nodes", "input_schema": {"type": "object"}}]
MESSAGES: list[dict[str, object]] = [{"role": "user", "content": "hello"}]


def _provider(respond: Any, **kwargs: Any) -> tuple[AnthropicProvider, httpx.AsyncClient]:
    client = httpx.AsyncClient(transport=httpx.MockTransport(respond), **kwargs)
    return AnthropicProvider(SecretStr("synthetic-test-key"), MODEL, client=client), client


async def _converse(provider: AnthropicProvider) -> Any:
    return await provider.converse(system="Be careful.", tools=TOOLS, messages=MESSAGES)


async def test_converse_uses_auto_tool_choice_and_tolerates_caller_field() -> None:
    seen: list[dict[str, Any]] = []

    def respond(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://api.anthropic.com/v1/messages"
        assert request.headers["anthropic-version"] == "2023-06-01"
        assert request.headers["x-api-key"] == "synthetic-test-key"
        assert "synthetic-test-key" not in request.content.decode()
        seen.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={
                "stop_reason": "tool_use",
                "content": [
                    {"type": "text", "text": "Looking."},
                    {
                        "type": "tool_use",
                        "id": "toolu_1",
                        "name": "search_nodes",
                        "input": {"query": "Demo"},
                        "caller": {"type": "direct"},
                    },
                ],
            },
        )

    provider, client = _provider(respond)
    async with client:
        turn = await _converse(provider)
    body = seen[0]
    assert body["model"] == MODEL
    assert body["tool_choice"] == {"type": "auto"}
    assert body["tools"] == TOOLS and body["system"] == "Be careful."
    assert body["messages"] == MESSAGES
    assert [(call.id, call.name, call.input) for call in turn.calls] == [
        ("toolu_1", "search_nodes", {"query": "Demo"})
    ]
    # Echoed assistant blocks are rebuilt: the extra `caller` field is never sent back.
    assert turn.content == [
        {"type": "text", "text": "Looking."},
        {"type": "tool_use", "id": "toolu_1", "name": "search_nodes", "input": {"query": "Demo"}},
    ]


async def test_converse_uses_the_requested_model_when_given() -> None:
    seen: list[dict[str, Any]] = []

    def respond(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(
            200, json={"stop_reason": "end_turn", "content": [{"type": "text", "text": "ok"}]}
        )

    provider, client = _provider(respond)
    async with client:
        await provider.converse(system="s", tools=TOOLS, messages=MESSAGES, model="claude-opus-5-5")
        await _converse(provider)
    assert [body["model"] for body in seen] == ["claude-opus-5-5", MODEL]


async def test_converse_returns_plain_text_final() -> None:
    def respond(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"stop_reason": "end_turn", "content": [{"type": "text", "text": "Hi there!"}]},
        )

    provider, client = _provider(respond)
    async with client:
        turn = await _converse(provider)
    assert turn.text == "Hi there!" and not turn.calls


async def test_http_error_exposes_only_status_code() -> None:
    def respond(_: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": {"message": "secret provider detail"}})

    provider, client = _provider(respond)
    async with client:
        with pytest.raises(ProviderUnavailable) as error:
            await _converse(provider)
    assert error.value.status_code == 401
    assert "secret provider detail" not in str(error.value)


@pytest.mark.parametrize(
    ("status", "reply", "headers"),
    [
        (500, {"error": "x"}, {}),
        (302, {}, {"location": "https://example.invalid/"}),
        (200, {"stop_reason": "end_turn", "content": []}, {}),
        (200, {"stop_reason": "refusal", "content": [{"type": "text", "text": "no"}]}, {}),
        (200, {"stop_reason": "max_tokens", "content": [{"type": "text", "text": "cut"}]}, {}),
        (200, {"stop_reason": "tool_use", "content": [{"type": "text", "text": "x"}]}, {}),
        (200, {"stop_reason": "tool_use", "content": [{"type": "tool_use", "id": "1"}]}, {}),
        (200, {"stop_reason": "end_turn", "content": [{"type": "text", "text": "x" * 70000}]}, {}),
        (
            200,
            {"stop_reason": "end_turn", "content": [{"type": "text", "text": "x"}]},
            {"content-encoding": "gzip"},
        ),
    ],
)
async def test_converse_rejects_bad_responses(
    status: int, reply: dict[str, object], headers: dict[str, str]
) -> None:
    hits = 0

    def respond(_: httpx.Request) -> httpx.Response:
        nonlocal hits
        hits += 1
        return httpx.Response(status, json=reply, headers=headers)

    provider, client = _provider(respond, follow_redirects=True)
    async with client:
        with pytest.raises(ProviderUnavailable):
            await _converse(provider)
    assert hits == 1


async def test_bootstrap_calls_use_structured_output_and_validate_the_reply() -> None:
    seen: list[dict[str, Any]] = []

    def respond(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        text = json.dumps({"node_types": [], "relationship_types": [], "groups": []})
        if len(seen) == 2:
            text = "not json"
        return httpx.Response(
            200, json={"stop_reason": "end_turn", "content": [{"type": "text", "text": text}]}
        )

    provider, client = _provider(respond)
    async with client:
        scan = await provider.scan_schema("Synthetic section", {})
        assert scan.node_types == []
        with pytest.raises(ProviderUnavailable):
            await provider.scan_schema("Synthetic section", {})
    body = seen[0]
    assert "tools" not in body and "tool_choice" not in body
    assert body["output_config"]["format"]["type"] == "json_schema"
    assert "Synthetic section" in body["messages"][0]["content"]


async def test_provider_budget_counts_outbound_calls_and_fake_provider_declines() -> None:
    hits = 0

    def respond(_: httpx.Request) -> httpx.Response:
        nonlocal hits
        hits += 1
        return httpx.Response(
            200, json={"stop_reason": "end_turn", "content": [{"type": "text", "text": "ok"}]}
        )

    provider, client = _provider(respond)
    async with client:
        budget = PilotBudget(provider)
        for _ in range(30):
            assert (await budget.converse(system="s", tools=TOOLS, messages=MESSAGES)).text == "ok"
        with pytest.raises(PilotLimitReached):
            await budget.converse(system="s", tools=TOOLS, messages=MESSAGES)
        with pytest.raises(RuntimeError):
            await budget.scan_schema("section", {})
    assert hits == 30
    with pytest.raises(ProviderUnavailable):
        await FakeProvider().converse(system="s", tools=TOOLS, messages=MESSAGES)


THINKING = {"type": "thinking", "thinking": "", "signature": "sig-synthetic"}


async def test_bootstrap_reads_the_text_after_a_thinking_block() -> None:
    # Current models answer with a thinking block before the text (regression: every import failed).
    def respond(_: httpx.Request) -> httpx.Response:
        text = json.dumps({"node_types": [], "relationship_types": [], "groups": []})
        return httpx.Response(
            200,
            json={"stop_reason": "end_turn", "content": [THINKING, {"type": "text", "text": text}]},
        )

    provider, client = _provider(respond)
    async with client:
        scan = await provider.scan_schema("Synthetic section", {})
    assert scan.node_types == []


async def test_bootstrap_still_rejects_two_text_blocks() -> None:
    def respond(_: httpx.Request) -> httpx.Response:
        text = json.dumps({"node_types": [], "relationship_types": [], "groups": []})
        blocks = [{"type": "text", "text": text}, {"type": "text", "text": text}]
        return httpx.Response(200, json={"stop_reason": "end_turn", "content": blocks})

    provider, client = _provider(respond)
    async with client:
        with pytest.raises(ProviderUnavailable):
            await provider.scan_schema("Synthetic section", {})


async def test_converse_echoes_thinking_blocks_unchanged_and_in_order() -> None:
    redacted = {"type": "redacted_thinking", "data": "opaque-synthetic"}

    def respond(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "stop_reason": "tool_use",
                "content": [
                    THINKING,
                    redacted,
                    {"type": "tool_use", "id": "toolu_1", "name": "search_nodes", "input": {}},
                ],
            },
        )

    provider, client = _provider(respond)
    async with client:
        turn = await _converse(provider)
    assert turn.content == [
        THINKING,
        redacted,
        {"type": "tool_use", "id": "toolu_1", "name": "search_nodes", "input": {}},
    ]


def test_strict_schemas_keep_fields_named_like_schema_keywords() -> None:
    # Regression: a field called `description` was stripped as if it were an annotation,
    # so Claude could leave it out and the reply failed validation.
    from octopus.modules.bootstrap.provider import CONSOLIDATE_SCHEMA, EXTRACT_SCHEMA, SCAN_SCHEMA

    def objects(node: Any) -> list[dict[str, Any]]:
        found: list[dict[str, Any]] = []
        if isinstance(node, dict):
            if node.get("type") == "object":
                found.append(node)
            for value in node.values():
                found.extend(objects(value))
        elif isinstance(node, list):
            for item in node:
                found.extend(objects(item))
        return found

    node_type = next(
        o for o in objects(SCAN_SCHEMA["properties"]["node_types"]) if "label" in o["properties"]
    )
    assert "description" in node_type["properties"]
    for schema in (SCAN_SCHEMA, CONSOLIDATE_SCHEMA, EXTRACT_SCHEMA):
        for obj in objects(schema):
            assert sorted(obj["required"]) == sorted(obj["properties"])
            assert all(isinstance(v, dict) for v in obj["properties"].values())


async def test_web_search_blocks_are_echoed_and_pause_turn_is_returned() -> None:
    from octopus.modules.ai.anthropic import WEB_SEARCH_TOOL

    result = {
        "type": "web_search_tool_result",
        "tool_use_id": "srvtoolu_1",
        "content": [
            {
                "type": "web_search_result",
                "url": "https://example.org/a",
                "title": "A",
                "encrypted_content": "abc",
                "page_age": None,
            },
            {
                "type": "web_search_result",
                "url": "http://insecure.example/b",
                "title": "B",
                "encrypted_content": "def",
            },
        ],
    }

    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "stop_reason": "pause_turn",
                "content": [
                    {
                        "type": "server_tool_use",
                        "id": "srvtoolu_1",
                        "name": "web_search",
                        "input": {"query": "Demo"},
                        "caller": {"type": "direct"},
                    },
                    result,
                ],
            },
        )

    provider, client = _provider(respond)
    async with client:
        turn = await provider.converse(
            system="s", tools=[*TOOLS, WEB_SEARCH_TOOL], messages=MESSAGES
        )
    assert turn.paused and not turn.calls
    assert turn.content == [
        {
            "type": "server_tool_use",
            "id": "srvtoolu_1",
            "name": "web_search",
            "input": {"query": "Demo"},
        },
        {
            "type": "web_search_tool_result",
            "tool_use_id": "srvtoolu_1",
            "content": result["content"],
        },
    ]
    # Only https result URLs may be linked in the answer.
    assert list(turn.web_urls) == ["https://example.org/a"]


async def test_web_blocks_without_the_web_tool_are_ignored() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "stop_reason": "end_turn",
                "content": [
                    {"type": "web_search_tool_result", "tool_use_id": "x", "content": []},
                    {"type": "text", "text": "Hi."},
                ],
            },
        )

    provider, client = _provider(respond)
    async with client:
        turn = await _converse(provider)
    assert turn.content == [{"type": "text", "text": "Hi."}] and not turn.web_urls


async def test_pause_turn_without_the_web_tool_is_refused() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"stop_reason": "pause_turn", "content": []})

    provider, client = _provider(respond)
    async with client:
        with pytest.raises(ProviderUnavailable):
            await _converse(provider)
