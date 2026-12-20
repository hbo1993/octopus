"""Provider boundary: one tool-using conversation call. The agent loop owns everything else."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol


class ProviderUnavailable(Exception):
    """The provider failed to return a usable response."""

    def __init__(self, detail: str | None = None, *, status_code: int | None = None) -> None:
        super().__init__(detail or "Provider unavailable")
        self.status_code = status_code


@dataclass(frozen=True)
class ToolCall:
    id: str
    name: str
    input: dict[str, object]


@dataclass(frozen=True)
class AgentTurn:
    """One assistant turn: the blocks to echo back, any tool calls, and its plain text."""

    content: Sequence[dict[str, object]]
    calls: Sequence[ToolCall] = ()
    text: str = ""


class LLMProvider(Protocol):
    async def converse(
        self,
        *,
        system: str,
        tools: Sequence[dict[str, object]],
        messages: Sequence[dict[str, object]],
        model: str | None = None,
    ) -> AgentTurn: ...
