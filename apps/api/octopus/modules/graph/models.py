"""Graph instance tables (Core descriptions of migrations 0003, 0006, 0011, 0015, 0016, 0018, 0019).

DDL lives in Alembic."""

from __future__ import annotations

from typing import Any, Final

from sqlalchemy import Boolean, Column, Date, DateTime, Integer, MetaData, Table, Text
from sqlalchemy.dialects.postgresql import ARRAY, DATERANGE, JSONB, UUID

metadata: Final = MetaData()


def _shared() -> list[Column[Any]]:
    return [
        Column("workspace_id", UUID(as_uuid=True), primary_key=True),
        Column("id", UUID(as_uuid=True), primary_key=True),
        Column("created_at", DateTime(timezone=True), nullable=False),
        Column("created_by", UUID(as_uuid=True), nullable=False),
        Column("updated_at", DateTime(timezone=True), nullable=False),
        Column("updated_by", UUID(as_uuid=True), nullable=False),
    ]


def _claim() -> list[Column[Any]]:
    """Minimal claim columns (DATA_MODEL §5.1). Enum columns are read as text."""
    return [
        Column("claim_type", Text, nullable=False),
        Column("origin", Text, nullable=False),
        Column("verification", Text, nullable=False),
        Column("lifecycle", Text, nullable=False),
        Column("asserted_by", UUID(as_uuid=True), nullable=False),
        Column("recorded_at", DateTime(timezone=True), nullable=False),
        Column("last_confirmed_at", DateTime(timezone=True)),  # null = never reconfirmed
        Column("superseded_by_id", UUID(as_uuid=True)),
        Column("version", Integer, nullable=False),
        Column("conformance", Text, nullable=False),
        Column("conformance_issues", JSONB, nullable=False),
    ]


def _validity() -> list[Column[Any]]:
    """Business validity bounds (DATA_MODEL §6.1); ``valid_to`` is its period's last day."""
    return [
        Column("valid_from", Date),
        Column("valid_from_precision", Text),
        Column("valid_from_status", Text, nullable=False),
        Column("valid_to", Date),
        Column("valid_to_precision", Text),
        Column("valid_to_status", Text, nullable=False),
    ]


node = Table(
    "node",
    metadata,
    *_shared(),
    Column("node_type_id", UUID(as_uuid=True), nullable=False),
    Column("starts_on", Date),
    Column("display_name", Text, nullable=False),
    Column("is_draft", Boolean, nullable=False),
    Column("saved_as_draft", Boolean, nullable=False),
    Column("archived_at", DateTime(timezone=True)),
    Column("archive_batch_id", UUID(as_uuid=True)),
    Column("power_interest", Text),
    Column("milestone_status", Text),
    Column("milestone_status_changed_at", DateTime(timezone=True)),
    Column("milestone_status_changed_by", UUID(as_uuid=True)),
    *_claim(),
)

property_value = Table(
    "property_value",
    metadata,
    *_shared(),
    Column("property_def_id", UUID(as_uuid=True), nullable=False),
    Column("node_id", UUID(as_uuid=True), nullable=False),
    Column("node_type_id", UUID(as_uuid=True), nullable=False),
    Column("value_state", Text, nullable=False),
    Column("value", JSONB),
    *_validity(),
    *_claim(),
)

relationship = Table(
    "relationship",
    metadata,
    *_shared(),
    Column("relationship_type_id", UUID(as_uuid=True), nullable=False),
    Column("source_id", UUID(as_uuid=True), nullable=False),
    Column("target_id", UUID(as_uuid=True), nullable=False),
    Column("context_node_id", UUID(as_uuid=True)),  # composite FK to node, no ON DELETE action
    Column("archived_at", DateTime(timezone=True)),
    Column("archive_batch_id", UUID(as_uuid=True)),
    *_validity(),
    Column("validity", DATERANGE),  # generated: unknown and open bounds are both infinite
    *_claim(),
)

# Append-only (the app role has SELECT and INSERT only). Exactly one arc is set (D10).
claim_history = Table(
    "claim_history",
    metadata,
    Column("workspace_id", UUID(as_uuid=True), primary_key=True),
    Column("id", UUID(as_uuid=True), primary_key=True),
    Column("node_id", UUID(as_uuid=True)),
    Column("relationship_id", UUID(as_uuid=True)),
    Column("property_value_id", UUID(as_uuid=True)),
    Column("change", Text, nullable=False),
    Column("field_keys", ARRAY(Text), nullable=False),
    Column("prior", JSONB, nullable=False),
    Column("note", Text),
    Column("target_version", Integer, nullable=False),
    Column("created_by", UUID(as_uuid=True), nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
)

# Evidence (0019). Append-only for the app role (SELECT and INSERT only); edit, detach and delete
# are the governed path (M1.12). The delete functions remove evidence left without a link.
evidence = Table(
    "evidence",
    metadata,
    Column("workspace_id", UUID(as_uuid=True), primary_key=True),
    Column("id", UUID(as_uuid=True), primary_key=True),
    Column("source_type", Text, nullable=False),
    Column("title", Text),
    Column("body", Text),
    Column("reference", Text),
    Column("observed_on", Date),  # null = unknown
    Column("origin", Text, nullable=False),
    Column("version", Integer, nullable=False),
    Column("created_by", UUID(as_uuid=True), nullable=False),  # the author
    Column("created_at", DateTime(timezone=True), nullable=False),
)

# Exactly one arc is set (D10); each cascades with its claim, evidence_id with its item.
evidence_link = Table(
    "evidence_link",
    metadata,
    Column("workspace_id", UUID(as_uuid=True), primary_key=True),
    Column("id", UUID(as_uuid=True), primary_key=True),
    Column("evidence_id", UUID(as_uuid=True), nullable=False),
    Column("node_id", UUID(as_uuid=True)),
    Column("relationship_id", UUID(as_uuid=True)),
    Column("property_value_id", UUID(as_uuid=True)),
    Column("created_by", UUID(as_uuid=True), nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
)
