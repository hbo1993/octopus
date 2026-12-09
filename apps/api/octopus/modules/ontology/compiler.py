"""Compile property definitions into a per-node-type validator (DATA_MODEL section 4).

The compiler is pure: it turns ``PropertyDefSpec`` rows into a ``CompiledType`` that validates
property inputs against the canonical encodings. Error entries carry a location and a stable
snake_case code only; submitted values are never echoed. ``get_compiled`` caches compilations
in-process by ``(workspace_id, ontology_revision, node_type_id)``.
"""

from __future__ import annotations

import re
from collections import OrderedDict
from collections.abc import Callable, Mapping, Sequence
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Final, Literal, cast
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.ontology.models import node_type, property_def
from octopus.platform.errors import NotFound, ValidationFailed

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
DEFAULT_MAX_LENGTH: Final = {"short_text": 500, "long_text": 20000}
MAX_URL_LENGTH: Final = 2048
CACHE_SIZE: Final = 256

_DECIMAL_RE: Final = re.compile(r"^-?\d+(\.\d+)?$")
_DATE_RE: Final = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_PRECISIONS: Final = ("day", "month", "quarter", "year")
_QUARTER_MONTHS: Final = (1, 4, 7, 10)


class OptionSpec(BaseModel):
    model_config = ConfigDict(frozen=True)
    key: str
    label: str
    order: int = 0
    deprecated: bool = False


class PropertyDefSpec(BaseModel):
    model_config = ConfigDict(frozen=True)
    id: UUID
    key: str
    label: str
    datatype: Datatype
    required_for_complete: bool = False
    options: list[OptionSpec] = Field(default_factory=lambda: list[OptionSpec]())
    constraints: dict[str, Any] = Field(default_factory=lambda: dict[str, Any]())
    deprecated_at: datetime | None = None


