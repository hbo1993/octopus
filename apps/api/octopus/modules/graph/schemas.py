"""Graph HTTP schemas (strict inputs; outputs follow DATA_MODEL section 14, entity subset)."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from octopus.modules.graph.validity import Certainty, DateBound, Validity
from octopus.modules.ontology.compiler import (
    MAX_PROPERTIES,
    PropertyInput,
    PropertyInputs,
    PropertyPatches,
)
from octopus.platform.text import NoControl, NoControlMultiline

DISPLAY_NAME_MAX = 300
DisplayName = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=DISPLAY_NAME_MAX),
    NoControl,
]
Alias = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300), NoControl
]
MAX_ALIASES = 20
Aliases = Annotated[list[Alias], Field(max_length=MAX_ALIASES)]


def _unique_group_labels(labels: list[str]) -> list[str]:
    unique: dict[str, str] = {}
    for label in labels:
        unique.setdefault(label.casefold(), label)
    return list(unique.values())


GroupLabel = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80), NoControl
]
GroupLabels = Annotated[
    list[GroupLabel], Field(max_length=20), AfterValidator(_unique_group_labels)
]

ALIASES_DOC = (
    "Other names this entity is known by (at most 20). Two aliases with the same name key "
    "(case and spacing ignored), or an alias equal to the display name, are `duplicate_alias`."
)
Lifecycle = Literal["active", "archived"]
# Claim dimensions (spec 5.3, ADR-0003). Re-exported by ``graph.claims``, which owns the claim
# commands; defined here so the HTTP schemas can use them without an import cycle.
ClaimKind = Literal["node", "relationship", "property_value"]
ClaimType = Literal["fact", "observation", "assessment", "assumption", "proposal"]
Verification = Literal["unverified", "verified", "disputed"]
Origin = Literal["manual", "import", "ai_extracted", "ai_inferred"]
ClaimLifecycle = Literal["active", "archived", "superseded"]
HistoryChange = Literal["superseded", "corrected", "cleared", "ended", "dimension_change"]
NOTE_MAX = 1000
Note = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=NOTE_MAX),
    NoControlMultiline,
]
SourceType = Literal["note", "document_ref", "meeting_record", "link"]
EVIDENCE_TITLE_MAX = 300
EVIDENCE_BODY_MAX = 20_000
EVIDENCE_REFERENCE_MAX = 2000
EvidenceTitle = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=EVIDENCE_TITLE_MAX),
    NoControl,
]
EvidenceBody = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=EVIDENCE_BODY_MAX),
    NoControlMultiline,
]
EvidenceReference = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=EVIDENCE_REFERENCE_MAX),
    NoControl,
]


class ClaimRef(BaseModel):
    """Addresses one claim of any kind. Frozen, so it can key a dict. Re-exported by
    ``graph.claims``; defined here so HTTP inputs can carry it without an import cycle."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    kind: ClaimKind
    id: UUID


