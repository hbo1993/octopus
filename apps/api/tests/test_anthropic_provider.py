"""Provider wire contract. MockTransport keeps this suite offline."""

import json
from uuid import uuid4

import httpx
import pytest
from pydantic import SecretStr

from octopus.modules.ai.anthropic import AnthropicProvider, ProviderUnavailable
from octopus.modules.ai.budget import PilotBudget, PilotLimitReached
from octopus.modules.ai.schemas import Citation, Finding

MODEL = "claude-sonnet-synthetic-test"


def _finding() -> Finding:
    return Finding(
        statement="Programme A is led by Demo PM",
        citations=[
            Citation(
                kind="relationship",
                id=uuid4(),
                focus_node_id=uuid4(),
                label="Synthetic label",
                claim_type="fact",
                verification="unverified",
            )
        ],
    )


async def test_anthropic_messages_bounds_and_payload() -> None:
    finding = _finding()
    seen: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        assert str(request.url) == "https://api.anthropic.com/v1/messages"
        assert request.headers["anthropic-version"] == "2023-06-01"
        assert request.headers["x-api-key"] == "synthetic-test-key"
        body = json.loads(request.content)
        assert body["model"] == MODEL
        assert body["max_tokens"] == 256
        assert "tools" not in body
        assert body["output_config"]["format"]["type"] == "json_schema"
        content = request.content.decode()
        assert str(finding.citations[0].id) not in content
        assert str(finding.citations[0].focus_node_id) not in content
        assert "synthetic-test-key" not in content
        return httpx.Response(
            200,
            json={
                "stop_reason": "end_turn",
                "content": [{"type": "text", "text": '{"indexes":[0]}'}],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        provider = AnthropicProvider(SecretStr("synthetic-test-key"), MODEL, client=client)
        await provider.plan("Who leads Programme A?", has_focus=False)
        assert seen == []
        assert await provider.select_findings("Select graph claims.", [finding]) == [0]
        assert len(seen) == 1


@pytest.mark.parametrize(
    ("status", "reply", "headers"),
    [
        (302, {}, {"location": "https://example.test/"}),
        (429, {}, {}),
        (200, {"stop_reason": "max_tokens", "content": []}, {}),
        (
            200,
            {"stop_reason": "end_turn", "content": [{"type": "text", "text": '{"indexes":["0"]}'}]},
            {},
        ),
        (
            200,
            {
                "stop_reason": "end_turn",
                "content": [{"type": "text", "text": '{"indexes":[0],"extra":true}'}],
            },
            {},
        ),
        (200, {"stop_reason": "end_turn", "content": [{"type": "text", "text": "x" * 70000}]}, {}),
    ],
)
async def test_anthropic_rejects_bad_responses(
    status: int,
    reply: dict[str, object],
    headers: dict[str, str],
) -> None:
    hits = 0

    def respond(_: httpx.Request) -> httpx.Response:
        nonlocal hits
        hits += 1
        return httpx.Response(status, json=reply, headers=headers)

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(respond), follow_redirects=True
    ) as client:
        provider = AnthropicProvider(SecretStr("synthetic-test-key"), MODEL, client=client)
        with pytest.raises(ProviderUnavailable):
            await provider.select_findings("Select graph claims.", [_finding()])
        assert hits == 1


async def test_live_provider_budget_counts_outbound_calls() -> None:
    hits = 0

    def respond(_: httpx.Request) -> httpx.Response:
        nonlocal hits
        hits += 1
        return httpx.Response(200, json={"stop_reason": "refusal", "content": []})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        provider = PilotBudget(AnthropicProvider(SecretStr("test"), MODEL, client=client))
        for _ in range(30):
            assert await provider.select_findings("Select graph claims.", [_finding()]) == []
        await provider.plan("Who leads Programme A?", has_focus=False)
        with pytest.raises(PilotLimitReached):
            await provider.select_findings("Select graph claims.", [_finding()])
        assert hits == 30
