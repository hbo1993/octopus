"""Ontology HTTP schemas (strict: unknown fields, including `key` on update, are rejected)."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Final, Literal, cast
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationInfo,
    WithJsonSchema,
    field_validator,
    model_validator,
)
from pydantic_core import PydanticCustomError

from octopus.modules.ontology.compiler import PropertyInput
from octopus.platform.icons import ICON_KEYS, ICON_KEYS_ORDERED
from octopus.platform.text import NoControl, NoControlMultiline

Key = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,62}$")]
Label = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120), NoControl
]
Description = Annotated[str, StringConstraints(max_length=2000), NoControlMultiline]


def _known_icon(value: str) -> str:
    if value not in ICON_KEYS:
        raise PydanticCustomError("unknown_icon", "Icon is not in the curated icon set.")
    return value


_ICON_SCHEMA: Final = {"type": "string", "enum": list(ICON_KEYS_ORDERED)}
# Writes accept only curated keys (or null). Reads report a stored non-curated value as
# icon null plus icon_unrecognised true; that value is kept until the icon is changed.
Icon = Annotated[
    str,
    StringConstraints(max_length=64),
    NoControl,
    AfterValidator(_known_icon),
    WithJsonSchema(_ICON_SCHEMA),
]
IconOut = Annotated[str, WithJsonSchema(_ICON_SCHEMA)]
Color = Annotated[str, StringConstraints(max_length=32), NoControl]

NodeShape = Literal[
    "circle",
    "square",
    "rounded_square",
    "rectangle",
    "rounded_rectangle",
    "diamond",
    "hexagon",
    "triangle",
    "ellipse",
]


class Appearance(BaseModel):
    """How records of a node type are drawn, beyond colour and icon. View configuration only:
    it never changes graph facts. Every field has a default that draws as before."""

    model_config = ConfigDict(extra="forbid")

    shape: NodeShape = "circle"
    size: Literal["small", "medium", "large"] = "medium"
    border: Literal["solid", "dashed", "none"] = "none"
    fill: Literal["solid", "tinted", "outline"] = "solid"
    show_label: bool = True
    show_secondary_label: bool = True


# Relationship type rules (M1.4 decision 1). Loosening orders live in ontology/commands.py.
CardinalityScope = Literal["global", "per_active_period", "per_context_node"]
DuplicatePolicy = Literal["allow", "flag_overlapping", "reject_overlapping"]
MaxPer = Annotated[int, Field(ge=1, le=1000)]
MAX_CONSTRAINT_KEYS = 5


def _cap_constraints(value: Any) -> Any:
    if isinstance(value, dict) and len(cast("dict[Any, Any]", value)) > MAX_CONSTRAINT_KEYS:
        raise PydanticCustomError("too_many_constraints", "Too many constraints.")
    return cast("Any", value)


Constraints = Annotated[dict[str, Any], BeforeValidator(_cap_constraints)]
# The thirteen datatypes (DATA_MODEL section 4, plus text_list; matches the DB CHECK).
Datatype = Literal[
    "short_text",
    "long_text",
    "number",
    "percentage",
    "money",
    "boolean",
    "date",
    "date_range",
    "single_select",
    "multi_select",
    "url",
    "user_ref",
    "text_list",
]


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class OptionIn(_In):
    key: Key | None = None
    label: Label


def _require_set(model: BaseModel, non_null: tuple[str, ...]) -> None:
    if not model.model_fields_set:
        raise ValueError("at least one field is required")
    for name in non_null:
        if name in model.model_fields_set and getattr(model, name) is None:
            raise ValueError(f"{name} cannot be null")


class CreateNodeTypeIn(_In):
    key: Key | None = None
    label: Label
    description: Description | None = None
    icon: Icon | None = None
    color: Color | None = None
    is_association: bool = False
    is_context_capable: bool = False
    has_power_interest: bool = False
    is_event: bool = False
    is_milestone: bool = False
    is_person: bool = False
    has_notes: bool = False
    can_have_events: bool = True
    can_have_milestones: bool = True
    appearance: Appearance | None = None


class UpdateNodeTypeIn(_In):
    label: Label | None = None
    description: Description | None = None
    icon: Icon | None = None
    color: Color | None = None
    primary_display_property_id: UUID | None = None
    secondary_display_property_id: UUID | None = None
    is_association: bool | None = None
    is_context_capable: bool | None = None
    has_power_interest: bool | None = None
    is_event: bool | None = None
    is_milestone: bool | None = None
    is_person: bool | None = None
    has_notes: bool | None = None
    can_have_events: bool | None = None
    can_have_milestones: bool | None = None
    # null resets to the default appearance.
    appearance: Appearance | None = None

    @model_validator(mode="after")
    def _non_empty(self) -> UpdateNodeTypeIn:
        _require_set(
            self,
            (
                "label",
                "is_association",
                "is_context_capable",
                "has_power_interest",
                "is_event",
                "is_milestone",
                "is_person",
                "has_notes",
                "can_have_events",
                "can_have_milestones",
            ),
        )
        return self


class AddPropertyDefIn(_In):
    key: Key | None = None
    label: Label
    datatype: Datatype
    description: Description | None = None
    required_for_complete: bool = False
    is_personal_data: bool = False
    options: list[OptionIn] | None = Field(default=None, max_length=200)
    constraints: Constraints | None = None
    # Prefills create forms only; validated against this definition, never applied by the server.
    default_value: PropertyInput | None = None
    # Values carry validity dates. Set on create only (not a field of UpdatePropertyDefIn).
    is_temporal: bool = False


class UpdatePropertyDefIn(_In):
    """``constraints`` replaces the whole object and may only loosen (422 invalid_constraint);
    ``default_value: null`` removes the default."""

    label: Label | None = None
    description: Description | None = None
    required_for_complete: bool | None = None
    is_personal_data: bool | None = None
    display_order: Annotated[int, Field(ge=0, le=10000)] | None = None
    add_options: list[OptionIn] = Field(default_factory=lambda: list[OptionIn](), max_length=200)
    deprecate_option_keys: list[Key] = Field(default_factory=lambda: list[str](), max_length=200)
    constraints: Constraints | None = None
    default_value: PropertyInput | None = None

    @model_validator(mode="after")
    def _non_empty(self) -> UpdatePropertyDefIn:
        _require_set(self, ("label", "required_for_complete", "is_personal_data"))
        return self


class OptionOut(BaseModel):
    key: str
    label: str
    order: int
    deprecated: bool


class PropertyDefOut(BaseModel):
    id: UUID
    key: str
    label: str
    description: str | None
    datatype: str
    required_for_complete: bool
    is_personal_data: bool
    options: list[OptionOut]
    constraints: dict[str, Any]
    display_order: int | None
    version: int
    default_value: PropertyInput | None
    is_temporal: bool


class NodeTypeOut(BaseModel):
    id: UUID
    key: str
    label: str
    description: str | None
    icon: IconOut | None
    icon_unrecognised: bool
    color: str | None
    appearance: Appearance = Field(
        default_factory=Appearance,
        description="Shape, size, border, fill and label visibility; defaults when never set.",
    )
    primary_display_property_id: UUID | None = Field(
        default=None,
        description="Display 1: a short text field kept equal to each record's name; null = none.",
    )
    secondary_display_property_id: UUID | None = None
    version: int
    archived_at: datetime | None
    is_association: bool
    is_context_capable: bool
    has_notes: bool = Field(
        default=False,
        description=(
            "Records of this type can hold notes: text with an author, a date, a claim type and "
            "an optional personal-data marker. Turning it off hides notes without deleting them."
        ),
    )
    can_have_events: bool = Field(
        default=True,
        description=(
            "Events can be linked to records of this type. When off, new links from an event "
            "are refused; existing links stay."
        ),
    )
    can_have_milestones: bool = Field(
        default=True,
        description=(
            "Milestones can be linked to records of this type (an owner link is always "
            "allowed). When off, new links from a milestone are refused; existing links stay."
        ),
    )
    is_milestone: bool = Field(
        default=False,
        description=(
            "Records of this type are milestones: a target date (`starts_on`) and a status set "
            "by people (`not_started`, `in_progress`, `at_risk`, `achieved`). Listed on the "
            "Milestones tab; progress comes from linked events."
        ),
    )
    is_person: bool = Field(
        default=False,
        description=(
            "The built-in Person type: people who contribute to the engagement. Always has "
            "power / interest and notes, takes a Company, and comes with Title (shown under the "
            "name), Responsibilities, Start date and Profile."
        ),
    )
    is_event: bool = Field(
        default=False,
        description=(
            "Records of this type are events: a business date (`starts_on`) and a status, "
            "`planned` or `confirmed`. Hidden on the graph canvas by default."
        ),
    )
    has_power_interest: bool = Field(
        default=False,
        description=(
            "Nodes of this type can hold one power / interest value. Turning it off keeps stored "
            "values hidden, never deleted."
        ),
    )
    properties: list[PropertyDefOut]
    participants: list[ParticipantDefOut] = Field(
        description=(
            "Participant roles of an association type, in creation order; empty for other types."
        )
    )


Fingerprint = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


class PropertyDeleteImpactOut(BaseModel):
    """What deleting a property removes: a count only, never values."""

    node_type_id: UUID
    property_id: UUID
    entity_count: int = Field(description="Entities of the type that have a value for it now.")
    fingerprint: str = Field(
        description="Send it back as `confirm_fingerprint`; it changes when any value changes."
    )


class DeletePropertyDefIn(_In):
    confirm_fingerprint: Fingerprint | None = Field(
        default=None, description="The `fingerprint` of the impact preview the user confirmed."
    )


class DeletedPropertyDefOut(BaseModel):
    node_type_id: UUID
    property_id: UUID
    deleted_value_count: int = Field(description="Value rows removed, history included.")


class PropertyOrderIn(_In):
    """The node type's active properties, each exactly once, in the wanted order."""

    property_ids: list[UUID] = Field(max_length=100)
    expected_version: int = Field(description="The node type's current version.")