CLAIM_TYPE_DOC = (
    "Claim type. `assessment` is rejected with 422 `assessment_not_allowed`: assessments are "
    "recorded through the governed assessment feature, never as a claim type."
)
PowerInterest = Literal["manage_closely", "keep_satisfied", "keep_informed", "monitor"]
POWER_INTEREST_DOC = (
    "Power / interest value, for node types with `has_power_interest`: `manage_closely` (high "
    "power, high interest), `keep_satisfied` (high power, lower interest), `keep_informed` (lower "
    "power, high interest) or `monitor` (lower power, lower interest). Null = not set."
)
EventStatus = Literal["planned", "confirmed"]
EVENT_STATUS_DOC = (
    "Event status, for node types with `is_event`: `planned` (has not happened yet) or "
    "`confirmed` (it happened). New events default to `planned`, which also creates their "
    '"Confirm: ..." task. Null for other types.'
)
MilestoneStatus = Literal["not_started", "in_progress", "at_risk", "achieved"]
MILESTONE_STATUS_DOC = (
    "Milestone status, for node types with `is_milestone`: `not_started`, `in_progress`, "
    "`at_risk` or `achieved`. Set by people only; linked events never change it. New milestones "
    "default to `not_started`. Null for other types."
)
EVENT_CHANNEL_DOC = (
    "Event types only: the channel the event happened through (Meeting, Call, Email, ...), an "
    "ID from the workspace's event channels; null when not given. An archived channel stays on "
    "the events that hold it but can't be newly chosen."
)
EventChannelPatch = Annotated[
    UUID | Literal["clear"] | None,
    Field(
        description="Omitted or null keeps the channel; `clear` removes it. " + EVENT_CHANNEL_DOC
    ),
]
PowerInterestPatch = Annotated[
    PowerInterest | Literal["clear"] | None,
    Field(description="Omitted or null keeps the value; `clear` empties it. " + POWER_INTEREST_DOC),
]
SaveMode = Annotated[
    Literal["active", "draft"],
    Field(
        description=(
            "Save mode. `active` (default) rejects the write with one `missing_required` error "
            "per required property left unanswered (unknown); `draft` is always accepted. A "
            "record saved as a draft stays a draft until it is saved active."
        )
    ),
]
VALIDITY_DOC = (
    "Business validity (ADR-0003): `from` is a dated bound `{date, precision}` or "
    '`{"status": "unknown"}`; `to` is a dated bound, `{"status": "open"}` (still holds) or '
    '`{"status": "unknown"}`. Unknown is never open-ended and never a date. A non-day precision '
    "needs the period's first day (`invalid_date`); `from` after `to` is `range_order`."
)
PropertyValidities = Annotated[
    dict[str, Validity],
    Field(
        max_length=MAX_PROPERTIES,
        description=(
            "Validity of temporal property values, keyed by property key (at most 100). A key "
            "that is not a temporal property of the type is `not_temporal` (`unknown_property` "
            "when it is no property at all); a validity without a value being written and "
            "without an active value is `validity_without_value`. On update an omitted validity "
            "is kept; a changed validity alone supersedes the value. " + VALIDITY_DOC
        ),
    ),
]
PROPERTIES_DOC = (
    "Property inputs keyed by property key. A `user_ref` value is the user's ID as a lowercase "
    "hyphenated UUID; an uppercase UUID is rejected with `invalid_format`."
)


def _is_none(value: object) -> bool:
    """Optional output fields that are omitted rather than serialized as null."""
    return value is None


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


MAX_PARTICIPANTS = 20
ParticipantRoleKey = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,62}$")]


class ParticipantIn(_In):
    role_key: ParticipantRoleKey
    node_id: UUID


Participants = Annotated[
    list[ParticipantIn],
    Field(
        max_length=MAX_PARTICIPANTS,
        description=(
            "Association types only (otherwise `not_an_association`): the participants created "
            "with the node, in the same transaction, as one relationship per participant (the "
            "association is the source) through the relationship rules (endpoints, cardinality, "
            "duplicates). An unknown role is `unknown_participant_role` at "
            '`["participants", i, "role_key"]`; a rule violation is reported at '
            '`["participants", i, "node_id"]`. At most 20.'
        ),
    ),
]
DISPLAY_NAME_DOC = (
    "Required, except for association types: omitted there, it is derived once as "
    '"<end 1 participant> \u2013 <end 2 participant>" (en dash) from the participants in the two '
    "display slots (`display_name_required` when either is not given exactly once). Afterwards "
    "it is an ordinary, editable name."
)


class ClaimIn(_In):
    """The claim dimensions a user may state when creating a node or relationship. ``origin``
    is never an input (the server sets it); lifecycle has its own path."""

    claim_type: ClaimType = Field(default="fact", description=CLAIM_TYPE_DOC)
    verification: Verification = "unverified"


CLAIM_IN_DOC = "Claim dimensions; omitted = `fact` / `unverified`."


IMPORTANT_DOC = (
    "Event types only: an important event is marked on the replay timeline. Defaults to false."
)


