"""Deterministic language patterns for local and test Q&A."""

import re
from collections.abc import Sequence

from octopus.modules.ai.provider import EntityRead, NoRead, PathRead, ReadPlan
from octopus.modules.ai.schemas import Finding

_PATH = re.compile(
    r"(?:how (?:are|is) (.+?) and (.+?) connected"
    r"|(?:find (?:a )?(?:path|connection)|what is the (?:path|connection))"
    r" between (.+?) and (.+?))",
    re.IGNORECASE,
)
_RELATIONSHIP = re.compile(
    r"who (leads|manages|reports to|contributes to|collaborates with|approves|sponsors|"
    r"owns|supports|employs) (.+)",
    re.IGNORECASE,
)
_ABOUT = re.compile(r"(?:what do we know about|tell me about|describe) (.+)", re.IGNORECASE)
_PROFILE = re.compile(
    r"\b(?:psychological profile|private motives?|personality traits?|trustworthy)\b", re.IGNORECASE
)
_FOCUSED = frozenset({"this entity", "this project", "the selected entity", "the selection"})


def _name(text: str) -> str:
    return text.strip().strip('"“”')


class FakeProvider:
    async def plan(self, question: str, *, has_focus: bool) -> ReadPlan:
        question = " ".join(question.split()).rstrip("?.!").strip()
        if _PROFILE.search(question):
            return NoRead(decline=True)
        if path := _PATH.fullmatch(question):
            first, second = (path[1], path[2]) if path[1] is not None else (path[3], path[4])
            return PathRead(_name(first), _name(second))
        if relationship := _RELATIONSHIP.fullmatch(question):
            label, target = relationship.groups()
            return EntityRead(
                None if has_focus and target.casefold() in _FOCUSED else _name(target),
                relationship_label=label.casefold(),
            )
        if entity := _ABOUT.fullmatch(question):
            target = entity[1]
            return EntityRead(
                None if has_focus and target.casefold() in _FOCUSED else _name(target)
            )
        return NoRead()

    async def select_findings(self, question: str, findings: Sequence[Finding]) -> Sequence[int]:
        return tuple(range(len(findings)))
