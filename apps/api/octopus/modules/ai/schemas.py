"""The first read-only Q&A contract."""

from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from octopus.modules.changesets.schemas import Fingerprint
from octopus.modules.graph.schemas import ClaimType, Distribution, Verification
from octopus.platform.text import NoControlMultiline


class AskIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=1000),
        NoControlMultiline,
    ]
    focus_node_id: UUID | None = None
    internal_only: bool = False


class AnswerScope(BaseModel):
    workspace_id: UUID
    workspace_name: str
    focus_node_id: UUID | None
    focus_name: str | None


class Citation(BaseModel):
    id: UUID
    kind: Literal["node", "relationship"]
    label: str
    focus_node_id: UUID
    claim_type: ClaimType
    verification: Verification


class Finding(BaseModel):
    statement: str
    citations: list[Citation]


class ConnectionView(BaseModel):
    from_id: UUID
    to_id: UUID
    as_of: date


type ProviderMode = Literal["fake", "anthropic", "disabled"]


class AiStatus(BaseModel):
    provider: ProviderMode


class AdviceAction(BaseModel):
    action: str
    rationale: str
    preconditions: list[str]
    citations: list[Citation]


class AdviceUnknown(BaseModel):
    question: str
    resolution: str


class AdviceAlternative(BaseModel):
    option: str
    tradeoff: str


class Advice(BaseModel):
    actions: list[AdviceAction]
    assumptions: list[str]
    unknowns: list[AdviceUnknown]
    alternatives: list[AdviceAlternative]
    would_change_if: list[str]


class AskOut(BaseModel):
    scope: AnswerScope
    kind: Literal["answer", "unknown", "decline", "advice"]
    summary: str
    findings: list[Finding]
    distribution: Distribution
    truncated: bool
    connection: ConnectionView | None
    advice: Advice | None
    provider: Literal["fake", "anthropic", "local"]
    follow_up_node_id: UUID | None = None


class DraftIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request: Annotated[str, StringConstraints(min_length=1, max_length=8000), NoControlMultiline]
    request_id: UUID
    internal_only: bool = False
    allow_model_capture: bool = False


class ProposalReceipt(BaseModel):
    change_set_id: UUID
    fingerprint: Fingerprint
    distribution: Distribution
    ignored_lines: int = 0
    evidence_node_ids: list[UUID] = Field(default_factory=list)


class DraftContext(BaseModel):
    model_config = ConfigDict(extra="forbid")

    change_set_id: UUID
    fingerprint: Fingerprint


class ChatIn(DraftIn):
    focus_node_id: UUID | None = None
    allow_chat_to_claude: bool = False
    draft_context: DraftContext | None = None
    history_generation: Annotated[int, Field(ge=0, le=2147483647)] | None = None
    selection_id: UUID | None = None
    timeline_before: datetime | None = None


class ChatAnswer(BaseModel):
    kind: Literal["answer"] = "answer"
    answer: AskOut


class ChatDraft(BaseModel):
    kind: Literal["draft"] = "draft"
    draft: ProposalReceipt


class ChatClarification(BaseModel):
    kind: Literal["clarification"] = "clarification"
    message: str


class ChatMessage(BaseModel):
    kind: Literal["message"] = "message"
    message: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=1000),
        NoControlMultiline,
    ]


class DraftGraphSource(BaseModel):
    id: UUID
    label: str


class ChatDraftExplanation(BaseModel):
    kind: Literal["draft_explanation"] = "draft_explanation"
    title: str
    message: str
    passages: list[str] = Field(default_factory=list)
    sources: list[DraftGraphSource] = Field(default_factory=list)
    open_questions: list[str] = Field(default_factory=list)


class TimelineChange(BaseModel):
    at: datetime
    view_at: datetime
    id: UUID
    kind: Literal["node", "relationship"]
    action: Literal["added", "updated", "removed", "recorded"]
    label: str
    detail: str | None = None


class ChatTimeline(BaseModel):
    kind: Literal["timeline"] = "timeline"
    title: str
    message: str
    changes: list[TimelineChange] = Field(default_factory=list)
    previous_before: datetime | None = None
    truncated: bool = False


type ChatOut = Annotated[
    ChatAnswer | ChatDraft | ChatClarification | ChatMessage | ChatDraftExplanation | ChatTimeline,
    Field(discriminator="kind"),
]


class ChatTurn(BaseModel):
    id: UUID
    message: str
    result: ChatOut
    selection: UUID | None = None


class ChatHistory(BaseModel):
    generation: int
    turns: list[ChatTurn]