class CreateNodeIn(_In):
    starts_on: date | None = Field(
        default=None,
        description="Optional graph timeline start. Defaults to the creation timestamp.",
    )
    groups: GroupLabels = Field(default_factory=list)
    power_interest: PowerInterest | None = Field(default=None, description=POWER_INTEREST_DOC)
    event_status: EventStatus | None = Field(default=None, description=EVENT_STATUS_DOC)
    is_important: bool = Field(default=False, description=IMPORTANT_DOC)
    event_channel_id: UUID | None = Field(default=None, description=EVENT_CHANNEL_DOC)
    milestone_status: MilestoneStatus | None = Field(default=None, description=MILESTONE_STATUS_DOC)
    node_type_key: Annotated[str, StringConstraints(max_length=63), NoControl]
    display_name: DisplayName | None = Field(default=None, description=DISPLAY_NAME_DOC)
    participants: Participants = Field(default_factory=lambda: list[ParticipantIn]())
    properties: PropertyInputs = Field(
        default_factory=lambda: dict[str, PropertyInput](), description=PROPERTIES_DOC
    )
    mode: SaveMode = "active"
    aliases: Aliases = Field(default_factory=lambda: list[str](), description=ALIASES_DOC)
    claim: ClaimIn | None = Field(default=None, description=CLAIM_IN_DOC)
    property_validity: PropertyValidities = Field(default_factory=lambda: dict[str, Validity]())
    acknowledge_duplicates: bool = Field(
        default=False,
        description=(
            "Create even though active entities of the same type share a name key with the name "
            "or an alias. Without it such a create is 409 `confirmation_required`, code "
            "`possible_duplicate`, with the candidates in `conflicting_ids`."
        ),
    )


class UpdateNodeIn(_In):
    """Omitted property = untouched; ``null`` = clear to unknown; omitted display_name = keep."""

    groups: GroupLabels | None = None
    power_interest: PowerInterestPatch = None
    event_status: EventStatus | None = Field(
        default=None, description=f"{EVENT_STATUS_DOC} Omitted keeps it."
    )
    is_important: bool | None = Field(
        default=None, description=f"{IMPORTANT_DOC} Omitted keeps it."
    )
    event_channel_id: EventChannelPatch = None
    milestone_status: MilestoneStatus | None = Field(
        default=None, description=f"{MILESTONE_STATUS_DOC} Omitted keeps it."
    )
    starts_on: date | None = Field(
        default=None,
        description="Business date (an event's date, a milestone's target date). Omitted keeps it.",
    )
    display_name: DisplayName | None = None
    properties: PropertyPatches = Field(
        default_factory=lambda: dict[str, PropertyInput | None](), description=PROPERTIES_DOC
    )
    mode: SaveMode = "active"
    aliases: Aliases | None = Field(
        default=None, description=f"Replaces the whole list; omitted keeps it. {ALIASES_DOC}"
    )
    property_validity: PropertyValidities = Field(default_factory=lambda: dict[str, Validity]())


class TypeRef(BaseModel):
    id: UUID
    key: str
    label: str


class ClaimOut(BaseModel):
    """The claim dimensions of a node, relationship or property value (spec 5.3). Built only by
    ``graph.claims.claim_outs``."""

    claim_type: ClaimType
    origin: Origin
    verification: Verification
    lifecycle: ClaimLifecycle
    asserted_by: UUID
    asserted_by_name: str = Field(description="Display name of the user who recorded it.")
    recorded_at: datetime
    last_confirmed_at: datetime | None = Field(
        description="When a member last reconfirmed the claim; null = never (not a date)."
    )
    evidence_count: int = Field(
        description="Evidence items linked to this claim; 0 = no evidence recorded."
    )


class UpdateClaimIn(_In):
    """Change a claim's type and/or verification in place. At least one is required; a value
    equal to the current one is a no-op (no audit event, no history)."""

    claim_type: ClaimType | None = Field(default=None, description=CLAIM_TYPE_DOC)
    verification: Verification | None = Field(
        default=None,
        description="`disputed` needs a `note` (the reason); otherwise 422 `note_required`.",
    )
    note: Note | None = Field(
        default=None,
        description=(
            "Reason for the change (at most 1000 characters, multi-line). Stored only in the "
            "claim history; the audit event records the key `note`, never the text."
        ),
    )

    @model_validator(mode="after")
    def _non_empty(self) -> UpdateClaimIn:
        if self.claim_type is None and self.verification is None:
            raise ValueError("claim_type or verification is required")
        return self


