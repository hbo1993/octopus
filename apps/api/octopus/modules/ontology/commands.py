"""Ontology commands (node types, property definitions). Admin-only, schema-changing.

Every handler first bumps ``workspace.ontology_revision``: that both invalidates the compiled
validator cache (keyed by revision) and takes the workspace row lock, serializing ontology
commands per workspace so limit and key-uniqueness checks cannot race. Keys are immutable.
Audit field keys are field names only, never labels, options or values.
"""

from __future__ import annotations

import json
import re
from decimal import Decimal
from typing import Any, ClassVar, Final
from uuid import UUID, uuid4

from pydantic import Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.ontology.compiler import (
    DECIMAL_RE,
    MAX_DECIMAL_LENGTH,
    MAX_PROPERTIES,
    build_compiled,
)
from octopus.modules.ontology.queries import (
    fetch_node_type,
    fetch_property_def,
    fetch_relationship_type,
)
from octopus.modules.ontology.schemas import (
    MAX_CONSTRAINT_KEYS,
    MAX_ENDPOINT_TYPES,
    Color,
    Constraints,
    Datatype,
    Description,
    Icon,
    Label,
    OptionIn,
)
from octopus.platform.errors import NotFound, ValidationFailed, VersionConflict

MAX_NODE_TYPES: Final = 100
MAX_RELATIONSHIP_TYPES: Final = 100
MAX_PROPERTY_DEFS: Final = MAX_PROPERTIES
MAX_OPTIONS: Final = 200
MAX_TEXT_LENGTH: Final = 20000
KEY_RE: Final = re.compile(r"^[a-z][a-z0-9_]{0,62}$")
# Audit field_keys mix property keys with these node-level names; reserve them so they stay
# unambiguous.
RESERVED_PROPERTY_KEYS: Final = frozenset({"display_name", "lifecycle"})
_SELECTS: Final = ("single_select", "multi_select")


