"""Typed proposals. Temporary node references use the ID of a create-node item."""

from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from octopus.modules.client.service import (
    ClientClaimType,
    ClientEntryOut,
    EntryBody,
    EntryTitle,
)
from octopus.modules.graph.opportunity_details import (
    OpportunityDetails,
    OpportunityNotes,
    OpportunityUpdateIn,
)
from octopus.modules.graph.schemas import (
    ClaimIn,
    ClaimType,
    CreateNodeIn,
    DisplayName,
    EventChannelPatch,
    EventStatus,
    GroupLabels,
    MilestoneStatus,
    ParticipantIn,
    Participants,
    PowerInterestPatch,
    RelationshipTypeKeyStr,
    Validity,
)
from octopus.modules.notes.service import NoteBody, NoteClaimType
from octopus.modules.ontology.compiler import PropertyInput, PropertyPatches
from octopus.modules.tasks.service import (
    MAX_MISSING_KEYS,
    CreatedTaskKind,
    PropertyKey,
    TaskDraft,
    TaskOut,
    TaskStatus,
    TaskTitle,
    TaskUpdateIn,
)
from octopus.platform.text import NoControl

type Version = Annotated[int, Field(ge=1)]
type Fingerprint = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
type Title = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160), NoControl
]
type Rationale = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000), NoControl
]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class ExistingNode(Input):
    kind: Literal["node"]
    id: UUID
    version: Version


class TemporaryNode(Input):
    kind: Literal["temporary"]
    id: UUID


type NodeRef = Annotated[ExistingNode | TemporaryNode, Field(discriminator="kind")]


class SourceSpan(Input):
    """Offsets in the original note, counted in Unicode code points."""

    start: Annotated[int, Field(ge=0)]
    end: Annotated[int, Field(gt=0)]
    quote: Annotated[str, StringConstraints(min_length=1, max_length=1000), NoControl]
    original_item_fingerprint: Fingerprint | None = None

    @model_validator(mode="after")
    def matches_length(self) -> "SourceSpan":
        if self.end - self.start != len(self.quote):
            raise ValueError("Source span length does not match the quote.")
        return self


class Item(Input):
    id: UUID
    rationale: Rationale | None = None
    source_span: SourceSpan | None = None
    supporting_spans: list[SourceSpan] = Field(default_factory=list, max_length=10)


class CaptureConflict(Input):
    message: Rationale
    quotes: Annotated[list[SourceSpan], Field(min_length=2, max_length=10)]


class NodeDraft(CreateNodeIn):
    # Separate relationship items give each edge an independent review decision and undo.
    participants: Participants = Field(default_factory=lambda: list[ParticipantIn](), max_length=0)


class AddNode(Item):
    action: Literal["create_node"]
    node: NodeDraft


class AddRelationship(Item):
    action: Literal["create_relationship"]
    relationship_type_key: RelationshipTypeKeyStr
    source: NodeRef
    target: NodeRef
    context: NodeRef | None = None
    validity: Validity | None = None
    claim: ClaimIn | None = None
    acknowledge_duplicates: bool = False


class RenameNode(Item):
    action: Literal["rename_node"]
    node: ExistingNode
    display_name: DisplayName


class SetRole(Item):
    action: Literal["set_node_role"]
    node: ExistingNode
    role: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200), NoControl
    ]


class NodeFields(Input):
    display_name: DisplayName | None = None
    groups: GroupLabels | None = None
    power_interest: PowerInterestPatch = None
    event_status: EventStatus | None = None  # event types only; None keeps
    is_important: bool | None = None  # event types only; None keeps
    event_channel_id: EventChannelPatch = None  # event types only; None keeps, "clear" removes
    milestone_status: MilestoneStatus | None = None  # milestone types only; None keeps
    starts_on: date | None = None  # None keeps
    properties: PropertyPatches = Field(default_factory=dict)


class EditNodeFields(Item, NodeFields):
    action: Literal["edit_node_fields"]
    node: ExistingNode

    @model_validator(mode="after")
    def has_changes(self) -> "EditNodeFields":
        if (
            self.display_name is None
            and self.groups is None
            and self.power_interest is None
            and self.event_status is None
            and self.is_important is None
            and self.event_channel_id is None
            and self.milestone_status is None
            and self.starts_on is None
            and not self.properties
        ):
            raise ValueError("Select at least one field to change.")
        return self


class OpportunityFields(Input):
    display_name: DisplayName
    notes: OpportunityNotes = Field(default_factory=OpportunityNotes)
    champion: list[NodeRef] = Field(default_factory=list, max_length=100)
    economic_buyer: list[NodeRef] = Field(default_factory=list, max_length=100)


class OpportunitySuggestion(Input):
    topic: ExistingNode
    sponsor: ExistingNode | None = None
    open_questions: Annotated[list[Title], Field(min_length=1, max_length=5)]


class AddOpportunity(Item, OpportunityFields):
    action: Literal["create_opportunity"]
    suggestion: OpportunitySuggestion | None = None


class EditOpportunity(Item, OpportunityFields):
    action: Literal["update_opportunity"]
    node: ExistingNode
    expected_version: Annotated[int, Field(ge=0)]
    previous_champion: list[UUID]
    previous_economic_buyer: list[UUID]