EVIDENCE_TEXT_DOC = (
    "Untrusted text: clients render it as plain text, never as HTML. Never copied to the audit log."
)


class AttachEvidenceIn(_In):
    """Attach one new evidence item to a node, relationship or property value. At least one of
    `title`, `body` and `reference` is required (422 `evidence_empty`)."""

    target: ClaimRef = Field(
        description=(
            "The claim it supports. It must be current: a superseded or archived value is "
            "`claim_not_current`, an archived node (or a value of one) `node_archived`, an "
            "archived relationship `relationship_archived`. Missing and foreign IDs are 404."
        )
    )
    source_type: SourceType
    title: EvidenceTitle | None = Field(
        default=None, description="Single line, at most 300 characters. " + EVIDENCE_TEXT_DOC
    )
    body: EvidenceBody | None = Field(
        default=None,
        description="Multi-line, at most 20 000 characters. " + EVIDENCE_TEXT_DOC,
    )
    reference: EvidenceReference | None = Field(
        default=None,
        description=(
            "Single line, at most 2000 characters: a document reference or a URL. For "
            "`source_type: link` it is required and must be an `http://` or `https://` URL "
            "(422 `invalid_url`). Clients show it as a link only when it starts with `http://` "
            "or `https://`. " + EVIDENCE_TEXT_DOC
        ),
    )
    observed_on: date | None = Field(
        default=None, description="When the evidence was observed; omitted = unknown."
    )


class EvidenceTarget(BaseModel):
    kind: ClaimKind
    id: UUID
    property_key: str | None = Field(
        description="The property's key when the target is a property value; null otherwise."
    )
    lifecycle: ClaimLifecycle = Field(
        description="The target claim's lifecycle; `superseded` = evidence on a previous value."
    )


class UserRef(BaseModel):
    id: UUID
    display_name: str


class EvidenceOut(BaseModel):
    id: UUID
    link_id: UUID
    target: EvidenceTarget
    source_type: SourceType
    title: str | None
    body: str | None
    reference: str | None
    observed_on: date | None = Field(description="null = unknown, never a date.")
    author: UserRef = Field(description="The member who recorded it.")
    created_at: datetime
    version: int


class EvidenceList(BaseModel):
    items: list[EvidenceOut] = Field(description="Newest first, at most 200.")
    truncated: bool = Field(description="True when more than 200 items exist.")


class EvidenceSummary(BaseModel):
    id: UUID
    source_type: SourceType
    title: str | None
    target: EvidenceTarget


class HistoryTarget(BaseModel):
    kind: ClaimKind
    id: UUID
    property_key: str | None = Field(
        description="The property's key when the target is a property value; null otherwise."
    )


class HistoryEntry(BaseModel):
    at: datetime
    actor: UserRef = Field(description="The member who made the change.")
    target: HistoryTarget
    change: HistoryChange
    field_keys: list[str]
    prior: dict[str, Any] = Field(
        description=(
            "The previous values of the changed fields: `display_name` (node), `validity` "
            "and/or `context_node_id` (relationship), `state`/`value`/`validity` (a superseded "
            "or cleared property value), or the changed claim dimensions."
        )
    )
    successor_id: UUID | None = Field(
        description="The property value that replaced this one (superseded values only)."
    )
    note: str | None


class ClaimHistory(BaseModel):
    items: list[HistoryEntry] = Field(description="Newest first, at most 200.")
    truncated: bool = Field(description="True when more than 200 entries exist.")
    names: dict[UUID, str] = Field(
        description="Display names of the nodes named by `prior.context_node_id` that still exist."
    )


class ClaimChangeOut(BaseModel):
    claim: ClaimOut
    owner_version: int = Field(
        description=(
            "The new version of the claim's owner (the node for node and property-value "
            "claims, the relationship for relationship claims): the next `If-Match`."
        )
    )


