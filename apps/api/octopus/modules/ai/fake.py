"""Marker provider for local runs without Claude. The chat endpoint explains how to configure it."""

from collections.abc import Sequence

from octopus.modules.ai.provider import AgentTurn, ProviderUnavailable


class FakeProvider:
    async def converse(
        self,
        *,
        system: str,
        tools: Sequence[dict[str, object]],
        messages: Sequence[dict[str, object]],
        model: str | None = None,
    ) -> AgentTurn:
        raise ProviderUnavailable("Octopilot needs Claude to be configured.")