MAX_ENDPOINT_TYPES = 100


class CreateRelationshipTypeIn(_In):
    key: Key | None = None
    label: Label
    description: Description | None = None
    color: Color | None = None
    forward_label: Label
    is_symmetric: bool = False
    inverse_label: Label | None = Field(default=None, validate_default=True)
    source_type_ids: list[UUID] | None = Field(
        default=None, min_length=1, max_length=MAX_ENDPOINT_TYPES
    )
    target_type_ids: list[UUID] | None = Field(
        default=None, min_length=1, max_length=MAX_ENDPOINT_TYPES
    )
    allow_self_loop: bool = False
    is_acyclic: bool = Field(
        default=False,
        description='Links of this type may not form a cycle (for example "depends on").',
    )
    is_ownership: bool = Field(
        default=False,
        description='A link of this type names its source\'s owner (for example "has owner").',
    )
    # NULL = no context allowed; each listed type must be active and context-capable.
    context_type_ids: list[UUID] | None = Field(
        default=None, min_length=1, max_length=MAX_ENDPOINT_TYPES
    )
    max_per_source: MaxPer | None = None  # null = unbounded
    max_per_target: MaxPer | None = None
    cardinality_scope: CardinalityScope = "global"
    duplicate_policy: DuplicatePolicy = "flag_overlapping"

    @field_validator("inverse_label")
    @classmethod
    def _inverse_required(cls, value: str | None, info: ValidationInfo) -> str | None:
        # Symmetric types default the inverse to the forward label; others must state it.
        if value is None and info.data.get("is_symmetric") is False:
            raise PydanticCustomError("missing", "Field required.")
        return value

    @model_validator(mode="after")
    def _acyclic_directed(self) -> CreateRelationshipTypeIn:
        # A symmetric link runs both ways, so any one of them is already a cycle.
        if self.is_acyclic and self.is_symmetric:
            raise PydanticCustomError(
                "acyclic_symmetric", "A symmetric relationship type cannot forbid cycles."
            )
        return self


