"""Graph HTTP schemas (strict inputs; outputs follow DATA_MODEL section 14, entity subset)."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from octopus.modules.ontology.compiler import PropertyInput, PropertyInputs, PropertyPatches
from octopus.platform.text import NoControl

DisplayName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300), NoControl
]
Lifecycle = Literal["active", "archived"]


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CreateNodeIn(_In):
    node_type_key: Annotated[str, StringConstraints(max_length=63), NoControl]
    display_name: DisplayName
    properties: PropertyInputs = Field(default_factory=lambda: dict[str, PropertyInput]())


class UpdateNodeIn(_In):
    """Omitted property = untouched; ``null`` = clear to unknown; omitted display_name = keep."""

    display_name: DisplayName | None = None
    properties: PropertyPatches = Field(default_factory=lambda: dict[str, PropertyInput | None]())


class TypeRef(BaseModel):
    id: UUID
    key: str
    label: str


class ClaimOut(BaseModel):
    claim_type: str
    origin: str
    verification: str
    lifecycle: str
    distribution: str
    asserted_by: UUID
    recorded_at: datetime


class PropertyValueOut(BaseModel):
    id: UUID
    state: Literal["value", "empty", "none"]
    value: Any = None  # present only when state == "value"
    version: int
    conformance: str
    deprecated_option: bool | None = None  # present (true) only for a deprecated select option


class NodeSummary(BaseModel):
    id: UUID
    type: TypeRef
    display_name: str
    is_draft: bool
    lifecycle: str
    updated_at: datetime
    version: int


class NodePage(BaseModel):
    items: list[NodeSummary]
    next_cursor: str | None


class NodeOut(NodeSummary):
    claim: ClaimOut
    properties: dict[str, PropertyValueOut]
    created_at: datetime