class PropertyValueOut(BaseModel):
    id: UUID
    state: Literal["value", "empty", "none"]
    value: Any = Field(
        default=None,
        exclude_if=_is_none,
        description=(
            "Present only when state is `value`. A `user_ref` value is a lowercase UUID string "
            "(uppercase input is rejected with `invalid_format`)."
        ),
    )
    version: int
    conformance: str
    # present (true) only for a deprecated select option
    deprecated_option: bool | None = Field(default=None, exclude_if=_is_none)
    former_member: bool | None = Field(
        default=None,
        exclude_if=_is_none,
        description=(
            "Present (true) only on a `user_ref` value whose user is no longer a member of this "
            "workspace. The value is retained; writing that user anew is `not_a_member`."
        ),
    )
    validity: Validity | None = Field(
        default=None,
        exclude_if=_is_none,
        description="Present only for a temporal property (`is_temporal`). " + VALIDITY_DOC,
    )
    claim: ClaimOut


class _NodeFields(BaseModel):
    """Fields shared by list summaries and full nodes (``properties`` differs between them)."""

    starts_on: date | None = None
    id: UUID
    groups: list[str] = Field(default_factory=list)
    power_interest: PowerInterest | None = Field(default=None, description=POWER_INTEREST_DOC)
    event_status: EventStatus | None = Field(default=None, description=EVENT_STATUS_DOC)
    is_important: bool = Field(default=False, description=IMPORTANT_DOC)
    event_channel_id: UUID | None = Field(default=None, description=EVENT_CHANNEL_DOC)
    milestone_status: MilestoneStatus | None = Field(default=None, description=MILESTONE_STATUS_DOC)
    type: TypeRef
    display_name: str
    is_draft: bool
    saved_as_draft: bool = Field(
        description=(
            "True when the last save used `mode: draft`. `is_draft` is `saved_as_draft` or "
            "incomplete (a required property is unknown; the full node lists them in "
            "`missing_required`). Lists label `saved_as_draft` Draft and other drafts Incomplete."
        )
    )
    lifecycle: str
    updated_at: datetime
    version: int


class NodeSummary(_NodeFields):
    claim: ClaimOut
    properties: dict[str, PropertyValueOut] | None = Field(
        default=None,
        exclude_if=_is_none,
        description=(
            "Active property values keyed by property key (unknown = absent). Present on list "
            "items only with `with_properties=true`."
        ),
    )


class NodePage(BaseModel):
    items: list[NodeSummary]
    next_cursor: str | None


class MilestoneRef(BaseModel):
    id: UUID
    display_name: str
    milestone_status: MilestoneStatus


class NodeOut(_NodeFields):
    claim: ClaimOut
    milestone_status_changed_at: datetime | None = Field(
        default=None, description="Milestones: when a person last set the status."
    )
    milestone_status_changed_by: UserRef | None = Field(
        default=None, description="Milestones: who last set the status."
    )
    open_dependencies: list[MilestoneRef] = Field(
        default_factory=lambda: list[MilestoneRef](),
        description=(
            "Milestones: the milestones this one depends on (active links of an acyclic type) "
            "that are not achieved yet. Marking it achieved still succeeds; show these as a "
            "warning."
        ),
    )
    # Required here (always present on a full node); optional on list summaries.
    properties: dict[str, PropertyValueOut]
    missing_required: list[str] = Field(
        description=(
            "Required property keys without an answer (unknown), in display order; empty when "
            "the record is complete."
        )
    )
    aliases: list[str] = Field(description="Aliases in `lower(alias)` order.")
    participants: list[ParticipantOut] = Field(
        description=(
            "Association types only: the active participant relationships (ended ones "
            "included), in role order; empty for other types."
        )
    )
    missing_participants: list[str] = Field(
        description=(
            "Required role keys without an active participant relationship (ended ones still "
            "count). Computed at read time, never stored: deleting or archiving a participant "
            "relationship makes the association incomplete without writing to it."
        )
    )
    created_at: datetime


class DuplicateCandidate(BaseModel):
    """An active entity of the same type whose name or alias has the same name key."""

    id: UUID
    display_name: str
    type: TypeRef
    matched_on: Literal["display_name", "alias"]
    matched_term: str = Field(description="The existing display name or alias that matched.")


