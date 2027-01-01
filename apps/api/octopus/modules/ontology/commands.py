"""Ontology commands (node types, property definitions). Admin-only, schema-changing.

Every handler first bumps ``workspace.ontology_revision``: that both invalidates the compiled
validator cache (keyed by revision) and takes the workspace row lock, serializing ontology
commands per workspace so limit and key-uniqueness checks cannot race. Keys are immutable.
Audit field keys are field names only, never labels, options or values.
"""

from __future__ import annotations

import hmac
import json
import re
from decimal import Decimal
from typing import Any, ClassVar, Final, cast
from uuid import UUID, uuid4

from pydantic import Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.ontology.compiler import (
    DECIMAL_RE,
    DEFAULT_MAX_LENGTH,
    MAX_DECIMAL_LENGTH,
    MAX_PROPERTIES,
    PRECISIONS,
    PropertyDefSpec,
    PropertyInput,
    build_compiled,
    normalize_default,
)
from octopus.modules.ontology.queries import (
    fetch_node_type,
    fetch_participant_def,
    fetch_property_def,
    fetch_relationship_type,
    property_impact,
)
from octopus.modules.ontology.schemas import (
    MAX_CONSTRAINT_KEYS,
    MAX_ENDPOINT_TYPES,
    MAX_PARTICIPANT_DEFS,
    Appearance,
    CardinalityScope,
    Color,
    Constraints,
    Datatype,
    DeletedPropertyDefOut,
    Description,
    DisplaySlot,
    DuplicatePolicy,
    Icon,
    Label,
    MaxPer,
    OptionIn,
)
from octopus.platform.currencies import ISO_4217
from octopus.platform.errors import (
    ConfirmationRequired,
    NotFound,
    ValidationFailed,
    VersionConflict,
)

MAX_NODE_TYPES: Final = 100
MAX_RELATIONSHIP_TYPES: Final = 100
MAX_PROPERTY_DEFS: Final = MAX_PROPERTIES
MAX_OPTIONS: Final = 200
MAX_TEXT_LENGTH: Final = 20000
KEY_RE: Final = re.compile(r"^[a-z][a-z0-9_]{0,62}$")
# Audit field_keys mix property keys with these node-level names; reserve them so they stay
# unambiguous.
RESERVED_PROPERTY_KEYS: Final = frozenset(
    {"display_name", "lifecycle", "is_draft", "saved_as_draft", "aliases"}
)
_SELECTS: Final = ("single_select", "multi_select")
# Loosening orders (M1.4 decision 1): an edit may only move a rule rightwards. Each step admits
# every relationship the previous step admitted, so existing data stays valid.
SCOPE_LOOSENING_ORDER: Final[tuple[CardinalityScope, ...]] = (
    "global",
    "per_active_period",
    "per_context_node",
)
DUPLICATE_POLICY_LOOSENING_ORDER: Final[tuple[DuplicatePolicy, ...]] = (
    "reject_overlapping",
    "flag_overlapping",
    "allow",
)


