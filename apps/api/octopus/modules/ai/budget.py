"""A small per-process call ceiling for the synthetic provider pilot."""

from collections import deque
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from time import monotonic

from octopus.modules.ai.note_provider import NoteCandidate
from octopus.modules.ai.project_provider import ProjectExtraction, ProjectExtractor
from octopus.modules.ai.provider import LLMProvider, ReadPlan
from octopus.modules.ai.schemas import Finding
from octopus.platform.errors import DomainError


class PilotLimitReached(DomainError):
    type_ = "ai_rate_limited"
    status = 429
    title = "The synthetic AI budget is temporarily exhausted"


class PilotBudget:
    """Track actual outbound calls. Local fallback and manual workflows stay available."""

    def __init__(
        self, provider: LLMProvider, project_extractor: ProjectExtractor | None = None
    ) -> None:
        self._provider = provider
        self.project_extractor = project_extractor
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

    async def plan(self, question: str, *, has_focus: bool) -> ReadPlan:
        return await self._provider.plan(question, has_focus=has_focus)

    async def select_findings(self, question: str, findings: Sequence[Finding]) -> Sequence[int]:
        with self._slot():
            return await self._provider.select_findings(question, findings)

    async def extract_notes(self, excerpts: Sequence[str]) -> Sequence[NoteCandidate]:
        with self._slot():
            return await self._provider.extract_notes(excerpts)

    async def extract_project(self, section: str, ontology: dict[str, object]) -> ProjectExtraction:
        extractor = self.project_extractor
        if extractor is None:
            raise RuntimeError("Project extraction provider is unavailable.")
        with self._slot():
            return await extractor.extract_project(section, ontology)
