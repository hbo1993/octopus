"""Octopilot chat contract: one agent turn returns an answer, a prepared draft or a message."""

from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from octopus.modules.changesets.schemas import Fingerprint
from octopus.modules.graph.schemas import ClaimType, Verification
from octopus.platform.text import NoControlMultiline


class AnswerScope(BaseModel):
    workspace_id: UUID
    workspace_name: str
    focus_node_id: UUID | None
    focus_name: str | None


class Citation(BaseModel):
    id: UUID
    kind: Literal["node", "relationship", "client_entry"]
    label: str
    focus_node_id: UUID | None = Field(
        default=None, description="The entity to open on the graph; null for a client entry."
    )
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


class AskOut(BaseModel):
    """Claude's prose answer plus the server-rendered findings it cited as sources."""

    scope: AnswerScope
    summary: str
    findings: list[Finding]
    truncated: bool
    connection: ConnectionView | None


class ProposalReceipt(BaseModel):
    change_set_id: UUID
    fingerprint: Fingerprint
    title: str = ""


# The models a person may pick for a chat. "auto" keeps the deployment's configured model.
# Only these ids are ever sent to Anthropic; the client cannot name any other model.
CHAT_MODELS: dict[str, str] = {
    "sonnet": "claude-sonnet-5-5",
    "opus": "claude-opus-5-5",
    "haiku": "claude-haiku-5-5",
}
type ChatModel = Literal["auto", "sonnet", "opus", "haiku"]


class ChatIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request: Annotated[str, StringConstraints(min_length=1, max_length=2000), NoControlMultiline]
    request_id: UUID
    focus_node_id: UUID | None = None
    history_generation: Annotated[int, Field(ge=0, le=2147483647)] | None = None
    selection_id: UUID | None = None
    model: ChatModel = "auto"
    # The user turned on web search for this one message (ADR-0028): Claude may search the
    # internet; the queries leave the workspace.
    web: bool = False


class ChatAnswer(BaseModel):
    kind: Literal["answer"] = "answer"
    answer: AskOut
    # The web pages this reply may link (ADR-0028): only URLs its web search returned. The app links
    # nothing else, whatever the text contains.
    web_sources: list[Annotated[str, StringConstraints(max_length=2048)]] = Field(
        default_factory=lambda: list[str](), max_length=50
    )


class ChatDraft(BaseModel):
    kind: Literal["draft"] = "draft"
    draft: ProposalReceipt
    message: str | None = None
    # The web pages this reply may link (ADR-0028): only URLs its web search returned. The app links
    # nothing else, whatever the text contains.
    web_sources: list[Annotated[str, StringConstraints(max_length=2048)]] = Field(
        default_factory=lambda: list[str](), max_length=50
    )


class ChatMessage(BaseModel):
    kind: Literal["message"] = "message"
    message: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]
    # The web pages this reply may link (ADR-0028): only URLs its web search returned. The app links
    # nothing else, whatever the text contains.
    web_sources: list[Annotated[str, StringConstraints(max_length=2048)]] = Field(
        default_factory=lambda: list[str](), max_length=50
    )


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


type ChatOut = Annotated[ChatAnswer | ChatDraft | ChatMessage, Field(discriminator="kind")]


class ChatTurn(BaseModel):
    id: UUID
    message: str
    result: ChatOut
    selection: UUID | None = None


class ChatHistory(BaseModel):
    generation: int
    turns: list[ChatTurn]


class RewriteIn(BaseModel):
    """A draft text to rewrite (note, event title, Client entry, long text); nothing is saved."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["note", "event", "client", "text"]
    text: Annotated[str, StringConstraints(min_length=1, max_length=8000), NoControlMultiline]
    record_name: Annotated[str, StringConstraints(max_length=200), NoControlMultiline] | None = None


class RewriteOut(BaseModel):
    text: str
