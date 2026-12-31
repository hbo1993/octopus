"""Anthropic Messages adapter: the agent conversation and the bootstrap extraction calls."""

import json
from asyncio import timeout
from collections.abc import Sequence
from typing import Any, cast

import httpx
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError

from octopus.modules.ai.provider import AgentTurn, ProviderUnavailable, ToolCall
from octopus.modules.bootstrap.provider import (
    CONSOLIDATE_SCHEMA,
    CONSOLIDATE_SYSTEM,
    EXTRACT_SCHEMA,
    EXTRACT_SYSTEM,
    SCAN_SCHEMA,
    SCAN_SYSTEM,
    Consolidation,
    RecordExtraction,
    SchemaScan,
)

__all__ = ["AnthropicProvider", "ProviderUnavailable"]

MESSAGES_URL = "https://api.anthropic.com/v1/messages"
_RESPONSE_BYTES = 64 * 1024
_TIMEOUT_SECONDS = 12
# One bootstrap call reads up to one section and may return dozens of records.
_BOOTSTRAP_SECONDS = 55
_BOOTSTRAP_BYTES = 512 * 1024
_MAX_TOKENS = 2048
# A turn that may search the web runs searches server-side and returns their (large) results.
_WEB_SECONDS = 60
_WEB_BYTES = 1024 * 1024
WEB_SEARCH_TOOL: dict[str, object] = {
    "type": "web_search_20250305",
    "name": "web_search",
    "max_uses": 5,
}
_THINKING = frozenset({"thinking", "redacted_thinking"})


def _guided(payload: dict[str, Any], instructions: str) -> dict[str, Any]:
    """Add the import user's modelling instructions, when there are any."""
    return {"instructions": instructions, **payload} if instructions.strip() else payload


class _Block(BaseModel):
    # Responses may carry extra fields such as `caller`; they are ignored and never echoed back.
    model_config = ConfigDict(extra="ignore")
    type: str
    text: str | None = None
    id: str | None = Field(default=None, max_length=100)
    name: str | None = Field(default=None, max_length=100)
    input: dict[str, Any] | None = None
    # Thinking blocks: current models put them before the answer. They are echoed back unchanged.
    thinking: str | None = None
    signature: str | None = None
    data: str | None = None
    # Web search result blocks: echoed back unchanged on the next request.
    tool_use_id: str | None = Field(default=None, max_length=100)
    content: Any = None


class _Reply(BaseModel):
    stop_reason: str
    content: list[_Block]