class DuplicateCandidates(BaseModel):
    """Possible duplicates. An empty list means no match was found, not that the name is unique."""

    items: list[DuplicateCandidate]


# --- Relationships -------------------------------------------------------------------------


# Same shape as relationship_type.key (DB CHECK); enforced on the HTTP model and the command.
RelationshipTypeKeyStr = Annotated[
    str, StringConstraints(max_length=63, pattern=r"^[a-z][a-z0-9_]{0,62}$")
]


CONTEXT_DOC = (
    "The node in whose context the relationship holds (for example the project a reporting line "
    "applies to). Allowed only when the type lists context types and the node's type is one of "
    "them (`context_not_allowed`); a newly set context must be active (`node_archived`)."
)
DUPLICATES_DOC = (
    "Up to 10 other active relationships of the same type, endpoints and context whose validity "
    "overlaps this one (unknown bounds always overlap). Computed at read time for types whose "
    "duplicate policy is not `allow`, so it clears itself when the other row ends, moves or is "
    "deleted. Empty for archived relationships."
)


class CreateRelationshipIn(_In):
    relationship_type_key: RelationshipTypeKeyStr
    source_id: UUID
    target_id: UUID
    validity: Validity | None = Field(
        default=None, description="Omitted = unknown start, open end. " + VALIDITY_DOC
    )
    context_node_id: UUID | None = Field(default=None, description=CONTEXT_DOC)
    claim: ClaimIn | None = Field(default=None, description=CLAIM_IN_DOC)


class UpdateRelationshipIn(_In):
    """Correct in place: fields not sent are kept. Type and endpoints are immutable."""

    validity: Validity | None = Field(
        default=None, description="Replaces the validity; `null` is rejected. " + VALIDITY_DOC
    )
    context_node_id: UUID | None = Field(
        default=None, description="`null` clears the context. " + CONTEXT_DOC
    )

    @model_validator(mode="after")
    def _non_empty(self) -> UpdateRelationshipIn:
        if not self.model_fields_set:
            raise ValueError("at least one field is required")
        if "validity" in self.model_fields_set and self.validity is None:
            raise ValueError("validity cannot be null")
        return self


class DeleteRelationshipIn(_In):
    confirm: bool = Field(
        default=False,
        description=(
            "Must be true: the user confirmed the relationship (as read at the `If-Match` "
            "version) was entered in error. Otherwise 409 `confirmation_required`, code "
            "`preview_required`."
        ),
    )


class DeletedRelationshipOut(BaseModel):
    id: UUID


class EndRelationshipIn(_In):
    valid_to: DateBound = Field(
        description=(
            "The day or period in which the relationship stopped being true. Always dated: an "
            "unknown end is already the meaning of `to: unknown`. Before the start is "
            "`range_order`; an already known end is `relationship_already_ended` (correct it "
            "instead)."
        )
    )


class RelationshipTypeRef(BaseModel):
    id: UUID
    key: str
    label: str
    is_symmetric: bool


class EndpointRef(BaseModel):
    id: UUID
    display_name: str
    type_key: str


ENDED_DOC = (
    "True when the validity has a known end before today (database date, UTC). The relationship "
    "stays `active`: it is history, shown in as-of views and hidden on the graph canvas."
)


class RelationshipOut(BaseModel):
    id: UUID
    type: RelationshipTypeRef
    source: EndpointRef
    target: EndpointRef
    label_from_source: str
    label_from_target: str
    lifecycle: str
    version: int
    validity: Validity
    ended: bool = Field(description=ENDED_DOC)
    context: OtherNodeRef | None = Field(description=CONTEXT_DOC)
    possible_duplicate_ids: list[UUID] = Field(description=DUPLICATES_DOC)
    claim: ClaimOut
    created_at: datetime
    updated_at: datetime


class StyledTypeRef(BaseModel):
    id: UUID
    key: str
    label: str
    color: str | None = None


class RelationshipTypeKey(BaseModel):
    id: UUID
    key: str


