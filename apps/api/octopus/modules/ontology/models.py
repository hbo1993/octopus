"""Ontology tables (SQLAlchemy Core descriptions of migrations 0003, 0006, 0008, 0014, 0017).

DDL lives in Alembic.

Used for column references in typed queries; all access is RLS-scoped via ``workspace_session``.
"""

from __future__ import annotations

from typing import Any, Final

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Integer,
    MetaData,
    SmallInteger,
    Table,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID

metadata: Final = MetaData()

DATATYPES: Final = (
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
)


def _shared() -> list[Column[Any]]:
    return [
        Column("workspace_id", UUID(as_uuid=True), primary_key=True),
        Column("id", UUID(as_uuid=True), primary_key=True),
        Column("created_at", DateTime(timezone=True), nullable=False),
        Column("created_by", UUID(as_uuid=True), nullable=False),
        Column("updated_at", DateTime(timezone=True), nullable=False),
        Column("updated_by", UUID(as_uuid=True), nullable=False),
    ]


node_type = Table(
    "node_type",
    metadata,
    *_shared(),
    Column("key", Text, nullable=False),
    Column("label", Text, nullable=False),
    Column("description", Text),
    Column("icon", Text),
    Column("color", Text),
    Column("version", Integer, nullable=False),
    Column("archived_at", DateTime(timezone=True)),
    Column("is_association", Boolean, nullable=False),
    Column("is_context_capable", Boolean, nullable=False),
    Column("has_power_interest", Boolean, nullable=False),
    Column("is_event", Boolean, nullable=False),
    Column("is_milestone", Boolean, nullable=False),
    Column("is_person", Boolean, nullable=False),
    Column("has_notes", Boolean, nullable=False),
    Column("can_have_events", Boolean, nullable=False),
    Column("can_have_milestones", Boolean, nullable=False),
    Column("appearance", JSONB),
    UniqueConstraint("workspace_id", "key"),
)

property_def = Table(
    "property_def",
    metadata,
    *_shared(),
    Column("node_type_id", UUID(as_uuid=True), nullable=False),
    Column("key", Text, nullable=False),
    Column("label", Text, nullable=False),
    Column("description", Text),
    Column("datatype", Text, nullable=False),
    Column("required_for_complete", Boolean, nullable=False),
    Column("options", JSONB),
    Column("constraints", JSONB, nullable=False),
    Column("is_personal_data", Boolean, nullable=False),
    Column("display_order", Integer),
    Column("version", Integer, nullable=False),
    Column("deprecated_at", DateTime(timezone=True)),
    Column("default_value", JSONB),
    Column("is_temporal", Boolean, nullable=False),
    UniqueConstraint("workspace_id", "node_type_id", "key"),
)

relationship_type = Table(
    "relationship_type",
    metadata,
    *_shared(),
    Column("key", Text, nullable=False),
    Column("label", Text, nullable=False),
    Column("description", Text),
    Column("color", Text),
    Column("forward_label", Text, nullable=False),
    Column("inverse_label", Text, nullable=False),
    Column("is_symmetric", Boolean, nullable=False),
    Column("source_types", ARRAY(UUID(as_uuid=True))),
    Column("target_types", ARRAY(UUID(as_uuid=True))),
    Column("allow_self_loop", Boolean, nullable=False),
    Column("is_acyclic", Boolean, nullable=False),
    Column("is_ownership", Boolean, nullable=False),
    Column("version", Integer, nullable=False),
    Column("archived_at", DateTime(timezone=True)),
    Column("context_types", ARRAY(UUID(as_uuid=True))),
    Column("max_per_source", Integer),
    Column("max_per_target", Integer),
    Column("cardinality_scope", Text, nullable=False),
    Column("duplicate_policy", Text, nullable=False),
    UniqueConstraint("workspace_id", "key"),
)

association_participant_def = Table(
    "association_participant_def",
    metadata,
    *_shared(),
    Column("node_type_id", UUID(as_uuid=True), nullable=False),
    Column("role_key", Text, nullable=False),
    Column("label", Text, nullable=False),
    Column("relationship_type_id", UUID(as_uuid=True), nullable=False),
    Column("required", Boolean, nullable=False),
    Column("display_slot", SmallInteger),
    Column("version", Integer, nullable=False),
    UniqueConstraint("workspace_id", "node_type_id", "role_key"),
    UniqueConstraint("workspace_id", "node_type_id", "display_slot"),
    UniqueConstraint("workspace_id", "node_type_id", "relationship_type_id"),
)
