"""Schema proposals and extracted records for a bootstrap run (stored as JSON on the run)."""

from __future__ import annotations

from datetime import date
from typing import Annotated, Final, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

from octopus.platform.icons import ICON_KEYS
from octopus.platform.text import NoControl, NoControlMultiline

Label = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120), NoControl
]
Name = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160), NoControl
]
Text = Annotated[str, StringConstraints(max_length=2000), NoControlMultiline]
Quote = Annotated[str, StringConstraints(min_length=1, max_length=1000), NoControl]
Ref = Annotated[str, StringConstraints(pattern=r"^[a-z0-9_]{1,80}$")]
# Opportunity details stored as MEDPICC fields instead of properties or relationship types.
MedpiccNote = Literal[
    "description",
    "identify_pain",
    "metrics",
    "decision_criteria",
    "decision_process",
    "paper_process",
    "competition",
]
MedpiccRole = Literal["champion", "economic_buyer"]
OPPORTUNITY_KEY = "opportunity"
OPPORTUNITY_LABELS: Final = ("opportunity", "deal", "sales opportunity", "pursuit")
Key = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,62}$")]
# Datatypes a bootstrap proposal may suggest. user_ref and date_range need members or two
# bounds that a document cannot reliably supply; administrators add them in the ontology forms.
ProposalDatatype = Literal[
    "short_text",
    "long_text",
    "number",
    "percentage",
    "money",
    "boolean",
    "date",
    "single_select",
    "multi_select",
    "url",
]
MAX_EVIDENCE = 3


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Span(_Model):
    start: Annotated[int, Field(ge=0)]
    end: Annotated[int, Field(gt=0)]
    quote: Quote


class PropertyProposal(_Model):
    ref: Ref
    label: Label
    datatype: ProposalDatatype = "short_text"
    options: list[Label] = Field(default_factory=lambda: list[str](), max_length=200)
    # Default currency for money values written without one (stored as the allowed currency).
    currency: Annotated[str, StringConstraints(pattern=r"^[A-Z]{3}$")] | None = None
    is_personal_data: bool = False
    include: bool = True
    # Set when the property already exists on the type; nothing is created for it.
    existing_key: Key | None = None
    medpicc: MedpiccNote | None = None
    examples: list[Annotated[str, StringConstraints(max_length=200)]] = Field(
        default_factory=lambda: list[str](), max_length=MAX_EVIDENCE
    )


def _curated_icon(value: str | None) -> str | None:
    if value is not None and value not in ICON_KEYS:
        raise ValueError("Icon is not in the curated icon set.")
    return value


class NodeTypeProposal(_Model):
    ref: Ref
    label: Label
    description: Text = ""
    include: bool = True
    existing_key: Key | None = None
    # Power / interest applies to people who take part in the work, never to things (ADR-0018).
    has_power_interest: bool = False
    is_event: bool = False
    is_milestone: bool = False
    has_notes: bool = False
    # Property shown under the name on the graph; a ref from `properties`.
    subtitle_ref: Ref | None = None
    # Graph icon for a new type: a key from the curated set (fixtures/validation/icon_keys.json).
    icon: Annotated[str | None, AfterValidator(_curated_icon)] = None
    properties: list[PropertyProposal] = Field(
        default_factory=lambda: list[PropertyProposal](), max_length=60
    )
    mentions: int = 0
    evidence: list[Span] = Field(default_factory=lambda: list[Span](), max_length=MAX_EVIDENCE)


class RelationshipTypeProposal(_Model):
    ref: Ref
    label: Label
    forward_label: Label
    inverse_label: Label | None = None
    is_symmetric: bool = False
    source_refs: list[Ref] = Field(default_factory=lambda: list[str](), max_length=20)
    target_refs: list[Ref] = Field(default_factory=lambda: list[str](), max_length=20)
    include: bool = True
    existing_key: Key | None = None
    medpicc: MedpiccRole | None = None
    mentions: int = 0
    evidence: list[Span] = Field(default_factory=lambda: list[Span](), max_length=MAX_EVIDENCE)


class GroupProposal(_Model):
    ref: Ref
    name: Label
    orientation: Literal["vertical", "horizontal"] = "vertical"
    # The group category the value goes into: a spreadsheet column's header (e.g. "Region"),
    # or None for the default "Company" category.
    category: Annotated[str, StringConstraints(max_length=80)] | None = None
    include: bool = True
    exists: bool = False
    mentions: int = 0
    evidence: list[Span] = Field(default_factory=lambda: list[Span](), max_length=MAX_EVIDENCE)


class SchemaProposal(_Model):
    node_types: list[NodeTypeProposal] = Field(
        default_factory=lambda: list[NodeTypeProposal](), max_length=100
    )
    relationship_types: list[RelationshipTypeProposal] = Field(
        default_factory=lambda: list[RelationshipTypeProposal](), max_length=200
    )
    groups: list[GroupProposal] = Field(
        default_factory=lambda: list[GroupProposal](), max_length=200
    )
    notes: list[Annotated[str, StringConstraints(max_length=500)]] = Field(
        default_factory=lambda: list[str](), max_length=50
    )


class RecordValue(_Model):
    property_ref: Ref
    value: Annotated[str, StringConstraints(max_length=2000), NoControlMultiline]


class NoteCandidate(_Model):
    text: Annotated[str, StringConstraints(min_length=1, max_length=2000), NoControlMultiline]
    claim_type: Literal["fact", "observation", "assumption"]
    personal: bool = False
    important: bool = False
    span: Span


class RecordCandidate(_Model):
    name: Name
    type_ref: Ref
    aliases: list[Name] = Field(default_factory=lambda: list[str](), max_length=10)
    description: Text = ""
    values: list[RecordValue] = Field(default_factory=lambda: list[RecordValue](), max_length=60)
    groups: list[Ref] = Field(default_factory=lambda: list[str](), max_length=20)
    span: Span
    # Events and milestones: business date (`starts_on`) and status, read from the text.
    starts_on: date | None = None
    status: str | None = None
    channel: Label | None = None  # events: a channel name, mapped to the workspace's list
    important: bool = False  # events: the text marks it as key
    notes: list[NoteCandidate] = Field(default_factory=lambda: list[NoteCandidate](), max_length=5)


class LinkCandidate(_Model):
    source: Name
    relationship_ref: Ref
    target: Name
    span: Span
    context: Span | None = None


class ClientEntryCandidate(_Model):
    title: Label
    text: Annotated[str, StringConstraints(min_length=1, max_length=2000), NoControlMultiline]
    claim_type: Literal["fact", "observation", "assumption", "proposal"]
    span: Span


class Extraction(_Model):
    records: list[RecordCandidate] = Field(default_factory=lambda: list[RecordCandidate]())
    links: list[LinkCandidate] = Field(default_factory=lambda: list[LinkCandidate]())
    client_entries: list[ClientEntryCandidate] = Field(
        default_factory=lambda: list[ClientEntryCandidate](), max_length=50
    )
    excluded: int = 0