class ValueInput(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")
    state: Literal["value"]
    value: Any


class EmptyInput(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")
    state: Literal["empty"]


class NoneInput(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")
    state: Literal["none"]


PropertyInput = Annotated[ValueInput | EmptyInput | NoneInput, Field(discriminator="state")]
_INPUT_ADAPTER: Final[TypeAdapter[ValueInput | EmptyInput | NoneInput]] = TypeAdapter(PropertyInput)

# A checker returns an error code, or None when the value conforms.
Checker = Callable[[Any, Mapping[str, Any], "_Ctx"], str | None]


class _Ctx:
    """Option lookup and the unchanged existing value (lets a deprecated option pass)."""

    def __init__(self, options: Mapping[str, OptionSpec], existing: Any) -> None:
        self.options = options
        self.existing = existing


def _decimal(value: Any) -> tuple[Decimal | None, str | None]:
    if not isinstance(value, str):
        return None, "invalid_type"
    if not _DECIMAL_RE.fullmatch(value):
        return None, "invalid_format"
    return Decimal(value), None


def _check_text(datatype: str) -> Checker:
    def check(value: Any, constraints: Mapping[str, Any], _: _Ctx) -> str | None:
        if not isinstance(value, str):
            return "invalid_type"
        limit = constraints.get("max_length", DEFAULT_MAX_LENGTH[datatype])
        if isinstance(limit, int) and not isinstance(limit, bool) and len(value) > limit:
            return "too_long"
        return None

    return check


def _bound(constraints: Mapping[str, Any], name: str) -> Decimal | None:
    raw = constraints.get(name)
    return Decimal(raw) if isinstance(raw, str) and _DECIMAL_RE.fullmatch(raw) else None


def _check_number(value: Any, constraints: Mapping[str, Any], _: _Ctx) -> str | None:
    number, code = _decimal(value)
    if number is None:
        return code
    low, high = _bound(constraints, "min"), _bound(constraints, "max")
    if (low is not None and number < low) or (high is not None and number > high):
        return "out_of_range"
    return None


def _check_percentage(value: Any, constraints: Mapping[str, Any], ctx: _Ctx) -> str | None:
    number, code = _decimal(value)
    if number is None:
        return code
    if number < 0 or number > 100:
        return "out_of_range"
    return _check_number(value, constraints, ctx)


def _check_boolean(value: Any, _: Mapping[str, Any], __: _Ctx) -> str | None:
    return None if isinstance(value, bool) else "invalid_type"


def _check_date(value: Any, _: Mapping[str, Any], __: _Ctx) -> str | None:
    if not isinstance(value, dict):
        return "invalid_type"
    parts = {str(k): v for k, v in cast("dict[Any, Any]", value).items()}
    if set(parts) != {"date", "precision"}:
        return "invalid_date"
    raw, precision = parts["date"], parts["precision"]
    if not isinstance(raw, str) or not _DATE_RE.fullmatch(raw) or precision not in _PRECISIONS:
        return "invalid_date"
    try:
        parsed = date.fromisoformat(raw)
    except ValueError:
        return "invalid_date"
    if precision != "day" and parsed.day != 1:
        return "invalid_date"
    if precision == "quarter" and parsed.month not in _QUARTER_MONTHS:
        return "invalid_date"
    if precision == "year" and parsed.month != 1:
        return "invalid_date"
    return None


def _option_code(key: str, ctx: _Ctx, unchanged: bool) -> str | None:
    option = ctx.options.get(key)
    if option is None:
        return "unknown_option"
    if option.deprecated and not unchanged:
        return "deprecated_option"
    return None


def _check_single(value: Any, _: Mapping[str, Any], ctx: _Ctx) -> str | None:
    if not isinstance(value, str):
        return "invalid_type"
    return _option_code(value, ctx, unchanged=ctx.existing == value)


def _check_multi(value: Any, _: Mapping[str, Any], ctx: _Ctx) -> str | None:
    if not isinstance(value, list):
        return "invalid_type"
    keys: list[Any] = list(value)  # pyright: ignore[reportUnknownArgumentType]
    if not all(isinstance(k, str) for k in keys):
        return "invalid_type"
    if len(set(keys)) != len(keys):
        return "duplicate_option"
    prior: Any = ctx.existing
    previous: list[Any] = cast("list[Any]", prior) if isinstance(prior, list) else []
    codes = [_option_code(k, ctx, unchanged=k in previous) for k in keys]
    for wanted in ("unknown_option", "deprecated_option"):
        if wanted in codes:
            return wanted
    return None


def _check_url(value: Any, _: Mapping[str, Any], __: _Ctx) -> str | None:
    if not isinstance(value, str):
        return "invalid_type"
    if len(value) > MAX_URL_LENGTH:
        return "too_long"
    if value != value.strip() or any(c.isspace() or ord(c) < 32 for c in value):
        return "invalid_url"
    try:
        parts = urlsplit(value)
        host = parts.hostname
    except ValueError:
        return "invalid_url"
    if parts.scheme.lower() not in ("http", "https") or not host:
        return "invalid_url"
    return None


_CHECKERS: Final[dict[str, Checker]] = {
    "short_text": _check_text("short_text"),
    "long_text": _check_text("long_text"),
    "number": _check_number,
    "percentage": _check_percentage,
    "boolean": _check_boolean,
    "date": _check_date,
    "single_select": _check_single,
    "multi_select": _check_multi,
    "url": _check_url,
}

_MESSAGES: Final = {
    "unknown_property": "Property is not defined for this type.",
    "invalid_input": "Input must be an object with state value, empty or none.",
    "invalid_type": "Value has the wrong type.",
    "invalid_format": "Value is not in the canonical format.",
    "out_of_range": "Value is out of range.",
    "too_long": "Value is too long.",
    "invalid_date": "Date or precision is invalid.",
    "unknown_option": "Option does not exist.",
    "deprecated_option": "Option is deprecated and cannot be newly selected.",
    "duplicate_option": "Options must be distinct.",
    "invalid_url": "URL must be http or https.",
}


def _error(loc: list[str], code: str) -> dict[str, Any]:
    return {"loc": ["properties", *loc], "code": code, "msg": _MESSAGES.get(code, code)}


class CompiledType:
    def __init__(self, node_type_id: UUID, defs: Sequence[PropertyDefSpec]) -> None:
        self.node_type_id = node_type_id
        self._defs: dict[str, PropertyDefSpec] = {d.key: d for d in defs if d.deprecated_at is None}
        self._options: dict[str, dict[str, OptionSpec]] = {
            d.key: {o.key: o for o in d.options} for d in self._defs.values()
        }
        self.required_keys: frozenset[str] = frozenset(
            d.key for d in self._defs.values() if d.required_for_complete
        )

    @property
    def keys(self) -> frozenset[str]:
        return frozenset(self._defs)

    def validate_inputs(
        self,
        inputs: Mapping[str, Any],
        *,
        existing: Mapping[str, Any] | None = None,
    ) -> dict[str, ValueInput | EmptyInput | NoneInput | None]:
        """Validate inputs keyed by property key. ``None`` means clear to unknown.

        ``existing`` maps keys to their current JSON values; an unchanged deprecated option
        passes. Raises ValidationFailed with all errors (location and code, never values).
        """
        errors: list[dict[str, Any]] = []
        out: dict[str, ValueInput | EmptyInput | NoneInput | None] = {}
        for key, raw in inputs.items():
            spec = self._defs.get(key)
            if spec is None:
                errors.append(_error([key], "unknown_property"))
                continue
            if raw is None:
                out[key] = None
                continue
            try:
                parsed = _INPUT_ADAPTER.validate_python(raw)
            except ValidationError:
                errors.append(_error([key], "invalid_input"))
                continue
            out[key] = parsed
            if isinstance(parsed, ValueInput):
                ctx = _Ctx(self._options[key], (existing or {}).get(key))
                code = _CHECKERS[spec.datatype](parsed.value, spec.constraints, ctx)
                if code is not None:
                    errors.append(_error([key, "value"], code))
        if errors:
            raise ValidationFailed(errors=errors)
        return out

    def is_complete(self, active: Mapping[str, Any]) -> bool:
        """True when every required key has an active row with state value, empty or none.

        ``active`` maps property keys to their active value (an object with ``state`` or a
        dict with ``"state"``). A missing key is unknown, which does not count as an answer.
        """
        return all(key in active for key in self.required_keys)


def compile_validator(node_type_id: UUID, defs: Sequence[PropertyDefSpec]) -> CompiledType:
    return CompiledType(node_type_id, defs)


_cache: OrderedDict[tuple[UUID, int, UUID], CompiledType] = OrderedDict()


async def get_compiled(
    session: AsyncSession, workspace_id: UUID, node_type_id: UUID
) -> CompiledType:
    """Compiled validator for a node type, using the caller's RLS session."""
    revision = (
        await session.execute(
            text("SELECT ontology_revision FROM workspace WHERE id = :ws"), {"ws": workspace_id}
        )
    ).scalar_one_or_none()
    exists = (
        await session.execute(
            select(node_type.c.id).where(
                node_type.c.workspace_id == workspace_id, node_type.c.id == node_type_id
            )
        )
    ).first()
    if revision is None or exists is None:
        raise NotFound()
    cache_key = (workspace_id, int(revision), node_type_id)
    cached = _cache.get(cache_key)
    if cached is not None:
        _cache.move_to_end(cache_key)
        return cached
    rows = (
        (
            await session.execute(
                select(property_def)
                .where(
                    property_def.c.workspace_id == workspace_id,
                    property_def.c.node_type_id == node_type_id,
                    property_def.c.deprecated_at.is_(None),
                )
                .order_by(property_def.c.display_order.asc().nulls_last(), property_def.c.key)
            )
        )
        .mappings()
        .all()
    )
    defs = [
        PropertyDefSpec.model_validate(
            {
                "id": r["id"],
                "key": r["key"],
                "label": r["label"],
                "datatype": r["datatype"],
                "required_for_complete": r["required_for_complete"],
                "options": r["options"] or [],
                "constraints": r["constraints"] or {},
                "deprecated_at": r["deprecated_at"],
            }
        )
        for r in rows
    ]
    compiled = compile_validator(node_type_id, defs)
    _cache[cache_key] = compiled
    while len(_cache) > CACHE_SIZE:
        _cache.popitem(last=False)
    return compiled