class AddTask(Item):
    action: Literal["create_task"]
    title: TaskTitle
    due_on: date | None = None
    assignee: NodeRef | None = None
    related: NodeRef | None = None
    # Actionable kinds (set by the import): same_records compares ``related`` (the file's
    # record) with ``other``; missing_fields lists ``related``'s property keys to fill in.
    kind: CreatedTaskKind = "general"
    other: NodeRef | None = None
    missing_keys: list[PropertyKey] = Field(
        default_factory=lambda: list[str](), max_length=MAX_MISSING_KEYS
    )
    # add_dated: the event or milestone to add once the person gives its date.
    draft: TaskDraft | None = None


class AddNodeNote(Item):
    """A note on an existing or new node whose type has notes on."""

    action: Literal["create_note"]
    node: NodeRef
    body: NoteBody
    claim_type: NoteClaimType = "observation"
    personal: bool = False
    important: bool = False


class AddClientEntryItem(Item):
    """A new client entry, added at the end of the workspace's list (ADR-0022)."""

    action: Literal["create_client_entry"]
    title: EntryTitle
    body: EntryBody
    claim_type: ClientClaimType = "observation"


class EditClientEntryItem(Item):
    """A changed title, text or claim type of an existing client entry."""

    action: Literal["update_client_entry"]
    entry_id: UUID
    version: Version
    title: EntryTitle | None = None
    body: EntryBody | None = None
    claim_type: ClientClaimType | None = None

    @model_validator(mode="after")
    def _changes_something(self) -> "EditClientEntryItem":
        if self.title is None and self.body is None and self.claim_type is None:
            raise ValueError("Change the title, the text or the claim type.")
        return self


class EditTaskStatus(Item):
    action: Literal["update_task_status"]
    task_id: UUID
    version: Version
    status: TaskStatus


class SetValidity(Item):
    action: Literal["set_relationship_validity"]
    relationship_id: UUID
    version: Version
    validity: Validity


type ChangeItem = Annotated[
    AddNode
    | AddRelationship
    | RenameNode
    | SetRole
    | EditNodeFields
    | SetValidity
    | AddOpportunity
    | EditOpportunity
    | AddTask
    | EditTaskStatus
    | AddNodeNote
    | AddClientEntryItem
    | EditClientEntryItem,
    Field(discriminator="action"),
]
type Items = Annotated[list[ChangeItem], Field(min_length=1, max_length=20)]


class StageIn(Input):
    title: Title
    items: Items


class EditIn(Input):
    fingerprint: Fingerprint
    items: Items


class ApplyIn(Input):
    fingerprint: Fingerprint
    approve: Annotated[list[UUID], Field(max_length=20)]


class UndoIn(Input):
    fingerprint: Fingerprint


class Effect(Input):
    kind: Literal["node", "relationship", "task", "note", "client_entry"]
    id: UUID
    version: Version


class ArchiveEffect(Effect):
    action: Literal["archive"] = "archive"


class RestoreName(Effect):
    action: Literal["restore_name"] = "restore_name"
    display_name: DisplayName
    saved_as_draft: bool


class RestoreClientEntry(Effect):
    action: Literal["restore_client_entry"] = "restore_client_entry"
    title: str
    body: str
    claim_type: ClientClaimType


class RestoreValidity(Effect):
    action: Literal["restore_validity"] = "restore_validity"
    validity: Validity


class RestoreRole(Effect):
    action: Literal["restore_role"] = "restore_role"
    previous: PropertyInput | None
    claim_type: ClaimType | None
    saved_as_draft: bool


class RestoreNodeFields(Effect, NodeFields):
    action: Literal["restore_node_fields"] = "restore_node_fields"
    saved_as_draft: bool


class RestoreOpportunity(Effect):
    action: Literal["restore_opportunity"] = "restore_opportunity"
    body: OpportunityUpdateIn


class RestoreTask(Effect):
    action: Literal["restore_task"] = "restore_task"
    body: TaskUpdateIn


type Compensation = Annotated[
    ArchiveEffect
    | RestoreName
    | RestoreRole
    | RestoreValidity
    | RestoreNodeFields
    | RestoreOpportunity
    | RestoreTask
    | RestoreClientEntry,
    Field(discriminator="action"),
]


class Application(Input):
    fingerprint: Fingerprint
    requested: list[UUID]
    applied: list[UUID]
    blocked: list[UUID]
    effects: list[Effect]
    compensation: list[Compensation]


class ReferenceLabels(Input):
    nodes: dict[UUID, str]
    relationships: dict[UUID, str]
    role_values: dict[UUID, PropertyInput | None] = Field(default_factory=dict)
    node_fields: dict[UUID, NodeFields] = Field(default_factory=dict)
    opportunities: dict[UUID, OpportunityDetails] = Field(default_factory=dict)
    tasks: dict[UUID, TaskOut] = Field(default_factory=dict)
    client_entries: dict[UUID, ClientEntryOut] = Field(default_factory=dict)
    relationship_validities: dict[UUID, Validity] = Field(default_factory=dict)
    overlapping_relationships: dict[UUID, list[UUID]] = Field(default_factory=dict)
    capture_conflicts: list[CaptureConflict] = Field(default_factory=list)


class Summary(BaseModel):
    id: UUID
    title: Title
    status: Literal["draft", "applied", "rejected", "undone"]
    created_at: datetime
    reverts_id: UUID | None


class ChangeSetOut(Summary):
    proposed_by: UUID
    reviewed_by: UUID | None
    source: str
    items: list[ChangeItem]
    labels: ReferenceLabels
    fingerprint: Fingerprint
    application: Application | None
    undone_by_id: UUID | None
    undo_fingerprint: Fingerprint | None