def to_jsonb(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"))


class CreateNodeType(Command):
    name: ClassVar[str] = "ontology.create_node_type"
    key: str | None = None
    label: Label
    description: Description | None = None
    icon: Icon | None = None
    color: Color | None = None


class UpdateNodeType(Command):
    """Only fields in ``model_fields_set`` change (so description/icon/color can be cleared)."""

    name: ClassVar[str] = "ontology.update_node_type"
    node_type_id: UUID
    expected_version: int
    label: Label | None = None
    description: Description | None = None
    icon: Icon | None = None
    color: Color | None = None


class ArchiveNodeType(Command):
    name: ClassVar[str] = "ontology.archive_node_type"
    node_type_id: UUID
    expected_version: int


class RestoreNodeType(Command):
    name: ClassVar[str] = "ontology.restore_node_type"
    node_type_id: UUID
    expected_version: int


class AddPropertyDef(Command):
    name: ClassVar[str] = "ontology.add_property_def"
    node_type_id: UUID
    key: str | None = None
    label: Label
    datatype: Datatype
    description: Description | None = None
    required_for_complete: bool = False
    is_personal_data: bool = False
    options: list[OptionIn] | None = None
    constraints: Constraints | None = None


class UpdatePropertyDef(Command):
    name: ClassVar[str] = "ontology.update_property_def"
    node_type_id: UUID
    property_def_id: UUID
    expected_version: int
    label: Label | None = None
    description: Description | None = None
    required_for_complete: bool | None = None
    is_personal_data: bool | None = None
    display_order: int | None = None
    add_options: list[OptionIn] = Field(default_factory=lambda: list[OptionIn]())
    deprecate_option_keys: list[str] = Field(default_factory=lambda: list[str]())


def _ws(ctx: WorkspaceContext) -> UUID:
    if ctx.workspace_id is None:
        raise NotFound()
    return ctx.workspace_id


async def _bump_revision(session: AsyncSession, workspace_id: UUID) -> None:
    await session.execute(
        text("UPDATE workspace SET ontology_revision = ontology_revision + 1 WHERE id = :ws"),
        {"ws": workspace_id},
    )


def derive_key(label: str, taken: set[str], fallback_prefix: str) -> str:
    """lowercase, non-alphanumerics to `_`, collapsed; dedupe with `_2`, `_3`, ..."""
    base = re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_")
    if not base:
        base = fallback_prefix
    elif not base[0].isalpha():
        base = f"{fallback_prefix}_{base}"
    base = base[:58].rstrip("_")
    if base not in taken:
        return base
    n = 2
    while f"{base}_{n}" in taken:
        n += 1
    return f"{base}_{n}"


def _explicit_key(key: str, taken: set[str], what: str) -> str:
    if not KEY_RE.fullmatch(key):
        raise ValidationFailed(f"Invalid {what} key")
    if key in taken:
        raise ValidationFailed(f"{what.capitalize()} key already exists")
    return key


def _decimal(value: Any) -> Decimal | None:
    if isinstance(value, str) and len(value) <= MAX_DECIMAL_LENGTH and DECIMAL_RE.fullmatch(value):
        return Decimal(value)
    return None


def validate_constraints(datatype: str, constraints: dict[str, Any]) -> dict[str, Any]:
    """Reject malformed constraints at definition time (the compiler fails open on them)."""
    allowed: set[str]
    if datatype in ("short_text", "long_text"):
        allowed = {"max_length"}
    elif datatype in ("number", "percentage"):
        allowed = {"min", "max"}
    else:
        allowed = set()
    if len(constraints) > MAX_CONSTRAINT_KEYS:
        raise ValidationFailed("Too many constraints", code="too_many_constraints")
    if set(constraints) - allowed:  # never echo the submitted name
        raise ValidationFailed("Unknown constraint")
    if "max_length" in constraints:
        n = constraints["max_length"]
        if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= MAX_TEXT_LENGTH:
            raise ValidationFailed(f"max_length must be an integer from 1 to {MAX_TEXT_LENGTH}")
    bounds: dict[str, Decimal] = {}
    for name in ("min", "max"):
        if name not in constraints:
            continue
        parsed = _decimal(constraints[name])
        if parsed is None:
            raise ValidationFailed(f"{name} must be a canonical decimal string")
        if datatype == "percentage" and not 0 <= parsed <= 100:
            raise ValidationFailed(f"{name} must be within 0 to 100")
        bounds[name] = parsed
    if "min" in bounds and "max" in bounds and bounds["min"] > bounds["max"]:
        raise ValidationFailed("min must not exceed max")
    return dict(constraints)


def _build_options(options: list[OptionIn], existing: list[dict[str, Any]]) -> list[dict[str, Any]]:
    taken = {str(o["key"]) for o in existing}
    out: list[dict[str, Any]] = []
    for opt in options:
        key = (
            _explicit_key(opt.key, taken, "option")
            if opt.key is not None
            else derive_key(opt.label, taken, "option")
        )
        taken.add(key)
        out.append(
            {"key": key, "label": opt.label, "order": len(existing) + len(out), "deprecated": False}
        )
    return out


async def _locked_row(
    session: AsyncSession, table: str, where: str, params: dict[str, Any], expected: int
) -> Any:
    row = (
        (
            await session.execute(
                text(f"SELECT * FROM {table} WHERE {where} FOR UPDATE"),  # noqa: S608 - literals
                params,
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    if row["version"] != expected:
        raise VersionConflict(current_version=row["version"])
    return row


async def _node_type_row(session: AsyncSession, ws: UUID, node_type_id: UUID, expected: int) -> Any:
    return await _locked_row(
        session,
        "node_type",
        "workspace_id = :ws AND id = :id",
        {"ws": ws, "id": node_type_id},
        expected,
    )


async def handle_create_node_type(
    session: AsyncSession, ctx: WorkspaceContext, cmd: CreateNodeType
) -> CommandResult:
    ws = _ws(ctx)
    await _bump_revision(session, ws)
    keys = set(
        (
            await session.execute(
                text("SELECT key FROM node_type WHERE workspace_id = :ws"), {"ws": ws}
            )
        ).scalars()
    )
    if len(keys) >= MAX_NODE_TYPES:
        raise ValidationFailed(f"A workspace can have at most {MAX_NODE_TYPES} node types")
    key = (
        _explicit_key(cmd.key, keys, "node type")
        if cmd.key is not None
        else derive_key(cmd.label, keys, "type")
    )
    type_id = uuid4()
    await session.execute(
        text(
            "INSERT INTO node_type (workspace_id, id, key, label, description, icon, color, "
            "created_by, updated_by) "
            "VALUES (:ws, :id, :key, :label, :description, :icon, :color, :uid, :uid)"
        ),
        {
            "ws": ws,
            "id": type_id,
            "key": key,
            "label": cmd.label,
            "description": cmd.description,
            "icon": cmd.icon,
            "color": cmd.color,
            "uid": ctx.user_id,
        },
    )
    fields = ["key", "label"] + [
        f for f in ("description", "icon", "color") if getattr(cmd, f) is not None
    ]
    return CommandResult(
        value=await fetch_node_type(session, ws, type_id), target_ids=[type_id], field_keys=fields
    )


async def handle_update_node_type(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateNodeType
) -> CommandResult:
    ws = _ws(ctx)
    await _bump_revision(session, ws)
    await _node_type_row(session, ws, cmd.node_type_id, cmd.expected_version)
    changed = [f for f in ("label", "description", "icon", "color") if f in cmd.model_fields_set]
    if not changed:
        raise ValidationFailed("At least one field is required")
    if "label" in changed and cmd.label is None:
        raise ValidationFailed("label cannot be cleared")
    sets = ", ".join(f"{f} = :{f}" for f in changed)
    await session.execute(
        text(
            f"UPDATE node_type SET {sets}, version = version + 1, "  # noqa: S608 - fixed names
            "updated_at = now(), updated_by = :uid WHERE workspace_id = :ws AND id = :id"
        ),
        {
            **{f: getattr(cmd, f) for f in changed},
            "uid": ctx.user_id,
            "ws": ws,
            "id": cmd.node_type_id,
        },
    )
    return CommandResult(
        value=await fetch_node_type(session, ws, cmd.node_type_id),
        target_ids=[cmd.node_type_id],
        field_keys=changed,
    )


async def _set_archived(
    session: AsyncSession, ctx: WorkspaceContext, node_type_id: UUID, expected: int, archive: bool
) -> CommandResult:
    ws = _ws(ctx)
    await _bump_revision(session, ws)
    row = await _node_type_row(session, ws, node_type_id, expected)
    if (row["archived_at"] is not None) == archive:
        raise ValidationFailed(
            "Node type is already archived" if archive else "Node type is not archived"
        )
    await session.execute(
        text(
            "UPDATE node_type SET archived_at = CASE WHEN :archive THEN now() END, "
            "version = version + 1, updated_at = now(), updated_by = :uid "
            "WHERE workspace_id = :ws AND id = :id"
        ),
        {"archive": archive, "uid": ctx.user_id, "ws": ws, "id": node_type_id},
    )
    return CommandResult(
        value=await fetch_node_type(session, ws, node_type_id),
        target_ids=[node_type_id],
        field_keys=["archived_at"],
    )


async def handle_archive_node_type(
    session: AsyncSession, ctx: WorkspaceContext, cmd: ArchiveNodeType
) -> CommandResult:
    return await _set_archived(session, ctx, cmd.node_type_id, cmd.expected_version, True)


async def handle_restore_node_type(
    session: AsyncSession, ctx: WorkspaceContext, cmd: RestoreNodeType
) -> CommandResult:
    return await _set_archived(session, ctx, cmd.node_type_id, cmd.expected_version, False)


async def handle_add_property_def(
    session: AsyncSession, ctx: WorkspaceContext, cmd: AddPropertyDef
) -> CommandResult:
    ws = _ws(ctx)
    await _bump_revision(session, ws)
    nt = (
        (
            await session.execute(
                text(
                    "SELECT archived_at FROM node_type WHERE workspace_id = :ws AND id = :id "
                    "FOR UPDATE"
                ),
                {"ws": ws, "id": cmd.node_type_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if nt is None:
        raise NotFound()
    if nt["archived_at"] is not None:
        raise ValidationFailed("Cannot add properties to an archived node type")

    is_select = cmd.datatype in _SELECTS
    if is_select and not cmd.options:
        raise ValidationFailed("Select properties require at least one option")
    if not is_select and cmd.options is not None:
        raise ValidationFailed("Options are only allowed for select properties")
    options = _build_options(cmd.options or [], []) if is_select else None
    constraints = validate_constraints(cmd.datatype, cmd.constraints or {})

    existing = (
        (
            await session.execute(
                text(
                    "SELECT key, display_order FROM property_def "
                    "WHERE workspace_id = :ws AND node_type_id = :nt"
                ),
                {"ws": ws, "nt": cmd.node_type_id},
            )
        )
        .mappings()
        .all()
    )
    if len(existing) >= MAX_PROPERTY_DEFS:
        raise ValidationFailed(f"A node type can have at most {MAX_PROPERTY_DEFS} properties")
    taken = {r["key"] for r in existing} | RESERVED_PROPERTY_KEYS
    key = (
        _explicit_key(cmd.key, taken, "property")
        if cmd.key is not None
        else derive_key(cmd.label, taken, "property")
    )
    order = 1 + max(
        (r["display_order"] for r in existing if r["display_order"] is not None), default=-1
    )
    prop_id = uuid4()
    await session.execute(
        text(
            "INSERT INTO property_def (workspace_id, id, node_type_id, key, label, description, "
            "datatype, required_for_complete, options, constraints, is_personal_data, "
            "display_order, created_by, updated_by) "
            "VALUES (:ws, :id, :nt, :key, :label, :description, :datatype, :req, "
            "CAST(:options AS jsonb), CAST(:constraints AS jsonb), :pd, :ord, :uid, :uid)"
        ),
        {
            "ws": ws,
            "id": prop_id,
            "nt": cmd.node_type_id,
            "key": key,
            "label": cmd.label,
            "description": cmd.description,
            "datatype": cmd.datatype,
            "req": cmd.required_for_complete,
            "options": None if options is None else to_jsonb(options),
            "constraints": to_jsonb(constraints),
            "pd": cmd.is_personal_data,
            "ord": order,
            "uid": ctx.user_id,
        },
    )
    fields = ["key", "label", "datatype", "required_for_complete", "is_personal_data"]
    if cmd.description is not None:
        fields.append("description")
    if options is not None:
        fields.append("options")
    if constraints:
        fields.append("constraints")
    if cmd.required_for_complete:
        await _recompute_drafts(session, ws, cmd.node_type_id)
    return CommandResult(
        value=await fetch_property_def(session, ws, cmd.node_type_id, prop_id),
        target_ids=[cmd.node_type_id, prop_id],
        field_keys=fields,
    )


async def _recompute_drafts(session: AsyncSession, ws: UUID, node_type_id: UUID) -> None:
    """is_draft = some required property has no active value row (unknown is not an answer)."""
    required = sorted((await build_compiled(session, ws, node_type_id)).required_keys)
    await session.execute(
        text(
            "UPDATE node n SET is_draft = (cardinality(CAST(:keys AS text[])) > ("
            "  SELECT count(*) FROM property_value pv "
            "  JOIN property_def pd ON pd.workspace_id = pv.workspace_id "
            "   AND pd.id = pv.property_def_id "
            "  WHERE pv.workspace_id = n.workspace_id AND pv.node_id = n.id "
            "   AND pv.lifecycle = 'active' AND pd.key = ANY(CAST(:keys AS text[])))) "
            "WHERE n.workspace_id = :ws AND n.node_type_id = :nt"
        ),
        {"keys": required, "ws": ws, "nt": node_type_id},
    )


async def handle_update_property_def(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdatePropertyDef
) -> CommandResult:
    ws = _ws(ctx)
    await _bump_revision(session, ws)
    row = await _locked_row(
        session,
        "property_def",
        "workspace_id = :ws AND node_type_id = :nt AND id = :id AND deprecated_at IS NULL",
        {"ws": ws, "nt": cmd.node_type_id, "id": cmd.property_def_id},
        cmd.expected_version,
    )
    scalar = [
        f
        for f in (
            "label",
            "description",
            "required_for_complete",
            "is_personal_data",
            "display_order",
        )
        if f in cmd.model_fields_set
    ]
    for f in ("label", "required_for_complete", "is_personal_data"):
        if f in scalar and getattr(cmd, f) is None:
            raise ValidationFailed(f"{f} cannot be null")
    if not scalar and not cmd.add_options and not cmd.deprecate_option_keys:
        raise ValidationFailed("At least one field is required")

    params: dict[str, Any] = {f: getattr(cmd, f) for f in scalar}
    changed = list(scalar)
    if cmd.add_options or cmd.deprecate_option_keys:
        if row["datatype"] not in _SELECTS:
            raise ValidationFailed("Options can only be changed on select properties")
        current: list[dict[str, Any]] = list(row["options"] or [])
        options: list[dict[str, Any]] = [dict(o) for o in current]
        options += _build_options(cmd.add_options, options)
        if len(options) > MAX_OPTIONS:
            raise ValidationFailed(f"A select can have at most {MAX_OPTIONS} options")
        by_key = {o["key"]: o for o in options}
        for key in cmd.deprecate_option_keys:
            if key not in by_key:
                raise ValidationFailed("Unknown option key")
            by_key[key]["deprecated"] = True
        params["options"] = to_jsonb(options)
        scalar_sql = ["options = CAST(:options AS jsonb)"]
        if cmd.add_options:
            changed.append("add_options")
        if cmd.deprecate_option_keys:
            changed.append("deprecate_option_keys")
    else:
        scalar_sql = []
    sets = ", ".join([f"{f} = :{f}" for f in scalar] + scalar_sql)
    await session.execute(
        text(
            f"UPDATE property_def SET {sets}, version = version + 1, "  # noqa: S608 - fixed names
            "updated_at = now(), updated_by = :uid "
            "WHERE workspace_id = :ws AND node_type_id = :nt AND id = :id"
        ),
        {**params, "uid": ctx.user_id, "ws": ws, "nt": cmd.node_type_id, "id": cmd.property_def_id},
    )
    if (
        "required_for_complete" in scalar
        and cmd.required_for_complete != row["required_for_complete"]
    ):
        await _recompute_drafts(session, ws, cmd.node_type_id)
    return CommandResult(
        value=await fetch_property_def(session, ws, cmd.node_type_id, cmd.property_def_id),
        target_ids=[cmd.node_type_id, cmd.property_def_id],
        field_keys=changed,
    )


class CreateRelationshipType(Command):
    name: ClassVar[str] = "ontology.create_relationship_type"
    key: str | None = None
    label: Label
    description: Description | None = None
    color: Color | None = None
    forward_label: Label
    inverse_label: Label | None = None
    is_symmetric: bool = False
    source_type_ids: list[UUID] | None = Field(
        default=None, min_length=1, max_length=MAX_ENDPOINT_TYPES
    )
    target_type_ids: list[UUID] | None = Field(
        default=None, min_length=1, max_length=MAX_ENDPOINT_TYPES
    )
    allow_self_loop: bool = False


class UpdateRelationshipType(Command):
    """Loosening only. Only fields in ``model_fields_set`` change; endpoints can be added or
    opened to any node type, never removed, and symmetry cannot be toggled."""

    name: ClassVar[str] = "ontology.update_relationship_type"
    relationship_type_id: UUID
    expected_version: int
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


class ArchiveRelationshipType(Command):
    name: ClassVar[str] = "ontology.archive_relationship_type"
    relationship_type_id: UUID
    expected_version: int


class RestoreRelationshipType(Command):
    name: ClassVar[str] = "ontology.restore_relationship_type"
    relationship_type_id: UUID
    expected_version: int


def _dedupe(ids: list[UUID]) -> list[UUID]:
    return list(dict.fromkeys(ids))


async def _check_endpoint_types(session: AsyncSession, ws: UUID, ids: list[UUID]) -> None:
    """Every ID must be an active node type of this workspace. Array elements have no FK, so this
    is the only integrity check; foreign and missing IDs are indistinguishable (404)."""
    if not ids:
        return
    rows = (
        (
            await session.execute(
                text(
                    "SELECT id, archived_at FROM node_type "
                    "WHERE workspace_id = :ws AND id = ANY(:ids) FOR SHARE"
                ),
                {"ws": ws, "ids": ids},
            )
        )
        .mappings()
        .all()
    )
    if {r["id"] for r in rows} != set(ids):
        raise NotFound()
    if any(r["archived_at"] is not None for r in rows):
        raise ValidationFailed("Endpoint node type is archived", code="node_type_archived")


async def _relationship_type_row(
    session: AsyncSession, ws: UUID, relationship_type_id: UUID, expected: int
) -> Any:
    return await _locked_row(
        session,
        "relationship_type",
        "workspace_id = :ws AND id = :id",
        {"ws": ws, "id": relationship_type_id},
        expected,
    )


async def handle_create_relationship_type(
    session: AsyncSession, ctx: WorkspaceContext, cmd: CreateRelationshipType
) -> CommandResult:
    ws = _ws(ctx)
    await _bump_revision(session, ws)
    keys = set(
        (
            await session.execute(
                text("SELECT key FROM relationship_type WHERE workspace_id = :ws"), {"ws": ws}
            )
        ).scalars()
    )
    if len(keys) >= MAX_RELATIONSHIP_TYPES:
        raise ValidationFailed(
            f"A workspace can have at most {MAX_RELATIONSHIP_TYPES} relationship types"
        )
    key = (
        _explicit_key(cmd.key, keys, "relationship type")
        if cmd.key is not None
        else derive_key(cmd.label, keys, "relationship")
    )
    source = None if cmd.source_type_ids is None else _dedupe(cmd.source_type_ids)
    target = None if cmd.target_type_ids is None else _dedupe(cmd.target_type_ids)
    if cmd.inverse_label is None and not cmd.is_symmetric:
        raise ValidationFailed("inverse_label is required for non-symmetric types")
    inverse = cmd.inverse_label if cmd.inverse_label is not None else cmd.forward_label
    if cmd.is_symmetric:
        if inverse != cmd.forward_label:
            raise ValidationFailed("Symmetric types need equal forward and inverse labels")
        if (source is None) != (target is None) or set(source or []) != set(target or []):
            raise ValidationFailed("Symmetric types need identical source and target types")
        target = source
    await _check_endpoint_types(session, ws, (source or []) + (target or []))
    type_id = uuid4()
    await session.execute(
        text(
            "INSERT INTO relationship_type (workspace_id, id, key, label, description, color, "
            "forward_label, inverse_label, is_symmetric, source_types, target_types, "
            "allow_self_loop, created_by, updated_by) "
            "VALUES (:ws, :id, :key, :label, :description, :color, :fwd, :inv, :sym, "
            "CAST(:src AS uuid[]), CAST(:tgt AS uuid[]), :loop, :uid, :uid)"
        ),
        {
            "ws": ws,
            "id": type_id,
            "key": key,
            "label": cmd.label,
            "description": cmd.description,
            "color": cmd.color,
            "fwd": cmd.forward_label,
            "inv": inverse,
            "sym": cmd.is_symmetric,
            "src": source,
            "tgt": target,
            "loop": cmd.allow_self_loop,
            "uid": ctx.user_id,
        },
    )
    fields = ["key", "label", "forward_label", "inverse_label"] + [
        f for f in ("description", "color") if getattr(cmd, f) is not None
    ]
    if cmd.is_symmetric:
        fields.append("is_symmetric")
    if source is not None:
        fields.append("source_types")
    if target is not None:
        fields.append("target_types")
    if cmd.allow_self_loop:
        fields.append("allow_self_loop")
    return CommandResult(
        value=await fetch_relationship_type(session, ws, type_id),
        target_ids=[type_id],
        field_keys=fields,
    )


def _loosen(
    current: list[UUID] | None, add: list[UUID], make_any: bool
) -> tuple[list[UUID] | None, bool]:
    """Return (new list, changed). Adding to an 'any' endpoint would narrow it: rejected."""
    if make_any and add:
        raise ValidationFailed("Cannot both add endpoint types and allow any type")
    if make_any:
        return None, current is not None
    if not add:
        return current, False
    if current is None:
        raise ValidationFailed("Endpoint already allows any node type; it cannot be narrowed")
    merged = _dedupe(current + add)
    return merged, len(merged) != len(current)


async def handle_update_relationship_type(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateRelationshipType
) -> CommandResult:
    ws = _ws(ctx)
    # Bump first, even if the update turns out to be a no-op: the workspace UPDATE is the
    # serialisation lock for ontology commands (and against graph writes, lock="share"), and it
    # must be held before the row is read. A no-op therefore still bumps ontology_revision by
    # exactly one (a harmless compiled-validator cache miss) but writes no audit event and
    # leaves the type's version unchanged.
    await _bump_revision(session, ws)
    row = await _relationship_type_row(session, ws, cmd.relationship_type_id, cmd.expected_version)
    fs = cmd.model_fields_set
    simple = [
        f for f in ("label", "description", "color", "forward_label", "inverse_label") if f in fs
    ]
    touches_ends = bool(
        cmd.add_source_type_ids or cmd.add_target_type_ids or cmd.source_any or cmd.target_any
    )
    if not simple and not touches_ends:
        raise ValidationFailed("At least one field is required")
    for f in ("label", "forward_label", "inverse_label"):
        if f in simple and getattr(cmd, f) is None:
            raise ValidationFailed(f"{f} cannot be cleared")
    values: dict[str, Any] = {f: getattr(cmd, f) for f in simple}
    symmetric: bool = row["is_symmetric"]
    if symmetric:
        forward = values.get("forward_label", row["forward_label"])
        if "inverse_label" in values and values["inverse_label"] != forward:
            raise ValidationFailed("Symmetric types need equal forward and inverse labels")
        if "forward_label" in values:
            values["inverse_label"] = forward
    values = {f: v for f, v in values.items() if v != row[f]}
    changed = list(values)

    add_src, add_tgt = _dedupe(cmd.add_source_type_ids), _dedupe(cmd.add_target_type_ids)
    if symmetric and (set(add_src) != set(add_tgt) or cmd.source_any != cmd.target_any):
        raise ValidationFailed("Symmetric types need identical source and target types")
    await _check_endpoint_types(session, ws, add_src + add_tgt)
    src, src_changed = _loosen(row["source_types"], add_src, cmd.source_any)
    tgt, tgt_changed = _loosen(row["target_types"], add_tgt, cmd.target_any)
    if symmetric:
        tgt = src
    if not values and not (src_changed or tgt_changed):
        return CommandResult(
            value=await fetch_relationship_type(session, ws, cmd.relationship_type_id),
            target_ids=[cmd.relationship_type_id],
            audit=False,
        )
    sets = [f"{f} = :{f}" for f in values]
    params: dict[str, Any] = dict(values)
    if src_changed or tgt_changed:
        sets += ["source_types = CAST(:src AS uuid[])", "target_types = CAST(:tgt AS uuid[])"]
        params |= {"src": src, "tgt": tgt}
        changed += [
            f for f, did in (("source_types", src_changed), ("target_types", tgt_changed)) if did
        ]
    if sets:
        await session.execute(
            text(
                f"UPDATE relationship_type SET {', '.join(sets)}, "  # noqa: S608 - fixed names
                "version = version + 1, updated_at = now(), updated_by = :uid "
                "WHERE workspace_id = :ws AND id = :id"
            ),
            {**params, "uid": ctx.user_id, "ws": ws, "id": cmd.relationship_type_id},
        )
    return CommandResult(
        value=await fetch_relationship_type(session, ws, cmd.relationship_type_id),
        target_ids=[cmd.relationship_type_id],
        field_keys=changed,
    )


async def _set_rt_archived(
    session: AsyncSession, ctx: WorkspaceContext, type_id: UUID, expected: int, archive: bool
) -> CommandResult:
    ws = _ws(ctx)
    await _bump_revision(session, ws)
    row = await _relationship_type_row(session, ws, type_id, expected)
    if (row["archived_at"] is not None) == archive:
        raise ValidationFailed(
            "Relationship type is already archived"
            if archive
            else "Relationship type is not archived"
        )
    await session.execute(
        text(
            "UPDATE relationship_type SET archived_at = CASE WHEN :archive THEN now() END, "
            "version = version + 1, updated_at = now(), updated_by = :uid "
            "WHERE workspace_id = :ws AND id = :id"
        ),
        {"archive": archive, "uid": ctx.user_id, "ws": ws, "id": type_id},
    )
    return CommandResult(
        value=await fetch_relationship_type(session, ws, type_id),
        target_ids=[type_id],
        field_keys=["archived_at"],
    )


async def handle_archive_relationship_type(
    session: AsyncSession, ctx: WorkspaceContext, cmd: ArchiveRelationshipType
) -> CommandResult:
    return await _set_rt_archived(
        session, ctx, cmd.relationship_type_id, cmd.expected_version, True
    )


async def handle_restore_relationship_type(
    session: AsyncSession, ctx: WorkspaceContext, cmd: RestoreRelationshipType
) -> CommandResult:
    return await _set_rt_archived(
        session, ctx, cmd.relationship_type_id, cmd.expected_version, False
    )
