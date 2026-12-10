"""Provider boundary for the first grounded Q&A slice.

The provider can request bounded reads and choose which retrieved findings answer a question.
The application owns authorization, citation identity, classification and rendered fact text.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

from octopus.modules.ai.schemas import Finding


@dataclass(frozen=True)
class EntityRead:
    name: str | None
    relationship_label: str | None = None


@dataclass(frozen=True)
class PathRead:
    from_name: str
    to_name: str


@dataclass(frozen=True)
class NoRead:
    decline: bool = False


type ReadPlan = EntityRead | PathRead | NoRead


class LLMProvider(Protocol):
    async def plan(self, question: str, *, has_focus: bool) -> ReadPlan: ...

    async def select_findings(self, question: str, findings: Sequence[Finding]) -> Sequence[int]:
        """Choose zero-based indexes from this turn's retrieved findings."""
        ...