class UpdateRelationshipTypeIn(_In):
    """Loosening only: endpoints can be added or opened to any type, never narrowed. Context
    types can be added; a max can be raised or cleared (``null`` = unbounded); the scope moves
    ``global -> per_active_period -> per_context_node``; the duplicate policy moves
    ``reject_overlapping -> flag_overlapping -> allow``. Anything else is 422
    ``tightening_requires_migration``."""

    label: Label | None = None
    description: Description | None = None
    color: Color | None = None
    forward_label: Label | None = None
    inverse_label: Label | None = None
    add_source_type_ids: list[UUID] = Field(
        default_factory=lambda: list[UUID](), max_length=MAX_ENDPOINT_TYPES
    )
    add_target_type_ids: list[UUID] = Field(
        default_factory=lambda: list[UUID](), max_length=MAX_ENDPOINT_TYPES
    )
    source_any: bool = False
    target_any: bool = False
    add_context_type_ids: list[UUID] = Field(
        default_factory=lambda: list[UUID](), max_length=MAX_ENDPOINT_TYPES
    )
    max_per_source: MaxPer | None = None
    max_per_target: MaxPer | None = None
    cardinality_scope: CardinalityScope | None = None
    duplicate_policy: DuplicatePolicy | None = None

    @model_validator(mode="after")
    def _non_empty(self) -> UpdateRelationshipTypeIn:
        _require_set(
            self,
            (
                "label",
                "forward_label",
                "inverse_label",
                "cardinality_scope",
                "duplicate_policy",
            ),
        )
        return self