class OtherNodeRef(BaseModel):
    id: UUID
    display_name: str
    type: StyledTypeRef
    event_status: EventStatus | None = Field(
        default=None, exclude_if=_is_none, description="Present when the other node is an event."
    )
    starts_on: date | None = Field(
        default=None, exclude_if=_is_none, description="The event's date, when it is an event."
    )
    event_channel_id: UUID | None = Field(
        default=None, exclude_if=_is_none, description="The event's channel, when it has one."
    )
    archived: bool | None = Field(
        default=None,
        exclude_if=_is_none,
        description="Present (true) only on a relationship's context node that is archived.",
    )


class NodeRelationshipOut(BaseModel):
    id: UUID
    relationship_type: RelationshipTypeKey
    label: str  # from this node's point of view
    direction: Literal["outgoing", "incoming", "symmetric"]
    other: OtherNodeRef
    lifecycle: str
    version: int
    validity: Validity
    ended: bool = Field(description=ENDED_DOC)
    context: OtherNodeRef | None = Field(description=CONTEXT_DOC)
    possible_duplicate_ids: list[UUID] = Field(description=DUPLICATES_DOC)
    claim: ClaimOut
    as_of_certainty: Certainty | None = Field(
        default=None,
        exclude_if=_is_none,
        description=(
            "Present only on an `as_of` list: `definite`, or `possible` when the row relies on "
            "an unknown bound or `as_of` falls inside a coarse bound's own period."
        ),
    )


class ParticipantOut(BaseModel):
    role_key: str
    label: str
    node: OtherNodeRef
    relationship_id: UUID


class CollapseRef(BaseModel):
    """An association drawn as one edge: from its end 1 to its end 2 participant, replacing the
    node and its two participant edges (``edge_ids``)."""

    source_id: UUID
    target_id: UUID
    edge_ids: list[UUID]


class GraphSecondaryValue(BaseModel):
    property_id: UUID
    value: Any


class NeighbourhoodNode(BaseModel):
    id: UUID
    groups: list[str] = Field(default_factory=list)
    power_interest: PowerInterest | None = Field(default=None, description=POWER_INTEREST_DOC)
    event_status: EventStatus | None = Field(default=None, description=EVENT_STATUS_DOC)
    event_channel_id: UUID | None = Field(default=None, description=EVENT_CHANNEL_DOC)
    is_important: bool | None = Field(
        default=None, description="An event marked important (absent or false otherwise)."
    )
    milestone_status: MilestoneStatus | None = Field(default=None, description=MILESTONE_STATUS_DOC)
    starts_on: date | None = None
    display_name: str
    secondary_display: GraphSecondaryValue | None = None
    type: StyledTypeRef
    is_draft: bool
    depth: int
    expandable: bool
    neighbour_count: int = Field(
        default=0, description="Distinct neighbours across the workspace's active graph."
    )
    cross_group_neighbour_count: int = Field(
        default=0,
        description="Neighbours with group membership and no group shared with this node.",
    )
    collapse: CollapseRef | None = Field(
        default=None,
        description=(
            "Set on an association node with exactly one shown (active, not ended) participant "
            "in each display slot; null otherwise (it shows as a node). The canvas collapses it "
            "only when both endpoints are in view."
        ),
    )


class NeighbourhoodEdge(BaseModel):
    id: UUID
    type_key: str
    source_id: UUID
    target_id: UUID
    label: str
    inverse_label: str
    is_symmetric: bool
    stakeholder_role: Literal["champion", "economic_buyer"] | None = Field(
        default=None, exclude_if=_is_none
    )


class GraphEdges(BaseModel):
    """Active, not ended relationships whose both endpoints are among the requested (active)
    node IDs."""

    edges: list[NeighbourhoodEdge]


type MedpiccTag = Literal[
    "metrics",
    "economic_buyer",
    "decision_criteria",
    "decision_process",
    "paper_process",
    "identify_pain",
    "champion",
    "competition",
]


class MedpiccAssignment(BaseModel):
    tags: list[MedpiccTag]
    version: int


class Neighbourhood(BaseModel):
    focus_id: UUID
    nodes: list[NeighbourhoodNode]
    edges: list[NeighbourhoodEdge]
    truncated: bool
    total_nodes: int
    medpicc: dict[UUID, MedpiccAssignment] = Field(default_factory=dict)


