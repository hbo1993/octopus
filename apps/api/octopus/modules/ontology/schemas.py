"""Ontology HTTP schemas (strict: unknown fields, including `key` on update, are rejected)."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal, cast
from uuid import UUID

from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic_core import PydanticCustomError

from octopus.platform.text import NoControl, NoControlMultiline

Key = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,62}$")]
Label = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120), NoControl
]
Description = Annotated[str, StringConstraints(max_length=2000), NoControlMultiline]
Icon = Annotated[str, StringConstraints(max_length=64), NoControl]
Color = Annotated[str, StringConstraints(max_length=32), NoControl]
MAX_CONSTRAINT_KEYS = 5


def _cap_constraints(value: Any) -> Any:
    if isinstance(value, dict) and len(cast("dict[Any, Any]", value)) > MAX_CONSTRAINT_KEYS:
        raise PydanticCustomError("too_many_constraints", "Too many constraints.")
    return cast("Any", value)


Constraints = Annotated[dict[str, Any], BeforeValidator(_cap_constraints)]
# Datatypes offered in CP2 (the DB CHECK lists all twelve; the rest arrive in M1.2/M1.4).
Datatype = Literal[
    "short_text",
    "long_text",
    "number",
    "percentage",
    "boolean",
    "date",
    "single_select",
    "multi_select",
    "url",
]


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class OptionIn(_In):
    key: Key | None = None
    label: Label


class CreateNodeTypeIn(_In):
    key: Key | None = None
    label: Label
    description: Description | None = None
    icon: Icon | None = None
    color: Color | None = None


class UpdateNodeTypeIn(_In):
    label: Label | None = None
    description: Description | None = None
    icon: Icon | None = None
    color: Color | None = None

    @model_validator(mode="after")
    def _non_empty(self) -> UpdateNodeTypeIn:
        if not self.model_fields_set:
            raise ValueError("at least one field is required")
        if "label" in self.model_fields_set and self.label is None:
            raise ValueError("label cannot be cleared")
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


class UpdatePropertyDefIn(_In):
    label: Label | None = None
    description: Description | None = None
    required_for_complete: bool | None = None
    is_personal_data: bool | None = None
    display_order: Annotated[int, Field(ge=0, le=10000)] | None = None
    add_options: list[OptionIn] = Field(default_factory=lambda: list[OptionIn](), max_length=200)
    deprecate_option_keys: list[Key] = Field(default_factory=lambda: list[str](), max_length=200)

    @model_validator(mode="after")
    def _non_empty(self) -> UpdatePropertyDefIn:
        if not self.model_fields_set:
            raise ValueError("at least one field is required")
        for name in ("label", "required_for_complete", "is_personal_data"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"{name} cannot be null")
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


class NodeTypeOut(BaseModel):
    id: UUID
    key: str
    label: str
    description: str | None
    icon: str | None
    color: str | None
    version: int
    archived_at: datetime | None
    properties: list[PropertyDefOut]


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

    @field_validator("inverse_label")
    @classmethod
    def _inverse_required(cls, value: str | None, info: ValidationInfo) -> str | None:
        # Symmetric types default the inverse to the forward label; others must state it.
        if value is None and info.data.get("is_symmetric") is False:
            raise PydanticCustomError("missing", "Field required.")
        return value


class UpdateRelationshipTypeIn(_In):
    """Loosening only: endpoints can be added or opened to any type, never narrowed."""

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

    @model_validator(mode="after")
    def _non_empty(self) -> UpdateRelationshipTypeIn:
        if not self.model_fields_set:
            raise ValueError("at least one field is required")
        for name in ("label", "forward_label", "inverse_label"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"{name} cannot be null")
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
