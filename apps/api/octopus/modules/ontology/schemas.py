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
from octopus.modules.workspaces.schemas import Reason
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
Distribution = Literal["standard", "internal_only"]
Color = Annotated[str, StringConstraints(max_length=32), NoControl]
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
# All twelve MVP datatypes (DATA_MODEL section 4; matches the DB CHECK).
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
]


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class OptionIn(_In):
    key: Key | None = None
    label: Label


def _require_set(model: BaseModel, non_null: tuple[str, ...]) -> None:
    if not model.model_fields_set - {"confirm", "reason"}:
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
    distribution_default: Distribution = "standard"
    is_association: bool = False
    is_context_capable: bool = False


class UpdateNodeTypeIn(_In):
    """``confirm`` must be true to change ``distribution_default`` from internal_only to
    standard (409 confirmation_required otherwise) and ``reason`` must be given (422
    ``required`` at ``["body", "reason"]`` otherwise). Neither is a field: ``confirm`` is not
    audited, and the reason is stored as a governance record and audited as the key ``reason``
    only (never its text). Admins are notified. ``reason`` is ignored for any other change."""

    label: Label | None = None
    description: Description | None = None
    icon: Icon | None = None
    color: Color | None = None
    secondary_display_property_id: UUID | None = None
    distribution_default: Distribution | None = None
    is_association: bool | None = None
    is_context_capable: bool | None = None
    confirm: bool = False
    reason: Reason | None = None

    @model_validator(mode="after")
    def _non_empty(self) -> UpdateNodeTypeIn:
        _require_set(
            self, ("label", "distribution_default", "is_association", "is_context_capable")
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
    distribution_default: Distribution = "standard"
    # Prefills create forms only; validated against this definition, never applied by the server.
    default_value: PropertyInput | None = None
    # Values carry validity dates. Set on create only (not a field of UpdatePropertyDefIn).
    is_temporal: bool = False


class UpdatePropertyDefIn(_In):
    """``constraints`` replaces the whole object and may only loosen (422 invalid_constraint);
    ``default_value: null`` removes the default; ``confirm`` as on node types."""

    label: Label | None = None
    description: Description | None = None
    required_for_complete: bool | None = None
    is_personal_data: bool | None = None
    display_order: Annotated[int, Field(ge=0, le=10000)] | None = None
    add_options: list[OptionIn] = Field(default_factory=lambda: list[OptionIn](), max_length=200)
    deprecate_option_keys: list[Key] = Field(default_factory=lambda: list[str](), max_length=200)
    constraints: Constraints | None = None
    distribution_default: Distribution | None = None
    default_value: PropertyInput | None = None
    confirm: bool = False
    reason: Reason | None = None

    @model_validator(mode="after")
    def _non_empty(self) -> UpdatePropertyDefIn:
        _require_set(
            self, ("label", "required_for_complete", "is_personal_data", "distribution_default")
        )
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
    distribution_default: Distribution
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
    secondary_display_property_id: UUID | None = None
    version: int
    archived_at: datetime | None
    distribution_default: Distribution
    is_association: bool
    is_context_capable: bool
    properties: list[PropertyDefOut]
    participants: list[ParticipantDefOut] = Field(
        description=(
            "Participant roles of an association type, in creation order; empty for other types."
        )
    )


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
    distribution_default: Distribution = "standard"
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
    distribution_default: Distribution | None = None
    add_context_type_ids: list[UUID] = Field(
        default_factory=lambda: list[UUID](), max_length=MAX_ENDPOINT_TYPES
    )
    max_per_source: MaxPer | None = None
    max_per_target: MaxPer | None = None
    cardinality_scope: CardinalityScope | None = None
    duplicate_policy: DuplicatePolicy | None = None
    confirm: bool = False
    reason: Reason | None = None

    @model_validator(mode="after")
    def _non_empty(self) -> UpdateRelationshipTypeIn:
        _require_set(
            self,
            (
                "label",
                "forward_label",
                "inverse_label",
                "distribution_default",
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
    version: int
    archived_at: datetime | None
    distribution_default: Distribution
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