class AnthropicProvider:
    def __init__(
        self,
        api_key: SecretStr,
        model: str,
        *,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        self._api_key = api_key
        self._model = model
        self._client = client

    async def converse(
        self,
        *,
        system: str,
        tools: Sequence[dict[str, object]],
        messages: Sequence[dict[str, object]],
        model: str | None = None,
    ) -> AgentTurn:
        # This model rejects tool_choice types "any" and "tool" (HTTP 400); only "auto" works.
        web = any(tool.get("type") == WEB_SEARCH_TOOL["type"] for tool in tools)
        reply = await self._call(
            {
                # A chat may ask for another model from the fixed list in schemas.CHAT_MODELS.
                "model": model or self._model,
                "max_tokens": _MAX_TOKENS,
                "system": system,
                "messages": list(messages),
                # A plain text call (e.g. a rewrite) sends no tools: the API rejects a
                # tool_choice without them.
                **({"tools": list(tools), "tool_choice": {"type": "auto"}} if tools else {}),
            },
            **({"seconds": _WEB_SECONDS, "limit": _WEB_BYTES} if web else {}),
        )
        # A search may pause the turn; without the web tool nothing can.
        if reply.stop_reason not in {"tool_use", "end_turn", *(("pause_turn",) if web else ())}:
            raise ProviderUnavailable()
        content: list[dict[str, object]] = []
        calls: list[ToolCall] = []
        texts: list[str] = []
        urls: list[str] = []
        for block in reply.content:
            if block.type == "thinking":
                if block.thinking is None or block.signature is None:
                    raise ProviderUnavailable()
                content.append(
                    {"type": "thinking", "thinking": block.thinking, "signature": block.signature}
                )
            elif block.type == "redacted_thinking":
                if block.data is None:
                    raise ProviderUnavailable()
                content.append({"type": "redacted_thinking", "data": block.data})
            elif block.type == "text" and block.text is not None:
                content.append({"type": "text", "text": block.text})
                texts.append(block.text)
            elif block.type == "tool_use":
                if block.id is None or block.name is None or block.input is None:
                    raise ProviderUnavailable()
                content.append(
                    {"type": "tool_use", "id": block.id, "name": block.name, "input": block.input}
                )
                calls.append(ToolCall(block.id, block.name, block.input))
            elif block.type == "server_tool_use" and web:
                if block.id is None or block.name is None or block.input is None:
                    raise ProviderUnavailable()
                content.append(
                    {
                        "type": "server_tool_use",
                        "id": block.id,
                        "name": block.name,
                        "input": block.input,
                    }
                )
            elif block.type == "web_search_tool_result" and web:
                if block.tool_use_id is None or block.content is None:
                    raise ProviderUnavailable()
                content.append(
                    {
                        "type": "web_search_tool_result",
                        "tool_use_id": block.tool_use_id,
                        "content": block.content,
                    }
                )
                # A failed search returns one error object instead of a list of results.
                if isinstance(block.content, list):
                    for item in cast(list[object], block.content):
                        if isinstance(item, dict):
                            url = cast(dict[str, object], item).get("url")
                            if isinstance(url, str) and url.startswith("https://"):
                                urls.append(url)
        # Web answers come in many text blocks (one per cited passage) that form one paragraph.
        text = ("" if web else "\n").join(texts).strip()
        if reply.stop_reason == "pause_turn":
            return AgentTurn(content=content, text=text, paused=True, web_urls=urls)
        if reply.stop_reason == "tool_use" and not calls:
            raise ProviderUnavailable()
        if reply.stop_reason == "end_turn" and (calls or not text):
            raise ProviderUnavailable()
        return AgentTurn(content=content, calls=calls, text=text, web_urls=urls)

    async def _bootstrap[M: BaseModel](
        self, system: str, content: dict[str, object], schema: dict[str, Any], model: type[M]
    ) -> M:
        reply = await self._call(
            {
                "model": self._model,
                "max_tokens": 16000,
                "system": system,
                "messages": [{"role": "user", "content": json.dumps(content)}],
                "output_config": {"format": {"type": "json_schema", "schema": schema}},
            },
            seconds=_BOOTSTRAP_SECONDS,
            limit=_BOOTSTRAP_BYTES,
        )
        # The structured answer is the one text block; thinking blocks before it are skipped.
        answer = [block for block in reply.content if block.type not in _THINKING]
        if reply.stop_reason != "end_turn" or len(answer) != 1:
            raise ProviderUnavailable()
        block = answer[0]
        if block.type != "text" or block.text is None:
            raise ProviderUnavailable()
        try:
            return model.model_validate_json(block.text)
        except ValidationError:
            raise ProviderUnavailable() from None

    async def scan_schema(
        self, section: str, known: dict[str, Any], instructions: str = ""
    ) -> SchemaScan:
        payload = _guided({"known_types": known, "document": section}, instructions)
        return await self._bootstrap(SCAN_SYSTEM, payload, SCAN_SCHEMA, SchemaScan)

    async def consolidate(
        self, candidates: dict[str, Any], instructions: str = ""
    ) -> Consolidation:
        payload = _guided({"proposals": candidates}, instructions)
        return await self._bootstrap(CONSOLIDATE_SYSTEM, payload, CONSOLIDATE_SCHEMA, Consolidation)

    async def extract_records(
        self,
        section: str,
        schema: dict[str, Any],
        found: dict[str, Any] | None = None,
        instructions: str = "",
    ) -> RecordExtraction:
        payload = _guided({"schema": schema, "document": section}, instructions)
        if found is not None:
            payload["already_found"] = found
        return await self._bootstrap(
            EXTRACT_SYSTEM,
            payload,
            EXTRACT_SCHEMA,
            RecordExtraction,
        )

    async def _call(
        self,
        payload: dict[str, object],
        *,
        seconds: float = _TIMEOUT_SECONDS,
        limit: int = _RESPONSE_BYTES,
    ) -> _Reply:
        try:
            async with timeout(seconds):
                if self._client:
                    return await self._request(self._client, payload, seconds, limit)
                async with httpx.AsyncClient() as client:
                    return await self._request(client, payload, seconds, limit)
        except (httpx.HTTPError, TimeoutError, ValidationError):
            raise ProviderUnavailable() from None

    async def _request(
        self,
        client: httpx.AsyncClient,
        payload: dict[str, object],
        seconds: float,
        limit: int,
    ) -> _Reply:
        async with client.stream(
            "POST",
            MESSAGES_URL,
            headers={
                "anthropic-version": "2023-06-01",
                "x-api-key": self._api_key.get_secret_value(),
                "Accept-Encoding": "identity",
            },
            json=payload,
            follow_redirects=False,
            timeout=httpx.Timeout(seconds, connect=3),
        ) as response:
            if response.status_code != 200:
                raise ProviderUnavailable(status_code=response.status_code)
            if response.headers.get("content-encoding", "identity").lower() != "identity":
                raise ProviderUnavailable()
            raw = bytearray()
            async for data in response.aiter_bytes():
                if len(raw) + len(data) > limit:
                    raise ProviderUnavailable()
                raw.extend(data)
        return _Reply.model_validate_json(raw)
