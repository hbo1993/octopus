"""Provider boundary for the first grounded Q&A slice.

The provider can request bounded reads and choose which retrieved findings answer a question.
The application owns authorization, citation identity, classification and rendered fact text.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal, Protocol

from octopus.modules.ai.note_provider import NoteCandidate
from octopus.modules.ai.schemas import Finding


@dataclass(frozen=True)
class EntityRead:
    name: str | None
    relationship_label: str | None = None
    outgoing_label: bool = False


@dataclass(frozen=True)
class PathRead:
    from_name: str | None
    to_name: str


@dataclass(frozen=True)
class LeadConnectionRead:
    project: str | None
    destination: str


type OpportunityField = Literal[
    "description",
    "champion",
    "economic_buyer",
    "decision_criteria",
    "decision_process",
    "paper_process",
    "metrics",
    "identify_pain",
    "competition",
]


@dataclass(frozen=True)
class OpportunityRead:
    name: str | None
    field: OpportunityField


@dataclass(frozen=True)
class WorkspaceRead:
    kind: Literal["opportunities", "opportunity", "tasks", "evidence", "attributes"]
    name: str | None = None
    use_focus: bool = False


@dataclass(frozen=True)
class NoRead:
    decline: bool = False


type ReadPlan = (
    EntityRead | PathRead | LeadConnectionRead | OpportunityRead | WorkspaceRead | NoRead
)


class LLMProvider(Protocol):
    async def plan(self, question: str, *, has_focus: bool) -> ReadPlan: ...

    async def select_findings(self, question: str, findings: Sequence[Finding]) -> Sequence[int]:
        """Choose zero-based indexes from this turn's retrieved findings."""
        ...

    async def extract_notes(self, excerpts: Sequence[str]) -> Sequence[NoteCandidate]:
        """Extract candidates from the current synthetic note only."""
        ...
