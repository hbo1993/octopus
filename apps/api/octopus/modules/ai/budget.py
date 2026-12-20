"""A small per-process call ceiling for the AI provider pilot."""

from collections import deque
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from time import monotonic
from typing import Any

from octopus.modules.ai.provider import AgentTurn, LLMProvider
from octopus.modules.bootstrap.provider import (
    BootstrapExtractor,
    Consolidation,
    RecordExtraction,
    SchemaScan,
)
from octopus.platform.errors import DomainError


class PilotLimitReached(DomainError):
    type_ = "ai_rate_limited"
    status = 429
    title = "The AI budget is temporarily exhausted"


class PilotBudget:
    """Track actual outbound calls. Manual workflows stay available."""

    def __init__(
        self, provider: LLMProvider, bootstrap_extractor: BootstrapExtractor | None = None
    ) -> None:
        self._provider = provider
        self.bootstrap_extractor = bootstrap_extractor
        self._calls: deque[float] = deque()
        self._active = 0

    @contextmanager
    def _slot(self) -> Iterator[None]:
        now = monotonic()
        while self._calls and now - self._calls[0] >= 86400:
            self._calls.popleft()
        if (
            self._active >= 3
            or len(self._calls) >= 240
            or sum(now - started < 60 for started in self._calls) >= 30
        ):
            raise PilotLimitReached()
        self._calls.append(now)
        self._active += 1
        try:
            yield
        finally:
            self._active -= 1

    async def converse(
        self,
        *,
        system: str,
        tools: Sequence[dict[str, object]],
        messages: Sequence[dict[str, object]],
        model: str | None = None,
    ) -> AgentTurn:
        with self._slot():
            return await self._provider.converse(
                system=system, tools=tools, messages=messages, model=model
            )

    def _bootstrap(self) -> BootstrapExtractor:
        if self.bootstrap_extractor is None:
            raise RuntimeError("Bootstrap provider is unavailable.")
        return self.bootstrap_extractor

    async def scan_schema(
        self, section: str, known: dict[str, Any], instructions: str = ""
    ) -> SchemaScan:
        extractor = self._bootstrap()
        with self._slot():
            return await extractor.scan_schema(section, known, instructions)

    async def consolidate(
        self, candidates: dict[str, Any], instructions: str = ""
    ) -> Consolidation:
        extractor = self._bootstrap()
        with self._slot():
            return await extractor.consolidate(candidates, instructions)

    async def extract_records(
        self,
        section: str,
        schema: dict[str, Any],
        found: dict[str, Any] | None = None,
        instructions: str = "",
    ) -> RecordExtraction:
        extractor = self._bootstrap()
        with self._slot():
            return await extractor.extract_records(section, schema, found, instructions)