class EndpointTypeOut(BaseModel):
    id: UUID
    key: str
    label: str


class RelationshipTypeOut(BaseModel):
    id: UUID
    key: str
    label: str
    description: str | None
    color: str | None
    forward_label: str
    inverse_label: str
    is_symmetric: bool
    source_types: list[EndpointTypeOut] | None
    target_types: list[EndpointTypeOut] | None
    allow_self_loop: bool
    is_acyclic: bool = False
    is_ownership: bool = False
    version: int
    archived_at: datetime | None
    context_types: list[EndpointTypeOut] | None
    max_per_source: int | None
    max_per_target: int | None
    cardinality_scope: CardinalityScope
    duplicate_policy: DuplicatePolicy


# --- Association participants (plan M1.4 decision 10) ---------------------------------------

MAX_PARTICIPANT_DEFS = 20
DisplaySlot = Literal[1, 2]


class AddParticipantDefIn(_In):
    """A participant role of an association type, bound to one relationship type whose source is
    the association. The type must be an association (``not_an_association``); the relationship
    type must be active, not symmetric (``participant_type_symmetric``) and its source must be
    any type or include this type (``participant_source_mismatch``). Role key, display slot and
    relationship type are unique per type; at most 20 roles per type (``too_many_participants``).
    The role key and the relationship type are immutable."""

    role_key: Key
    label: Label
    relationship_type_id: UUID
    required: bool = Field(
        default=True,
        description="An association without an active participant in this role is incomplete.",
    )
    display_slot: DisplaySlot | None = Field(
        default=None,
        description=(
            "End 1 or 2 of the collapsed edge drawn for the association and the order of its "
            "derived display name; null = not shown as an end."
        ),
    )


class UpdateParticipantDefIn(_In):
    """Only fields sent change; ``display_slot: null`` clears the slot."""

    label: Label | None = None
    required: bool | None = None
    display_slot: DisplaySlot | None = None

    @model_validator(mode="after")
    def _non_empty(self) -> UpdateParticipantDefIn:
        _require_set(self, ("label", "required"))
        return self


class ParticipantDefOut(BaseModel):
    id: UUID
    role_key: str
    label: str
    relationship_type: EndpointTypeOut
    required: bool
    display_slot: int | None
    version: int


NodeTypeOut.model_rebuild()