def to_jsonb(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"))


class CreateNodeType(Command):
    name: ClassVar[str] = "ontology.create_node_type"
    key: str | None = None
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


class UpdateNodeType(Command):
    """Only fields in ``model_fields_set`` change (so description/icon/color can be cleared)."""

    name: ClassVar[str] = "ontology.update_node_type"
    node_type_id: UUID
    expected_version: int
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
    appearance: Appearance | None = None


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
    default_value: PropertyInput | None = None
    is_temporal: bool = False  # create only; changing it later is an M1.9 migration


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
    constraints: Constraints | None = None
    default_value: PropertyInput | None = None


class DeletePropertyDef(Command):
    """Permanent delete of a property and every value of it (admin, manual only, never staged).
    Requires the impact preview's fingerprint."""

    name: ClassVar[str] = "ontology.delete_property_def"
    node_type_id: UUID
    property_def_id: UUID
    expected_version: int
    confirm_fingerprint: str | None = None


class ReorderPropertyDefs(Command):
    name: ClassVar[str] = "ontology.reorder_property_defs"
    node_type_id: UUID
    property_ids: list[UUID]
    expected_version: int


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


_ALLOWED_CONSTRAINTS: Final[dict[str, frozenset[str]]] = {
    "short_text": frozenset({"max_length"}),
    "long_text": frozenset({"max_length"}),
    "number": frozenset({"min", "max", "step"}),
    "percentage": frozenset({"min", "max", "step"}),
    "money": frozenset({"min", "max", "currencies"}),
    "date": frozenset({"precisions"}),
}
MAX_CURRENCIES: Final = 20  # money allowlist size; empty or absent means any currency


def _constraint_error(detail: str, name: str | None = None) -> ValidationFailed:
    """422 invalid_constraint. ``name`` is only ever a known constraint key, never user input."""
    return ValidationFailed(
        detail,
        code="invalid_constraint",
        errors=[
            {
                "loc": ["body", "constraints", *([name] if name else [])],
                "code": "invalid_constraint",
                "msg": "Constraint is not valid.",
            }
        ],
    )


def validate_constraints(datatype: str, constraints: dict[str, Any]) -> dict[str, Any]:
    """Reject malformed constraints at definition time (the compiler fails open on them)."""
    allowed = _ALLOWED_CONSTRAINTS.get(datatype, frozenset[str]())
    if len(constraints) > MAX_CONSTRAINT_KEYS:
        raise ValidationFailed("Too many constraints", code="too_many_constraints")
    if set(constraints) - allowed:  # never echo the submitted name
        raise _constraint_error("Unknown constraint")
    out = dict(constraints)
    if "max_length" in constraints:
        n = constraints["max_length"]
        if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= MAX_TEXT_LENGTH:
            raise _constraint_error(
                f"max_length must be an integer from 1 to {MAX_TEXT_LENGTH}", "max_length"
            )
    bounds: dict[str, Decimal] = {}
    for name in ("min", "max", "step"):
        if name not in constraints:
            continue
        parsed = _decimal(constraints[name])
        if parsed is None:
            raise _constraint_error(f"{name} must be a canonical decimal string", name)
        if datatype == "percentage" and not 0 <= parsed <= 100:
            raise _constraint_error(f"{name} must be within 0 to 100", name)
        if name == "step" and parsed <= 0:
            raise _constraint_error("step must be greater than 0", name)
        bounds[name] = parsed
    if "min" in bounds and "max" in bounds and bounds["min"] > bounds["max"]:
        raise _constraint_error("min must not exceed max", "min")
    if "precisions" in constraints:
        raw = constraints["precisions"]
        items: list[Any] = list(cast("list[Any]", raw)) if isinstance(raw, list) else []
        if (
            not items
            or len(set(map(str, items))) != len(items)
            or not all(isinstance(p, str) and p in PRECISIONS for p in items)
        ):
            raise _constraint_error(
                "precisions must be a non-empty subset of day, month, quarter, year", "precisions"
            )
        out["precisions"] = [p for p in PRECISIONS if p in items]  # canonical order
    if "currencies" in constraints:
        raw = constraints["currencies"]
        codes: list[Any] = list(cast("list[Any]", raw)) if isinstance(raw, list) else [None]
        if (
            len(codes) > MAX_CURRENCIES
            or not all(isinstance(c, str) and c in ISO_4217 for c in codes)
            or len(set(codes)) != len(codes)
        ):
            raise _constraint_error(
                f"currencies must be at most {MAX_CURRENCIES} distinct ISO 4217 codes",
                "currencies",
            )
        if codes:
            out["currencies"] = sorted(cast("list[str]", codes))  # canonical order
        else:
            del out["currencies"]  # empty means any: stored as absent
    return out


def _effective_bound(datatype: str, constraints: dict[str, Any], name: str) -> Decimal | None:
    parsed = _decimal(constraints.get(name))
    if parsed is None and datatype == "percentage" and name in ("min", "max"):
        return Decimal(0) if name == "min" else Decimal(100)
    return parsed


def is_loosening(datatype: str, old: dict[str, Any], new: dict[str, Any]) -> bool:
    """True when every value valid under ``old`` stays valid under ``new``."""
    if datatype in DEFAULT_MAX_LENGTH:
        default = DEFAULT_MAX_LENGTH[datatype]
        before, after = old.get("max_length", default), new.get("max_length", default)
        return not (isinstance(before, int) and isinstance(after, int) and after < before)
    if datatype == "money":
        before, after = old.get("currencies"), new.get("currencies")
        if after and (not before or not set(before) <= set(after)):
            return False
    if datatype in ("number", "percentage", "money"):
        old_min, new_min = (_effective_bound(datatype, c, "min") for c in (old, new))
        if new_min is not None and (old_min is None or new_min > old_min):
            return False
        old_max, new_max = (_effective_bound(datatype, c, "max") for c in (old, new))
        if new_max is not None and (old_max is None or new_max < old_max):
            return False
        old_step, new_step = _decimal(old.get("step")), _decimal(new.get("step"))
        return new_step is None or (old_step is not None and old_step % new_step == 0)
    if datatype == "date":
        before = set(cast("list[str]", old.get("precisions") or PRECISIONS))
        return before <= set(cast("list[str]", new.get("precisions") or PRECISIONS))
    return True


def _default_error() -> ValidationFailed:
    return ValidationFailed(
        "Default value does not conform to the property definition",
        code="invalid_default",
        errors=[
            {
                "loc": ["body", "default_value"],
                "code": "invalid_default",
                "msg": "Default value does not conform to the property definition.",
            }
        ],
    )


def _checked_default(spec: PropertyDefSpec, default: dict[str, Any] | None) -> str | None:
    """JSON to store for a default (canonical), or None for no default; 422 if it does not fit."""
    if default is None:
        return None
    try:
        return to_jsonb(normalize_default(spec, default))  # one parse: validates and normalizes
    except ValueError:
        raise _default_error() from None


def _set_sql(name: str) -> str:
    if name == "appearance":
        return "appearance = CAST(:appearance AS jsonb)"
    return f"{name} = :{name}"


def _appearance_json(appearance: Appearance | None) -> str | None:
    """Stored as JSON; null means the defaults (and resets a type to them)."""
    return appearance.model_dump_json() if appearance is not None else None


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


def _event_association() -> ValidationFailed:
    return ValidationFailed(
        "An association type cannot also be an event type.", code="event_association"
    )


def _check_kind(
    *, is_event: bool, is_milestone: bool, is_association: bool, is_person: bool = False
) -> None:
    """A type is at most one of association, event, milestone and person."""
    if is_person and (is_event or is_milestone or is_association):
        raise ValidationFailed(
            "The Person type cannot also be an event, milestone or association type.",
            code="person_kind",
        )
    if is_event and is_association:
        raise _event_association()
    if is_milestone and (is_event or is_association):
        raise ValidationFailed(
            "A milestone type cannot also be an event or association type.",
            code="milestone_kind",
        )


_BUILT_IN_KINDS: Final[dict[str, str]] = {
    "is_event": "Event",
    "is_milestone": "Milestone",
    "is_person": "Person",
}
# The Person type always has power / interest and notes (product owner, 2026-12-25).
_PERSON_LOCKED: Final[tuple[str, ...]] = ("has_power_interest", "has_notes")
# The built-in Person fields: (key, label, datatype). Title is shown under the name.
PERSON_FIELDS: Final[tuple[tuple[str, str, str], ...]] = (
    ("title", "Title", "short_text"),
    ("responsibilities", "Responsibilities", "text_list"),
    ("start_date", "Start date", "date"),
    ("profile", "Profile", "long_text"),
)
# Short-text fields that already hold a person's job title, reused as the Title.
TITLE_KEYS: Final[tuple[str, ...]] = ("title", "job_title", "role", "position", "function", "job")
# Event types always take notes and can be a relationship context (product owner, 2026-12-25).
_EVENT_LOCKED: Final[tuple[str, ...]] = ("has_notes", "is_context_capable")


async def _check_built_in_unique(
    session: AsyncSession, ws: UUID, flag: str, exclude: UUID | None = None
) -> None:
    """Event, Milestone and Person are built in: one (active) type each per workspace. Existing
    duplicates are left alone; only a new one is refused."""
    label = _BUILT_IN_KINDS[flag]
    article = "an" if label[0] in "AEIOU" else "a"
    found = (
        await session.execute(
            text(
                f"SELECT 1 FROM node_type WHERE workspace_id = :ws AND {flag} "  # noqa: S608
                "AND archived_at IS NULL AND (CAST(:ex AS uuid) IS NULL OR id <> :ex) LIMIT 1"
            ),
            {"ws": ws, "ex": exclude},
        )
    ).scalar_one_or_none()
    if found is not None:
        raise _field_error(
            flag,
            "built_in_type_exists",
            f"{label} is built in: this workspace already has {article} {label} type.",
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
    _check_kind(
        is_event=cmd.is_event,
        is_milestone=cmd.is_milestone,
        is_association=cmd.is_association,
        is_person=cmd.is_person,
    )
    for flag in _BUILT_IN_KINDS:
        if getattr(cmd, flag):
            await _check_built_in_unique(session, ws, flag)
    key = (
        _explicit_key(cmd.key, keys, "node type")
        if cmd.key is not None
        else derive_key(cmd.label, keys, "type")
    )
    type_id = uuid4()
    await session.execute(
        text(
            "INSERT INTO node_type (workspace_id, id, key, label, description, icon, color, "
            "is_association, is_context_capable, has_power_interest, is_event, is_milestone, "
            "is_person, has_notes, can_have_events, can_have_milestones, appearance, created_by, "
            "updated_by) VALUES (:ws, :id, :key, :label, :description, :icon, :color, "
            ":assoc, :ctx, :pi, :event, :milestone, :person, :notes, :can_events, :can_milestones, "
            "CAST(:appearance AS jsonb), :uid, :uid)"
        ),
        {
            "ws": ws,
            "id": type_id,
            "key": key,
            "label": cmd.label,
            "description": cmd.description,
            "icon": cmd.icon,
            "color": cmd.color,
            "assoc": cmd.is_association,
            "ctx": cmd.is_context_capable or cmd.is_event,
            "pi": cmd.has_power_interest or cmd.is_person,
            "event": cmd.is_event,
            "milestone": cmd.is_milestone,
            "person": cmd.is_person,
            "notes": cmd.has_notes or cmd.is_event or cmd.is_person,
            "can_events": cmd.can_have_events,
            "can_milestones": cmd.can_have_milestones,
            "appearance": _appearance_json(cmd.appearance),
            "uid": ctx.user_id,
        },
    )
    fields = ["key", "label"] + [
        f for f in ("description", "icon", "color", "appearance") if getattr(cmd, f) is not None
    ]
    fields += [
        f
        for f in (
            "is_association",
            "is_context_capable",
            "has_power_interest",
            "is_event",
            "is_milestone",
            "is_person",
            "has_notes",
        )
        if getattr(cmd, f)
    ]
    fields += [f for f in ("can_have_events", "can_have_milestones") if not getattr(cmd, f)]
    if cmd.is_event or cmd.is_milestone:
        # An event's or milestone's name is its subject; the details go in a built-in Description.
        await session.execute(
            text(
                "INSERT INTO property_def (workspace_id, node_type_id, key, label, datatype, "
                "display_order, created_by, updated_by) "
                "VALUES (:ws, :nt, 'description', 'Description', 'long_text', 0, :uid, :uid)"
            ),
            {"ws": ws, "nt": type_id, "uid": ctx.user_id},
        )
        fields.append("properties")
    if cmd.is_person:
        await add_person_fields(session, ws, type_id, ctx.user_id)
        fields += ["properties", "secondary_display_property_id"]
    return CommandResult(
        value=await fetch_node_type(session, ws, type_id), target_ids=[type_id], field_keys=fields
    )


async def add_person_fields(session: AsyncSession, ws: UUID, type_id: UUID, user_id: UUID) -> None:
    """Add the built-in Person fields a type lacks (by key) and show the Title under the name when
    no other attribute is shown there. A short-text job title or role field already on the type
    is reused as the Title."""
    title = (
        await session.execute(
            text(
                "SELECT id FROM property_def WHERE workspace_id = :ws AND node_type_id = :nt "
                "AND datatype = 'short_text' AND key = ANY(:keys) "
                "ORDER BY array_position(CAST(:keys AS text[]), key) LIMIT 1"
            ),
            {"ws": ws, "nt": type_id, "keys": list(TITLE_KEYS)},
        )
    ).scalar_one_or_none()
    count = (
        await session.execute(
            text(
                "SELECT count(*) FROM property_def WHERE workspace_id = :ws AND node_type_id = :nt"
            ),
            {"ws": ws, "nt": type_id},
        )
    ).scalar_one()
    for order, (key, label, datatype) in enumerate(PERSON_FIELDS, start=1):
        if key == "title" and title is not None:
            continue
        await session.execute(
            text(
                "INSERT INTO property_def (workspace_id, node_type_id, key, label, datatype, "
                "display_order, created_by, updated_by) "
                "SELECT :ws, :nt, :key, :label, :dt, :order, :uid, :uid WHERE NOT EXISTS ("
                "SELECT 1 FROM property_def WHERE workspace_id = :ws AND node_type_id = :nt "
                "AND key = :key)"
            ),
            {
                "ws": ws,
                "nt": type_id,
                "key": key,
                "label": label,
                "dt": datatype,
                "order": count + order,
                "uid": user_id,
            },
        )
    await session.execute(
        text(
            "UPDATE node_type SET secondary_display_property_id = coalesce(CAST(:title AS uuid), "
            "(SELECT id FROM property_def WHERE workspace_id = :ws AND node_type_id = :nt "
            "AND key = 'title' AND datatype = 'short_text')) "
            "WHERE workspace_id = :ws AND id = :nt AND secondary_display_property_id IS NULL"
        ),
        {"ws": ws, "nt": type_id, "title": title},
    )


async def handle_update_node_type(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateNodeType
) -> CommandResult:
    ws = _ws(ctx)
    await _bump_revision(session, ws)
    row = await _node_type_row(session, ws, cmd.node_type_id, cmd.expected_version)
    changed = [
        f
        for f in (
            "label",
            "description",
            "icon",
            "color",
            "primary_display_property_id",
            "secondary_display_property_id",
            "is_association",
            "is_context_capable",
            "has_power_interest",
            "is_event",
            "is_milestone",
            "is_person",
            "has_notes",
            "can_have_events",
            "can_have_milestones",
            "appearance",
        )
        if f in cmd.model_fields_set
    ]
    if not changed:
        raise ValidationFailed("At least one field is required")
    for f in (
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
    ):
        if f in changed and getattr(cmd, f) is None:
            raise ValidationFailed(f"{f} cannot be cleared")

    def flag(name: str) -> bool:
        # Clearing a flag was refused above, so a changed one is a bool.
        return bool(getattr(cmd, name) if name in changed else row[name])

    _check_kind(
        is_event=flag("is_event"),
        is_milestone=flag("is_milestone"),
        is_association=flag("is_association"),
        is_person=flag("is_person"),
    )
    for kind in _BUILT_IN_KINDS:
        if kind in changed and getattr(cmd, kind) and not row[kind]:
            await _check_built_in_unique(session, ws, kind, exclude=cmd.node_type_id)
    if flag("is_event"):
        for locked in _EVENT_LOCKED:
            if not flag(locked):
                raise _field_error(
                    locked, "event_flag_locked", "Event types always take notes and act as context."
                )
    becomes_person = "is_person" in changed and bool(cmd.is_person) and not row["is_person"]
    if flag("is_person"):
        for locked in _PERSON_LOCKED:
            # Becoming the Person type turns them on; afterwards they can't be turned off.
            if not flag(locked) and (locked in changed or not becomes_person):
                raise _field_error(
                    locked,
                    "person_flag_locked",
                    "The Person type always has power / interest and notes.",
                )
    if "is_context_capable" in changed and row["is_context_capable"] and not cmd.is_context_capable:
        await _check_context_type_unused(session, ws, cmd.node_type_id)
    if "is_association" in changed and row["is_association"] and not cmd.is_association:
        await _check_no_participants(session, ws, cmd.node_type_id)
    if "secondary_display_property_id" in changed and cmd.secondary_display_property_id is not None:
        try:
            await fetch_property_def(
                session, ws, cmd.node_type_id, cmd.secondary_display_property_id
            )
        except NotFound:
            raise ValidationFailed(
                "Choose an attribute defined on this node type.",
                code="invalid_secondary_display_property",
            ) from None
    if "primary_display_property_id" in changed and cmd.primary_display_property_id is not None:
        try:
            primary = await fetch_property_def(
                session, ws, cmd.node_type_id, cmd.primary_display_property_id
            )
        except NotFound:
            primary = None
        if primary is None or primary.datatype != "short_text":
            raise _field_error(
                "primary_display_property_id",
                "invalid_primary_display_property",
                "Display 1 must be a short text field of this node type.",
            )
    sets = ", ".join(_set_sql(f) for f in changed)
    await session.execute(
        text(
            f"UPDATE node_type SET {sets}, version = version + 1, "  # noqa: S608 - fixed names
            "updated_at = now(), updated_by = :uid WHERE workspace_id = :ws AND id = :id"
        ),
        {
            **{f: getattr(cmd, f) for f in changed if f != "appearance"},
            **({"appearance": _appearance_json(cmd.appearance)} if "appearance" in changed else {}),
            "uid": ctx.user_id,
            "ws": ws,
            "id": cmd.node_type_id,
        },
    )
    if becomes_person:
        await session.execute(
            text(
                "UPDATE node_type SET has_power_interest = true, has_notes = true "
                "WHERE workspace_id = :ws AND id = :id"
            ),
            {"ws": ws, "id": cmd.node_type_id},
        )
        await add_person_fields(session, ws, cmd.node_type_id, ctx.user_id)
        changed += [f for f in (*_PERSON_LOCKED, "properties") if f not in changed]
    synced: list[UUID] = []
    if "primary_display_property_id" in changed and cmd.primary_display_property_id is not None:
        # Imported here: graph.commands imports the ontology package.
        from octopus.modules.graph.commands import sync_primary_display

        synced = await sync_primary_display(session, ctx, cmd.node_type_id)
        if synced:
            changed.append("display_name")
    return CommandResult(
        value=await fetch_node_type(session, ws, cmd.node_type_id),
        target_ids=[cmd.node_type_id, *synced],
        field_keys=changed,
    )


async def _check_context_type_unused(session: AsyncSession, ws: UUID, node_type_id: UUID) -> None:
    """A type listed as a context type (archived relationship types included: restoring them must
    not resurrect a dangling rule) cannot stop being context-capable."""
    users = list(
        (
            await session.execute(
                text(
                    "SELECT id FROM relationship_type WHERE workspace_id = :ws "
                    "AND :nt = ANY(context_types) ORDER BY id"
                ),
                {"ws": ws, "nt": node_type_id},
            )
        ).scalars()
    )
    if users:
        raise ValidationFailed(
            "Relationship types use this node type as a context type",
            code="context_type_in_use",
            errors=[
                {
                    "loc": ["body", "is_context_capable"],
                    "code": "context_type_in_use",
                    "msg": "Relationship types use this node type as a context type.",
                }
            ],
            conflicting_ids=[str(i) for i in users],
        )


async def _check_no_participants(session: AsyncSession, ws: UUID, node_type_id: UUID) -> None:
    """An association type with participant roles cannot stop being an association: its roles
    would dangle (removing a role is a deferred M1.9 migration)."""
    ids = list(
        (
            await session.execute(
                text(
                    "SELECT id FROM association_participant_def WHERE workspace_id = :ws "
                    "AND node_type_id = :nt ORDER BY created_at, id"
                ),
                {"ws": ws, "nt": node_type_id},
            )
        ).scalars()
    )
    if ids:
        raise _field_error(
            "is_association",
            "association_has_participants",
            "This association type has participant roles.",
            conflicting_ids=[str(i) for i in ids],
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
    prop_id = uuid4()
    default_json = _checked_default(
        PropertyDefSpec.model_validate(
            {
                "id": prop_id,
                "key": "default",
                "label": cmd.label,
                "datatype": cmd.datatype,
                "options": options or [],
                "constraints": constraints,
            }
        ),
        None if cmd.default_value is None else cmd.default_value.model_dump(),
    )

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
    await session.execute(
        text(
            "INSERT INTO property_def (workspace_id, id, node_type_id, key, label, description, "
            "datatype, required_for_complete, options, constraints, is_personal_data, "
            "display_order, default_value, is_temporal, created_by, "
            "updated_by) "
            "VALUES (:ws, :id, :nt, :key, :label, :description, :datatype, :req, "
            "CAST(:options AS jsonb), CAST(:constraints AS jsonb), :pd, :ord, "
            "CAST(:default AS jsonb), :temporal, :uid, :uid)"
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
            "default": default_json,
            "temporal": cmd.is_temporal,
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
    if default_json is not None:
        fields.append("default_value")
    if cmd.is_temporal:
        fields.append("is_temporal")
    if cmd.required_for_complete:
        await _recompute_drafts(session, ws, cmd.node_type_id)
    return CommandResult(
        value=await fetch_property_def(session, ws, cmd.node_type_id, prop_id),
        target_ids=[cmd.node_type_id, prop_id],
        field_keys=fields,
    )


async def _recompute_drafts(session: AsyncSession, ws: UUID, node_type_id: UUID) -> None:
    """is_draft = saved_as_draft OR some required property has no active value row.

    Unknown is not an answer. Recomputed both ways: a node that was a draft only because it was
    incomplete returns to active when the requirement is loosened, while one its author saved as
    a draft (``saved_as_draft``, M1.2 decision 1) stays a draft until it is saved active.
    """
    required = sorted((await build_compiled(session, ws, node_type_id)).required_keys)
    await session.execute(
        text(
            "UPDATE node n SET is_draft = n.saved_as_draft "
            "OR (cardinality(CAST(:keys AS text[])) > ("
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
    fs = cmd.model_fields_set
    scalar = [
        f
        for f in (
            "label",
            "description",
            "required_for_complete",
            "is_personal_data",
            "display_order",
        )
        if f in fs
    ]
    for f in ("label", "required_for_complete", "is_personal_data"):
        if f in scalar and getattr(cmd, f) is None:
            raise ValidationFailed(f"{f} cannot be null")
    touches_options = bool(cmd.add_options or cmd.deprecate_option_keys)
    if not scalar and not touches_options and "constraints" not in fs and "default_value" not in fs:
        raise ValidationFailed("At least one field is required")

    params: dict[str, Any] = {f: getattr(cmd, f) for f in scalar}
    sets = [_set_sql(f) for f in scalar]
    changed = list(scalar)
    stored: list[dict[str, Any]] = list(row["options"] or [])
    options: list[dict[str, Any]] = [dict(o) for o in stored]
    if touches_options:
        if row["datatype"] not in _SELECTS:
            raise ValidationFailed("Options can only be changed on select properties")
        options += _build_options(cmd.add_options, options)
        if len(options) > MAX_OPTIONS:
            raise ValidationFailed(f"A select can have at most {MAX_OPTIONS} options")
        by_key = {o["key"]: o for o in options}
        for key in cmd.deprecate_option_keys:
            if key not in by_key:
                raise ValidationFailed("Unknown option key")
            by_key[key]["deprecated"] = True
        params["options"] = to_jsonb(options)
        sets.append("options = CAST(:options AS jsonb)")
        if cmd.add_options:
            changed.append("add_options")
        if cmd.deprecate_option_keys:
            changed.append("deprecate_option_keys")
    constraints: dict[str, Any] = dict(row["constraints"] or {})
    if "constraints" in fs:
        wanted = validate_constraints(row["datatype"], cmd.constraints or {})
        if not is_loosening(row["datatype"], constraints, wanted):
            raise _constraint_error("Constraints on an existing property can only be loosened")
        constraints = wanted
        params["constraints"] = to_jsonb(constraints)
        sets.append("constraints = CAST(:constraints AS jsonb)")
        changed.append("constraints")
    default: dict[str, Any] | None = row["default_value"]
    if "default_value" in fs:
        default = None if cmd.default_value is None else cmd.default_value.model_dump()
    if "default_value" in fs or touches_options or "constraints" in fs:
        # A default must still fit after options are deprecated (it is never "unchanged").
        params["default_value"] = _checked_default(
            PropertyDefSpec.model_validate(
                {
                    "id": row["id"],
                    "key": row["key"],
                    "label": row["label"],
                    "datatype": row["datatype"],
                    "options": options,
                    "constraints": constraints,
                }
            ),
            default,
        )
        sets.append("default_value = CAST(:default_value AS jsonb)")
        if "default_value" in fs:
            changed.append("default_value")
    await session.execute(
        text(
            f"UPDATE property_def SET {', '.join(sets)}, version = version + 1, "  # noqa: S608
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


async def handle_delete_property_def(
    session: AsyncSession, ctx: WorkspaceContext, cmd: DeletePropertyDef
) -> CommandResult:
    """Delete a property definition and all its value rows (history included), in one
    transaction, through ``octopus_delete_property_def`` (the app role has no DELETE grant).

    The revision bump takes the workspace row lock that graph writes share-lock, so no value is
    written between the fingerprint check and the delete. A type's secondary label that points
    at the property is cleared (a display setting, not data; field key
    ``secondary_display_property_id``). Drafts are recomputed when the property was required.
    Audit: the type and property IDs and the property key; never a value.
    """
    ws = _ws(ctx)
    await _bump_revision(session, ws)
    row = await _locked_row(
        session,
        "property_def",
        "workspace_id = :ws AND node_type_id = :nt AND id = :id",
        {"ws": ws, "nt": cmd.node_type_id, "id": cmd.property_def_id},
        cmd.expected_version,
    )
    if cmd.confirm_fingerprint is None:
        raise ConfirmationRequired(
            "Review the impact preview before deleting", code="preview_required"
        )
    impact = await property_impact(session, ws, cmd.node_type_id, cmd.property_def_id)
    if not hmac.compare_digest(impact.fingerprint, cmd.confirm_fingerprint):
        raise ConfirmationRequired("The property changed since the preview", code="preview_stale")
    fields = [str(row["key"])]
    for slot in ("primary_display_property_id", "secondary_display_property_id"):
        cleared = (
            await session.execute(
                text(
                    f"UPDATE node_type SET {slot} = NULL, "  # noqa: S608 - fixed names
                    "version = version + 1, updated_at = now(), updated_by = :uid "
                    f"WHERE workspace_id = :ws AND id = :nt AND {slot} = :id RETURNING id"
                ),
                {"uid": ctx.user_id, "ws": ws, "nt": cmd.node_type_id, "id": cmd.property_def_id},
            )
        ).scalar_one_or_none()
        if cleared is not None:
            fields.append(slot)
    deleted: int = (
        await session.execute(
            text("SELECT octopus_delete_property_def(:nt, :id)"),
            {"nt": cmd.node_type_id, "id": cmd.property_def_id},
        )
    ).scalar_one()
    if deleted < 0:
        raise NotFound()
    if row["required_for_complete"]:
        await _recompute_drafts(session, ws, cmd.node_type_id)
    return CommandResult(
        value=DeletedPropertyDefOut(
            node_type_id=cmd.node_type_id,
            property_id=cmd.property_def_id,
            deleted_value_count=deleted,
        ),
        target_ids=[cmd.node_type_id, cmd.property_def_id],
        field_keys=fields,
    )


async def handle_reorder_property_defs(
    session: AsyncSession, ctx: WorkspaceContext, cmd: ReorderPropertyDefs
) -> CommandResult:
    """Set ``display_order`` of every active property of a type at once (0, 1, 2, ...).

    ``expected_version`` is the node type's version (bumped here). The list must name every
    active (not deprecated) property exactly once; otherwise 422 ``invalid_property_order``.
    Only properties whose position changes get a new version. Audit field key: display_order.
    """
    ws = _ws(ctx)
    await _bump_revision(session, ws)
    await _node_type_row(session, ws, cmd.node_type_id, cmd.expected_version)
    current = (
        (
            await session.execute(
                text(
                    "SELECT id, display_order FROM property_def WHERE workspace_id = :ws "
                    "AND node_type_id = :nt AND deprecated_at IS NULL ORDER BY id FOR UPDATE"
                ),
                {"ws": ws, "nt": cmd.node_type_id},
            )
        )
        .mappings()
        .all()
    )
    by_id = {r["id"]: r["display_order"] for r in current}
    if len(set(cmd.property_ids)) != len(cmd.property_ids) or set(cmd.property_ids) != set(by_id):
        raise ValidationFailed(
            "List every property of the type exactly once", code="invalid_property_order"
        )
    moved = [(pid, i) for i, pid in enumerate(cmd.property_ids) if by_id[pid] != i]
    for pid, order in moved:
        await session.execute(
            text(
                "UPDATE property_def SET display_order = :ord, version = version + 1, "
                "updated_at = now(), updated_by = :uid "
                "WHERE workspace_id = :ws AND node_type_id = :nt AND id = :id"
            ),
            {"ord": order, "uid": ctx.user_id, "ws": ws, "nt": cmd.node_type_id, "id": pid},
        )
    await session.execute(
        text(
            "UPDATE node_type SET version = version + 1, updated_at = now(), updated_by = :uid "
            "WHERE workspace_id = :ws AND id = :id"
        ),
        {"uid": ctx.user_id, "ws": ws, "id": cmd.node_type_id},
    )
    return CommandResult(
        value=await fetch_node_type(session, ws, cmd.node_type_id),
        target_ids=[cmd.node_type_id, *(pid for pid, _ in moved)],
        field_keys=["display_order"],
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
    is_acyclic: bool = False
    is_ownership: bool = False
    context_type_ids: list[UUID] | None = Field(
        default=None, min_length=1, max_length=MAX_ENDPOINT_TYPES
    )
    max_per_source: MaxPer | None = None
    max_per_target: MaxPer | None = None
    cardinality_scope: CardinalityScope = "global"
    duplicate_policy: DuplicatePolicy = "flag_overlapping"


class UpdateRelationshipType(Command):
    """Loosening only. Only fields in ``model_fields_set`` change; endpoints can be added or
    opened to any node type, never removed, and symmetry cannot be toggled. Context types can
    be added; ``max_per_*`` can be raised or cleared (``null`` = unbounded); scope and duplicate
    policy only move along their loosening orders."""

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
    add_context_type_ids: list[UUID] = Field(
        default_factory=lambda: list[UUID](), max_length=MAX_ENDPOINT_TYPES
    )
    max_per_source: MaxPer | None = None
    max_per_target: MaxPer | None = None
    cardinality_scope: CardinalityScope | None = None
    duplicate_policy: DuplicatePolicy | None = None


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


def _field_error(
    field: str, code: str, msg: str, index: int | None = None, **extra: Any
) -> ValidationFailed:
    loc: list[str | int] = ["body", field] + ([] if index is None else [index])
    return ValidationFailed(
        msg, code=code, errors=[{"loc": loc, "code": code, "msg": msg}], **extra
    )


async def _check_context_types(
    session: AsyncSession, ws: UUID, ids: list[UUID], field: str
) -> None:
    """Like ``_check_endpoint_types`` (404 for foreign or missing, ``node_type_archived``), and
    each type must be context-capable (422 ``context_type_not_capable`` at its index)."""
    await _check_endpoint_types(session, ws, ids)
    if not ids:
        return
    capable = set(
        (
            await session.execute(
                text(
                    "SELECT id FROM node_type WHERE workspace_id = :ws AND id = ANY(:ids) "
                    "AND is_context_capable"
                ),
                {"ws": ws, "ids": ids},
            )
        ).scalars()
    )
    for i, type_id in enumerate(ids):
        if type_id not in capable:
            raise _field_error(
                field,
                "context_type_not_capable",
                "Context types must be context-capable node types.",
                i,
            )


def _check_rule_shape(
    symmetric: bool,
    context_types: list[UUID] | None,
    scope: str,
    max_per_source: int | None,
    max_per_target: int | None,
) -> None:
    """The DB CHECKs, reported as field errors before the write."""
    if scope == "per_context_node" and context_types is None:
        raise _field_error(
            "cardinality_scope",
            "scope_requires_context",
            "Counting per context node needs context types.",
        )
    if symmetric:
        maxes = (("max_per_source", max_per_source), ("max_per_target", max_per_target))
        for field, value in maxes:
            if value is not None:
                raise _field_error(
                    field,
                    "cardinality_not_supported_for_symmetric",
                    "Symmetric relationship types cannot have a maximum count.",
                )


def _tightening(field: str) -> ValidationFailed:
    return _field_error(
        field,
        "tightening_requires_migration",
        "Narrowing this rule needs a migration, which is not available yet.",
    )


def _max_loosens(current: int | None, wanted: int | None) -> bool:
    return wanted is None or (current is not None and wanted >= current)


def _order_loosens(order: tuple[str, ...], current: str, wanted: str) -> bool:
    return order.index(wanted) >= order.index(current)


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
    if cmd.is_acyclic and cmd.is_symmetric:
        # Also checked by the API schema; repeated here for every other caller (templates, import).
        raise ValidationFailed(
            "A symmetric relationship type cannot forbid cycles.", code="acyclic_symmetric"
        )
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
    context = None if cmd.context_type_ids is None else _dedupe(cmd.context_type_ids)
    _check_rule_shape(
        cmd.is_symmetric, context, cmd.cardinality_scope, cmd.max_per_source, cmd.max_per_target
    )
    if context is not None:
        # Indexes refer to the submitted list; de-duplication keeps first occurrences in order.
        await _check_context_types(session, ws, cmd.context_type_ids or [], "context_type_ids")
    type_id = uuid4()
    await session.execute(
        text(
            "INSERT INTO relationship_type (workspace_id, id, key, label, description, color, "
            "forward_label, inverse_label, is_symmetric, source_types, target_types, "
            "allow_self_loop, is_acyclic, is_ownership, context_types, max_per_source, "
            "max_per_target, cardinality_scope, duplicate_policy, created_by, updated_by) "
            "VALUES (:ws, :id, :key, :label, :description, :color, :fwd, :inv, :sym, "
            "CAST(:src AS uuid[]), CAST(:tgt AS uuid[]), :loop, :acyclic, :ownership, "
            "CAST(:ctx_types AS uuid[]), :max_src, :max_tgt, :scope, :dup, :uid, :uid)"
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
            "acyclic": cmd.is_acyclic,
            "ownership": cmd.is_ownership,
            "ctx_types": context,
            "max_src": cmd.max_per_source,
            "max_tgt": cmd.max_per_target,
            "scope": cmd.cardinality_scope,
            "dup": cmd.duplicate_policy,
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
    if cmd.is_acyclic:
        fields.append("is_acyclic")
    if cmd.is_ownership:
        fields.append("is_ownership")
    if context is not None:
        fields.append("context_types")
    fields += [f for f in ("max_per_source", "max_per_target") if getattr(cmd, f) is not None]
    if cmd.cardinality_scope != "global":
        fields.append("cardinality_scope")
    if cmd.duplicate_policy != "flag_overlapping":
        fields.append("duplicate_policy")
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
        f
        for f in (
            "label",
            "description",
            "color",
            "forward_label",
            "inverse_label",
        )
        if f in fs
    ]
    rules = [
        f
        for f in ("max_per_source", "max_per_target", "cardinality_scope", "duplicate_policy")
        if f in fs
    ]
    touches_ends = bool(
        cmd.add_source_type_ids or cmd.add_target_type_ids or cmd.source_any or cmd.target_any
    )
    if not simple and not rules and not touches_ends and not cmd.add_context_type_ids:
        raise ValidationFailed("At least one field is required")
    for f in (
        "label",
        "forward_label",
        "inverse_label",
        "cardinality_scope",
        "duplicate_policy",
    ):
        if f in fs and getattr(cmd, f) is None:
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

    # A max on a symmetric type is unsupported whatever its direction; say so before the
    # loosening check would call it "tightening".
    if symmetric:
        _check_rule_shape(
            True, row["context_types"], "global", cmd.max_per_source, cmd.max_per_target
        )
    # Rule fields (M1.4 decision 1): loosening only, compared in the fixed orders.
    for f in rules:
        wanted, current = getattr(cmd, f), row[f]
        if wanted == current:
            continue
        if f in ("max_per_source", "max_per_target"):
            ok = _max_loosens(current, wanted)
        elif f == "cardinality_scope":
            ok = _order_loosens(SCOPE_LOOSENING_ORDER, current, wanted)
        else:
            ok = _order_loosens(DUPLICATE_POLICY_LOOSENING_ORDER, current, wanted)
        if not ok:
            raise _tightening(f)
        values[f] = wanted
    add_ctx = _dedupe(cmd.add_context_type_ids)
    await _check_context_types(session, ws, cmd.add_context_type_ids, "add_context_type_ids")
    context: list[UUID] | None = row["context_types"]
    ctx_changed = False
    if add_ctx:
        merged = _dedupe(list(context or []) + add_ctx)
        ctx_changed = context is None or len(merged) != len(context)
        if len(merged) > MAX_ENDPOINT_TYPES:
            raise ValidationFailed(
                f"A relationship type can have at most {MAX_ENDPOINT_TYPES} context types"
            )
        context = merged
    _check_rule_shape(
        symmetric,
        context,
        values.get("cardinality_scope", row["cardinality_scope"]),
        values.get("max_per_source", row["max_per_source"]),
        values.get("max_per_target", row["max_per_target"]),
    )
    changed = list(values)

    add_src, add_tgt = _dedupe(cmd.add_source_type_ids), _dedupe(cmd.add_target_type_ids)
    if symmetric and (set(add_src) != set(add_tgt) or cmd.source_any != cmd.target_any):
        raise ValidationFailed("Symmetric types need identical source and target types")
    await _check_endpoint_types(session, ws, add_src + add_tgt)
    src, src_changed = _loosen(row["source_types"], add_src, cmd.source_any)
    tgt, tgt_changed = _loosen(row["target_types"], add_tgt, cmd.target_any)
    if symmetric:
        tgt = src
    if not values and not (src_changed or tgt_changed or ctx_changed):
        return CommandResult(
            value=await fetch_relationship_type(session, ws, cmd.relationship_type_id),
            target_ids=[cmd.relationship_type_id],
            audit=False,
        )
    sets = [_set_sql(f) for f in values]
    params: dict[str, Any] = dict(values)
    if src_changed or tgt_changed:
        sets += ["source_types = CAST(:src AS uuid[])", "target_types = CAST(:tgt AS uuid[])"]
        params |= {"src": src, "tgt": tgt}
        changed += [
            f for f, did in (("source_types", src_changed), ("target_types", tgt_changed)) if did
        ]
    if ctx_changed:
        sets.append("context_types = CAST(:ctx_types AS uuid[])")
        params["ctx_types"] = context
        changed.append("context_types")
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


# --- Association participants (plan M1.4 decision 10) ---------------------------------------


class AddParticipantDef(Command):
    name: ClassVar[str] = "ontology.add_participant_def"
    node_type_id: UUID
    role_key: str
    label: Label
    relationship_type_id: UUID
    required: bool = True
    display_slot: DisplaySlot | None = None


class UpdateParticipantDef(Command):
    """Only fields in ``model_fields_set`` change; ``display_slot=None`` clears the slot. The role
    key and the relationship type are immutable (changing them is a deferred M1.9 migration)."""

    name: ClassVar[str] = "ontology.update_participant_def"
    node_type_id: UUID
    participant_id: UUID
    expected_version: int
    label: Label | None = None
    required: bool | None = None
    display_slot: DisplaySlot | None = None


async def _participant_defs(session: AsyncSession, ws: UUID, node_type_id: UUID) -> list[Any]:
    return list(
        (
            await session.execute(
                text(
                    "SELECT id, role_key, relationship_type_id, display_slot "
                    "FROM association_participant_def WHERE workspace_id = :ws "
                    "AND node_type_id = :nt"
                ),
                {"ws": ws, "nt": node_type_id},
            )
        )
        .mappings()
        .all()
    )


def _slot_taken() -> ValidationFailed:
    return _field_error(
        "display_slot", "display_slot_taken", "Another role already uses this collapsed-edge end."
    )


async def handle_add_participant_def(
    session: AsyncSession, ctx: WorkspaceContext, cmd: AddParticipantDef
) -> CommandResult:
    ws = _ws(ctx)
    await _bump_revision(session, ws)
    nt = (
        (
            await session.execute(
                text(
                    "SELECT is_association, archived_at FROM node_type "
                    "WHERE workspace_id = :ws AND id = :id FOR UPDATE"
                ),
                {"ws": ws, "id": cmd.node_type_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if nt is None:
        raise NotFound()
    rt = (
        (
            await session.execute(
                text(
                    "SELECT is_symmetric, source_types, archived_at FROM relationship_type "
                    "WHERE workspace_id = :ws AND id = :id FOR SHARE"
                ),
                {"ws": ws, "id": cmd.relationship_type_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if rt is None:
        raise NotFound()
    if not nt["is_association"]:
        raise ValidationFailed(
            "Only association node types have participant roles",
            code="not_an_association",
            errors=[
                {
                    "loc": ["path", "node_type_id"],
                    "code": "not_an_association",
                    "msg": "This node type is not an association.",
                }
            ],
        )
    if nt["archived_at"] is not None:
        raise ValidationFailed("Node type is archived", code="node_type_archived")
    if rt["archived_at"] is not None:
        raise _field_error(
            "relationship_type_id",
            "relationship_type_archived",
            "This relationship type is archived.",
        )
    if rt["is_symmetric"]:
        raise _field_error(
            "relationship_type_id",
            "participant_type_symmetric",
            "A participant role needs a directed (not symmetric) relationship type.",
        )
    if rt["source_types"] is not None and cmd.node_type_id not in rt["source_types"]:
        raise _field_error(
            "relationship_type_id",
            "participant_source_mismatch",
            "The relationship type's source must allow this association type.",
        )
    if not KEY_RE.fullmatch(cmd.role_key):
        raise _field_error("role_key", "invalid_key", "Invalid role key.")
    existing = await _participant_defs(session, ws, cmd.node_type_id)
    if len(existing) >= MAX_PARTICIPANT_DEFS:
        raise ValidationFailed(
            f"An association type can have at most {MAX_PARTICIPANT_DEFS} participant roles",
            code="too_many_participants",
        )
    if any(d["role_key"] == cmd.role_key for d in existing):
        raise _field_error("role_key", "duplicate_role_key", "This role key already exists.")
    if any(d["relationship_type_id"] == cmd.relationship_type_id for d in existing):
        raise _field_error(
            "relationship_type_id",
            "participant_type_in_use",
            "Another role of this type already uses this relationship type.",
        )
    if cmd.display_slot is not None and any(
        d["display_slot"] == cmd.display_slot for d in existing
    ):
        raise _slot_taken()
    def_id = uuid4()
    await session.execute(
        text(
            "INSERT INTO association_participant_def (workspace_id, id, node_type_id, role_key, "
            "label, relationship_type_id, required, display_slot, created_by, updated_by) "
            "VALUES (:ws, :id, :nt, :role, :label, :rt, :req, :slot, :uid, :uid)"
        ),
        {
            "ws": ws,
            "id": def_id,
            "nt": cmd.node_type_id,
            "role": cmd.role_key,
            "label": cmd.label,
            "rt": cmd.relationship_type_id,
            "req": cmd.required,
            "slot": cmd.display_slot,
            "uid": ctx.user_id,
        },
    )
    fields = ["role_key", "label", "relationship_type_id", "required"]
    if cmd.display_slot is not None:
        fields.append("display_slot")
    return CommandResult(
        value=await fetch_participant_def(session, ws, cmd.node_type_id, def_id),
        target_ids=[cmd.node_type_id, def_id],
        field_keys=fields,
    )


async def handle_update_participant_def(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateParticipantDef
) -> CommandResult:
    ws = _ws(ctx)
    await _bump_revision(session, ws)
    row = await _locked_row(
        session,
        "association_participant_def",
        "workspace_id = :ws AND node_type_id = :nt AND id = :id",
        {"ws": ws, "nt": cmd.node_type_id, "id": cmd.participant_id},
        cmd.expected_version,
    )
    fs = cmd.model_fields_set
    for f in ("label", "required"):
        if f in fs and getattr(cmd, f) is None:
            raise ValidationFailed(f"{f} cannot be cleared")
    values = {
        f: getattr(cmd, f)
        for f in ("label", "required", "display_slot")
        if f in fs and getattr(cmd, f) != row[f]
    }
    if values.get("display_slot") is not None and any(
        d["display_slot"] == values["display_slot"] and d["id"] != cmd.participant_id
        for d in await _participant_defs(session, ws, cmd.node_type_id)
    ):
        raise _slot_taken()
    if not values:
        return CommandResult(
            value=await fetch_participant_def(session, ws, cmd.node_type_id, cmd.participant_id),
            target_ids=[cmd.node_type_id, cmd.participant_id],
            audit=False,
        )
    sets = ", ".join(f"{f} = :{f}" for f in values)
    await session.execute(
        text(
            f"UPDATE association_participant_def SET {sets}, "  # noqa: S608 - fixed names
            "version = version + 1, updated_at = now(), updated_by = :uid "
            "WHERE workspace_id = :ws AND id = :id"
        ),
        {**values, "uid": ctx.user_id, "ws": ws, "id": cmd.participant_id},
    )
    return CommandResult(
        value=await fetch_participant_def(session, ws, cmd.node_type_id, cmd.participant_id),
        target_ids=[cmd.node_type_id, cmd.participant_id],
        field_keys=list(values),
    )
