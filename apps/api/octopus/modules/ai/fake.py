"""Deterministic language patterns for local and test Q&A."""

import re
from collections.abc import Sequence

from octopus.modules.ai.note_provider import NoteCandidate
from octopus.modules.ai.provider import (
    EntityRead,
    GraphToolFinal,
    GraphToolTurn,
    GroundedAnswer,
    LeadConnectionRead,
    NoRead,
    OpportunityField,
    OpportunityRead,
    PathRead,
    ReadPlan,
    WorkspaceRead,
)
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
_OUTGOING = re.compile(
    r"(?:who|what) does (.+?) (lead|manage|report to|contribute to|collaborate with|"
    r"approve|sponsor|own|support|employ)",
    re.IGNORECASE,
)
_OUTGOING_LABELS = {
    "lead": "leads",
    "manage": "manages",
    "report to": "reports to",
    "contribute to": "contributes to",
    "collaborate with": "collaborates with",
    "approve": "approves",
    "sponsor": "sponsors",
    "own": "owns",
    "support": "supports",
    "employ": "employs",
}
_LEAD_CONNECTION = re.compile(
    r"who leads (.+?)[,?]? and how (?:are they|is (?:he|she|that person)) connected to (.+)",
    re.IGNORECASE,
)
_FOLLOW_UP_PATH = re.compile(
    r"how (?:are they|is (?:he|she|it|that person|this entity|this project|this opportunity))"
    r" connected to (.+)",
    re.IGNORECASE,
)
_OPPORTUNITY_ROLE = re.compile(
    r"who (?:is|are) (?:the )?(champions?|economic buyers?)(?: (?:for|of) (.+))?", re.IGNORECASE
)
_OPPORTUNITY_FIELD = re.compile(
    r"what (?:is|are) (?:the )?(decision criteria|decision process|"
    r"paper process|metrics|pain|competition|description)(?: (?:for|of) (.+))?",
    re.IGNORECASE,
)
_OPPORTUNITY_FIELDS: dict[str, OpportunityField] = {
    "decision criteria": "decision_criteria",
    "decision process": "decision_process",
    "paper process": "paper_process",
    "metrics": "metrics",
    "pain": "identify_pain",
    "description": "description",
    "competition": "competition",
}
_OPPORTUNITIES = re.compile(
    r"(?:list|show(?: me)?|what(?: are)?|which(?: are)?) (?:all |the |our )?opportunities"
    r"(?: (?:are )?in (?:this|my|the) workspace| do we have)?",
    re.IGNORECASE,
)
_OPPORTUNITY_OVERVIEW = re.compile(
    r"(?:summari[sz]e|brief me on|give me an overview of|show me|tell me about|describe|"
    r"what do we know about) (?:the )?(this opportunity|the selected opportunity|"
    r"(?:opportunity )?.+? opportunity|opportunity .+)",
    re.IGNORECASE,
)
_TASKS = re.compile(
    r"(?:list|show(?: me)?|what are|which are|what|which) (?:the |our )?tasks"
    r"(?: (?:are )?(?:linked to|for|on|related to) (.+))?",
    re.IGNORECASE,
)
_RECORD_INFO = re.compile(
    r"(?:list|show(?: me)?|what are|what) (?:the )?(evidence|attributes|properties)"
    r"(?: (?:do we have )?(?:for|on|of|about) (.+))?",
    re.IGNORECASE,
)
_ABOUT = re.compile(
    r"(?:what do we know about|what about|tell me about|describe|summari[sz]e) (.+)", re.IGNORECASE
)
_PROFILE = re.compile(
    r"\b(?:psychological profile|private motives?|personality traits?|trustworthy)\b", re.IGNORECASE
)
_FOCUSED = frozenset(
    {
        "this entity",
        "this project",
        "this opportunity",
        "the selected opportunity",
        "the selected entity",
        "the selection",
        "they",
        "them",
        "he",
        "she",
        "it",
        "that person",
    }
)


def _name(text: str) -> str:
    return text.strip().strip('"“”')


def _subject(text: str | None) -> str | None:
    if text is None:
        return None
    name = _name(text)
    return None if name.casefold() in _FOCUSED else name


class FakeProvider:
    async def plan(self, question: str, *, has_focus: bool) -> ReadPlan:
        question = re.sub(r"^and\s+", "", " ".join(question.split()), flags=re.IGNORECASE)
        question = question.rstrip("?.!").strip()
        if _PROFILE.search(question):
            return NoRead(decline=True)
        if lead_path := _LEAD_CONNECTION.fullmatch(question):
            return LeadConnectionRead(_subject(lead_path[1]), _name(lead_path[2]))
        if follow_up := _FOLLOW_UP_PATH.fullmatch(question):
            return PathRead(None, _name(follow_up[1]))
        if role := _OPPORTUNITY_ROLE.fullmatch(question):
            return OpportunityRead(
                _subject(role[2]),
                "champion" if role[1].lower().startswith("champion") else "economic_buyer",
            )
        if field := _OPPORTUNITY_FIELD.fullmatch(question):
            return OpportunityRead(_subject(field[2]), _OPPORTUNITY_FIELDS[field[1].lower()])
        if _OPPORTUNITIES.fullmatch(question):
            return WorkspaceRead("opportunities")
        if opportunity := _OPPORTUNITY_OVERVIEW.fullmatch(question):
            return WorkspaceRead("opportunity", _subject(opportunity[1]), use_focus=True)
        if tasks := _TASKS.fullmatch(question):
            return WorkspaceRead("tasks", _subject(tasks[1]), use_focus=tasks[1] is not None)
        if record := _RECORD_INFO.fullmatch(question):
            kind = "evidence" if record[1].casefold() == "evidence" else "attributes"
            return WorkspaceRead(kind, _subject(record[2]), use_focus=True)
        if path := _PATH.fullmatch(question):
            first, second = (path[1], path[2]) if path[1] is not None else (path[3], path[4])
            return PathRead(_name(first), _name(second))
        if relationship := _RELATIONSHIP.fullmatch(question):
            label, target = relationship.groups()
            return EntityRead(
                _subject(target),
                relationship_label=label.casefold(),
            )
        if outgoing := _OUTGOING.fullmatch(question):
            return EntityRead(
                _subject(outgoing[1]), _OUTGOING_LABELS[outgoing[2].casefold()], outgoing_label=True
            )
        if entity := _ABOUT.fullmatch(question):
            return EntityRead(_subject(entity[1]))
        return NoRead()

    async def interpret_question(self, question: str, *, has_focus: bool) -> ReadPlan:
        return await self.plan(question, has_focus=has_focus)

    async def respond_chat(self, message: str) -> str:
        return "Hello! I can help explore the graph or answer its recorded information."

    async def graph_tool_turn(self, messages: Sequence[dict[str, object]]) -> GraphToolTurn:
        latest = next(
            (
                str(message.get("content", ""))
                for message in reversed(messages)
                if message.get("role") == "user" and isinstance(message.get("content"), str)
            ),
            "",
        )
        return GraphToolTurn(
            final=GraphToolFinal(kind="chat", message=await self.respond_chat(latest))
        )

    async def select_findings(self, question: str, findings: Sequence[Finding]) -> Sequence[int]:
        return tuple(range(len(findings)))

    async def answer_from_findings(
        self, question: str, findings: Sequence[Finding]
    ) -> GroundedAnswer:
        return GroundedAnswer(indexes=tuple(range(len(findings))))

    async def extract_notes(self, excerpts: Sequence[str]) -> Sequence[NoteCandidate]:
        return []