class GraphPath(BaseModel):
    """One simple path: ``relationship_ids[i]`` joins ``node_ids[i]`` and ``node_ids[i + 1]``;
    ``node_ids[0]`` is the search's ``from_id``. Relationships may be walked against their
    direction."""

    node_ids: list[UUID]
    relationship_ids: list[UUID]


class GraphPaths(BaseModel):
    """Shortest connections between two entities over current relationships (plan M1.5
    decision 6). ``nodes`` and ``edges`` describe every element on the paths; a node's ``depth``
    is the smallest index at which it appears on a returned path."""

    from_id: UUID
    to_id: UUID
    max_length: int
    paths: list[GraphPath]
    nodes: list[NeighbourhoodNode]
    edges: list[NeighbourhoodEdge]
    truncated: bool = Field(
        description=(
            "True when the search was cut short (a well-connected entity was not searched "
            "through, or a bound was hit): a connection within max_length may exist that is not "
            "listed. An empty, truncated result means 'not found within the search limits', "
            "never 'not connected'."
        )
    )


# --- Archive / delete (G01) ----------------------------------------------------------------

IMPACT_RELATIONSHIP_LIMIT = 100
IMPACT_EVIDENCE_LIMIT = 100

Fingerprint = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


class NodeImpact(BaseModel):
    """What deleting (or archiving) a node touches. A read: AI tools may call it freely."""

    node_id: UUID
    version: int
    relationship_count: int = Field(description="Incident relationships, every lifecycle.")
    active_relationship_count: int = Field(
        description="Incident relationships an archive would cascade to (lifecycle active)."
    )
    relationships: list[NodeRelationshipOut] = Field(
        description=(
            f"Incident relationships of every lifecycle, at most {IMPACT_RELATIONSHIP_LIMIT}, "
            "in the order of the node's relationship list."
        )
    )
    context_relationship_count: int = Field(
        description=(
            "Other relationships that use this node as their context. While it is above 0, "
            "`graph.delete_node` is 422 `node_used_as_context`. Not part of the fingerprint."
        )
    )
    evidence_count: int = Field(
        description=(
            "Evidence links on the node, its property values (every lifecycle) and its incident "
            "relationships. They are deleted with it, and so is every evidence item left "
            "without a link."
        )
    )
    evidence: list[EvidenceSummary] = Field(
        description=f"Those evidence links, newest first, at most {IMPACT_EVIDENCE_LIMIT}."
    )
    note_count: int = Field(
        default=0,
        description=(
            "Notes on the node, every lifecycle. They are deleted with it, with their revisions, "
            "and are part of the fingerprint."
        ),
    )
    fingerprint: str = Field(
        description=(
            "SHA-256 hex over the node ID, its version, every incident relationship's "
            "(ID, version) and every evidence link ID counted in `evidence_count`. "
            "`graph.delete_node` must echo it; any change in between is `preview_stale`."
        )
    )


class DeleteNodeIn(_In):
    confirm_fingerprint: Fingerprint | None = Field(
        default=None,
        description="The `fingerprint` of the impact preview the user confirmed.",
    )


class DeletedNodeOut(BaseModel):
    id: UUID
    deleted_relationship_ids: list[UUID]


NodeOut.model_rebuild()


class EventParticipant(BaseModel):
    id: UUID
    display_name: str
    node_type_id: UUID


class LinkedEvent(BaseModel):
    id: UUID
    display_name: str
    description: str | None = Field(default=None, description="The event's Description, if set.")
    participants: list[EventParticipant] = Field(
        default_factory=list,
        description="The other active records linked to the event, not the one asked about.",
    )
    starts_on: date | None
    event_status: EventStatus
    is_important: bool = False
    event_channel_id: UUID | None = None
    upcoming: bool = Field(description="Planned and dated today or later.")


class LinkedEvents(BaseModel):
    items: list[LinkedEvent] = Field(
        description=(
            "At most 5 (or all, up to 500, with all=true): upcoming planned events first "
            "(soonest first), then the rest, latest business date first."
        )
    )
    total: int = Field(description="All active events linked to the node.")
