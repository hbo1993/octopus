"""Compile property definitions into a per-node-type validator (DATA_MODEL section 4).

The compiler is pure: it turns ``PropertyDefSpec`` rows into a ``CompiledType`` that validates
property inputs against the canonical encodings. Error entries carry a location and a stable
snake_case code only; submitted values are never echoed. ``get_compiled`` caches compilations
in-process by ``(workspace_id, ontology_revision, node_type_id)``.
"""

from __future__ import annotations

import re
from calendar import monthrange
from collections import OrderedDict
from collections.abc import Callable, Mapping, Sequence
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Final, Literal, cast
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    TypeAdapter,
    ValidationError,
    ValidationInfo,
    WithJsonSchema,
    create_model,
)
from pydantic_core import PydanticCustomError
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.ontology.models import node_type, property_def
from octopus.platform.currencies import ISO_4217, MINOR_UNITS
from octopus.platform.errors import NotFound, ValidationFailed, safe_loc_part
from octopus.platform.text import has_invalid_characters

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
DEFAULT_MAX_LENGTH: Final = {"short_text": 500, "long_text": 20000}
MAX_URL_LENGTH: Final = 2048
MAX_DECIMAL_LENGTH: Final = 40
CACHE_SIZE: Final = 256
MAX_PROPERTIES: Final = 100  # property keys per node write (and property definitions per type)

DECIMAL_RE: Final = re.compile(r"^-?[0-9]+(\.[0-9]+)?$")
_DATE_RE: Final = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
PRECISIONS: Final = ("day", "month", "quarter", "year")
_QUARTER_MONTHS: Final = (1, 4, 7, 10)
_CURRENCY_RE: Final = re.compile(r"^[A-Z]{3}$")
# Canonical (lowercase, hyphenated) UUID text; anything else is invalid_format, never coerced.
UUID_RE: Final = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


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


def _cap_properties(value: Any) -> Any:
    # Runs before per-item validation so an oversized map is never processed item by item.
    if isinstance(value, dict) and len(cast("dict[Any, Any]", value)) > MAX_PROPERTIES:
        raise PydanticCustomError("too_many_properties", "Too many properties.")
    return cast("Any", value)


PropertyInputs = Annotated[dict[str, PropertyInput], BeforeValidator(_cap_properties)]
PropertyPatches = Annotated[dict[str, PropertyInput | None], BeforeValidator(_cap_properties)]
_INPUT_ADAPTER: Final[TypeAdapter[ValueInput | EmptyInput | NoneInput]] = TypeAdapter(PropertyInput)

# A checker returns an error code, or None when the value conforms.
Checker = Callable[[Any, Mapping[str, Any], "_Ctx"], str | None]


class _Ctx:
    """Option lookup, the unchanged existing value (lets a deprecated option or a former member
    pass) and the workspace's current member user IDs (for user_ref)."""

    def __init__(
        self,
        options: Mapping[str, OptionSpec],
        existing: Any,
        member_ids: frozenset[UUID] = frozenset(),
    ) -> None:
        self.options = options
        self.existing = existing
        self.member_ids = member_ids


def _decimal(value: Any) -> tuple[Decimal | None, str | None]:
    if not isinstance(value, str):
        return None, "invalid_type"
    if len(value) > MAX_DECIMAL_LENGTH:
        return None, "too_long"
    if not DECIMAL_RE.fullmatch(value):
        return None, "invalid_format"
    return Decimal(value), None


def canonical_decimal(value: str) -> str:
    """Canonical form of a string matching DECIMAL_RE: no leading or trailing zeros, no -0."""
    negative = value.startswith("-")
    whole, _, fraction = (value[1:] if negative else value).partition(".")
    whole = whole.lstrip("0") or "0"
    fraction = fraction.rstrip("0")
    out = f"{whole}.{fraction}" if fraction else whole
    return f"-{out}" if negative and out != "0" else out


def _canonical_money(value: Any) -> Any:
    return {"amount": canonical_decimal(value["amount"]), "currency": value["currency"]}


_NORMALIZERS: Final[dict[str, Callable[[Any], Any]]] = {
    "number": canonical_decimal,
    "percentage": canonical_decimal,
    "money": _canonical_money,
}


def _check_text(datatype: str) -> Checker:
    def check(value: Any, constraints: Mapping[str, Any], _: _Ctx) -> str | None:
        if not isinstance(value, str):
            return "invalid_type"
        if has_invalid_characters(value, multiline=datatype == "long_text"):
            return "invalid_characters"
        if not value.strip():
            return "use_empty_state"
        limit = constraints.get("max_length", DEFAULT_MAX_LENGTH[datatype])
        if isinstance(limit, int) and not isinstance(limit, bool) and len(value) > limit:
            return "too_long"
        return None

    return check


def _bound(constraints: Mapping[str, Any], name: str) -> Decimal | None:
    raw = constraints.get(name)
    return Decimal(raw) if isinstance(raw, str) and DECIMAL_RE.fullmatch(raw) else None


def _check_number(value: Any, constraints: Mapping[str, Any], _: _Ctx) -> str | None:
    number, code = _decimal(value)
    if number is None:
        return code
    low, high = _bound(constraints, "min"), _bound(constraints, "max")
    if (low is not None and number < low) or (high is not None and number > high):
        return "out_of_range"
    # The step is counted from zero, independent of min (min "0.1", step "0.5": 0.5 ok, 0.6 not).
    step = _bound(constraints, "step")
    if step is not None and step > 0 and number % step != 0:  # multiples of step from zero
        return "step_mismatch"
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


def _check_money(value: Any, constraints: Mapping[str, Any], _: _Ctx) -> str | None:
    if not isinstance(value, dict):
        return "invalid_type"
    parts = {str(k): v for k, v in cast("dict[Any, Any]", value).items()}
    if set(parts) != {"amount", "currency"}:
        return "invalid_type"
    amount, code = _decimal(parts["amount"])
    if amount is None:
        return code
    currency = parts["currency"]
    if not isinstance(currency, str):
        return "invalid_type"
    if not _CURRENCY_RE.fullmatch(currency) or currency not in ISO_4217:
        return "invalid_currency"
    allowed = constraints.get("currencies")
    if isinstance(allowed, list) and allowed and currency not in allowed:
        return "currency_not_allowed"
    fraction = canonical_decimal(parts["amount"]).partition(".")[2]
    if len(fraction) > MINOR_UNITS[currency]:
        return "too_many_decimals"
    low, high = _bound(constraints, "min"), _bound(constraints, "max")
    if (low is not None and amount < low) or (high is not None and amount > high):
        return "out_of_range"
    return None


def parse_date(value: Any) -> tuple[date, str] | None:
    """A ``{"date", "precision"}`` value as (date, precision), or None when it is malformed."""
    if not isinstance(value, dict):
        return None
    parts = {str(k): v for k, v in cast("dict[Any, Any]", value).items()}
    if set(parts) != {"date", "precision"}:
        return None
    raw, precision = parts["date"], parts["precision"]
    if not isinstance(raw, str) or not _DATE_RE.fullmatch(raw) or precision not in PRECISIONS:
        return None
    try:
        parsed = date.fromisoformat(raw)
    except ValueError:
        return None
    if precision != "day" and parsed.day != 1:
        return None
    if precision == "quarter" and parsed.month not in _QUARTER_MONTHS:
        return None
    if precision == "year" and parsed.month != 1:
        return None
    return parsed, cast("str", precision)


def period_end(start: date, precision: str) -> date:
    """Last day of the precision period starting at ``start`` (a parsed, valid date value)."""
    if precision == "day":
        return start
    month = {"month": start.month, "quarter": start.month + 2, "year": 12}[precision]
    return date(start.year, month, monthrange(start.year, month)[1])


def _check_date(value: Any, constraints: Mapping[str, Any], _: _Ctx) -> str | None:
    if not isinstance(value, dict):
        return "invalid_type"
    parsed = parse_date(value)
    if parsed is None:
        return "invalid_date"
    allowed = constraints.get("precisions")
    if isinstance(allowed, list) and parsed[1] not in allowed:
        return "precision_not_allowed"
    return None


def _range_bound(value: Any, statuses: tuple[str, ...]) -> tuple[date, str] | str | None:
    """A parsed dated bound, the status string, or None when the bound is invalid."""
    if isinstance(value, dict) and set(cast("dict[Any, Any]", value)) == {"status"}:
        status = cast("dict[str, Any]", value)["status"]
        return status if isinstance(status, str) and status in statuses else None
    return parse_date(value)


def _check_date_range(value: Any, _: Mapping[str, Any], __: _Ctx) -> str | None:
    if not isinstance(value, dict):
        return "invalid_type"
    parts = {str(k): v for k, v in cast("dict[Any, Any]", value).items()}
    if set(parts) != {"from", "to"}:
        return "invalid_type"
    start = _range_bound(parts["from"], ("unknown",))  # open is allowed only on "to"
    end = _range_bound(parts["to"], ("open", "unknown"))
    if start is None or end is None:
        return "invalid_bound"
    # from <= to compares the first day of from's period with the last day of to's period.
    if isinstance(start, tuple) and isinstance(end, tuple) and start[0] > period_end(*end):
        return "range_order"
    return None


def _check_user_ref(value: Any, _: Mapping[str, Any], ctx: _Ctx) -> str | None:
    if not isinstance(value, str):
        return "invalid_type"
    if not UUID_RE.fullmatch(value):
        return "invalid_format"
    if value == ctx.existing:  # unchanged: a former member is retained
        return None
    return None if UUID(value) in ctx.member_ids else "not_a_member"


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
    if not keys:
        return "use_empty_state"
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
    if not value.strip():
        return "use_empty_state"
    if value != value.strip() or any(c.isspace() or ord(c) < 32 for c in value):
        return "invalid_url"
    try:
        parts = urlsplit(value)
        host = parts.hostname
    except ValueError:
        return "invalid_url"
    if "@" in parts.netloc:  # userinfo (credentials in the URL) is never accepted
        return "invalid_url"
    if parts.scheme.lower() not in ("http", "https") or not host:
        return "invalid_url"
    return None


MAX_LIST_ITEMS: Final = 50
MAX_LIST_ITEM_LENGTH: Final = 500


def _check_text_list(value: Any, _: Mapping[str, Any], __: _Ctx) -> str | None:
    """A list of short single-line texts, such as responsibilities: 1 to 50 items, each
    1 to 500 characters."""
    if not isinstance(value, list):
        return "invalid_type"
    items: list[Any] = list(value)  # pyright: ignore[reportUnknownArgumentType]
    if not items:
        return "use_empty_state"
    if len(items) > MAX_LIST_ITEMS:
        return "too_long"
    for item in items:
        if not isinstance(item, str):
            return "invalid_type"
        if has_invalid_characters(item, multiline=False):
            return "invalid_characters"
        if not item.strip():
            return "use_empty_state"
        if len(item) > MAX_LIST_ITEM_LENGTH:
            return "too_long"
    return None


_CHECKERS: Final[dict[str, Checker]] = {
    "short_text": _check_text("short_text"),
    "long_text": _check_text("long_text"),
    "number": _check_number,
    "percentage": _check_percentage,
    "money": _check_money,
    "boolean": _check_boolean,
    "date": _check_date,
    "date_range": _check_date_range,
    "single_select": _check_single,
    "multi_select": _check_multi,
    "url": _check_url,
    "user_ref": _check_user_ref,
    "text_list": _check_text_list,
}

_MESSAGES: Final = {
    "unknown_property": "Property is not defined for this type.",
    "required": "Property is required.",
    "invalid_input": "Input must be an object with state value, empty or none.",
    "invalid_type": "Value has the wrong type.",
    "invalid_format": "Value is not in the canonical format.",
    "out_of_range": "Value is out of range.",
    "too_long": "Value is too long.",
    "invalid_date": "Date or precision is invalid.",
    "unknown_option": "Option does not exist.",
    "deprecated_option": "Option is deprecated and cannot be newly selected.",
    "duplicate_option": "Options must be distinct.",
    "invalid_url": "URL must be http or https without credentials.",
    "invalid_characters": "Text contains invalid characters.",
    "use_empty_state": "Use the empty state instead of an empty value.",
    "step_mismatch": "Value is not a multiple of the step.",
    "precision_not_allowed": "Date precision is not allowed for this property.",
    "invalid_currency": "Currency must be an active ISO 4217 code.",
    "currency_not_allowed": "Currency is not allowed for this property.",
    "too_many_decimals": "Amount has more decimals than the currency allows.",
    "range_order": "The start of the range must not be after its end.",
    "invalid_bound": "Range bound must be a valid date, unknown, or (end only) open.",
    "not_a_member": "User is not a member of this workspace.",
}


def _error(loc: list[str], code: str) -> dict[str, Any]:
    # Keys are user input: echo only short plain ones (see safe_loc_part).
    return {
        "loc": ["properties", *(safe_loc_part(part) for part in loc)],
        "code": code,
        "msg": _MESSAGES.get(code, code),
    }


Mode = Literal["draft", "complete"]
_Parsed = ValueInput | EmptyInput | NoneInput


def _date_schema(precisions: Sequence[str]) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {
            "date": {"type": "string", "pattern": _DATE_RE.pattern},
            "precision": {"enum": list(precisions)},
        },
        "required": ["date", "precision"],
        "additionalProperties": False,
    }


def _status_schema(statuses: list[str]) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {"status": {"enum": statuses}},
        "required": ["status"],
        "additionalProperties": False,
    }


def _value_schema(spec: PropertyDefSpec) -> dict[str, Any]:
    """JSON Schema of the canonical value encoding for a datatype (documentation only)."""
    c = spec.constraints
    dt = spec.datatype
    if dt in ("short_text", "long_text"):
        limit = c.get("max_length", DEFAULT_MAX_LENGTH[dt])
        return {"type": "string", "maxLength": limit}
    if dt in ("number", "percentage"):
        return {"type": "string", "pattern": DECIMAL_RE.pattern, "maxLength": MAX_DECIMAL_LENGTH}
    if dt == "boolean":
        return {"type": "boolean"}
    if dt == "date":
        return _date_schema(c.get("precisions") or PRECISIONS)
    if dt == "money":
        allowed = c.get("currencies")
        currency: dict[str, Any] = (
            {"type": "string", "enum": list(allowed)}
            if allowed
            else {"type": "string", "pattern": _CURRENCY_RE.pattern}
        )
        return {
            "type": "object",
            "properties": {
                "amount": {
                    "type": "string",
                    "pattern": DECIMAL_RE.pattern,
                    "maxLength": MAX_DECIMAL_LENGTH,
                },
                "currency": currency,
            },
            "required": ["amount", "currency"],
            "additionalProperties": False,
        }
    if dt == "date_range":
        return {
            "type": "object",
            "properties": {
                "from": {"anyOf": [_date_schema(PRECISIONS), _status_schema(["unknown"])]},
                "to": {"anyOf": [_date_schema(PRECISIONS), _status_schema(["open", "unknown"])]},
            },
            "required": ["from", "to"],
            "additionalProperties": False,
        }
    if dt == "user_ref":
        return {"type": "string", "format": "uuid", "pattern": UUID_RE.pattern}
    if dt == "text_list":
        return {
            "type": "array",
            "items": {"type": "string", "minLength": 1, "maxLength": MAX_LIST_ITEM_LENGTH},
            "minItems": 1,
            "maxItems": MAX_LIST_ITEMS,
        }
    keys = [o.key for o in spec.options if not o.deprecated]
    if dt == "single_select":
        return {"type": "string", "enum": keys}
    if dt == "multi_select":
        return {"type": "array", "items": {"type": "string", "enum": keys}, "uniqueItems": True}
    return {"type": "string", "format": "uri", "maxLength": MAX_URL_LENGTH}


def _check_default(spec: PropertyDefSpec, default: Any) -> tuple[_Parsed | None, str | None]:
    try:
        parsed = _INPUT_ADAPTER.validate_python(default)
    except ValidationError:
        return None, "invalid_input"
    if not isinstance(parsed, ValueInput):
        return parsed, None
    options = {o.key: o for o in spec.options}
    # No existing value and no members: a deprecated option or a user is never a valid default.
    code = _CHECKERS[spec.datatype](parsed.value, spec.constraints, _Ctx(options, None))
    if code is not None:
        return None, code
    if (normalize := _NORMALIZERS.get(spec.datatype)) is not None:
        parsed = parsed.model_copy(update={"value": normalize(parsed.value)})
    return parsed, None


def validate_default(spec: PropertyDefSpec, default: dict[str, Any]) -> str | None:
    """Check a property definition's ``default_value`` (a property input) against the definition.

    Returns the value error code, or None when the default conforms. Defaults only prefill forms;
    the server never writes them as values.
    """
    return _check_default(spec, default)[1]


def normalize_default(spec: PropertyDefSpec, default: dict[str, Any]) -> dict[str, Any]:
    """Canonical stored form of a default (for example ``"12.50"`` becomes ``"12.5"``).

    Raises ValueError when the default does not conform (see ``validate_default`` for the code).
    """
    parsed, code = _check_default(spec, default)
    if parsed is None or code is not None:
        raise ValueError("default does not conform")
    return parsed.model_dump()


def _field_validator(spec: PropertyDefSpec, options: Mapping[str, OptionSpec]) -> Any:
    checker = _CHECKERS[spec.datatype]

    def check(parsed: Any, info: ValidationInfo) -> Any:
        if isinstance(parsed, ValueInput):
            context = cast("dict[str, Any]", info.context or {})
            existing = cast("Mapping[str, Any]", context.get("existing") or {})
            members = cast("frozenset[UUID]", context.get("member_ids") or frozenset())
            code = checker(
                parsed.value, spec.constraints, _Ctx(options, existing.get(spec.key), members)
            )
            if code is not None:
                raise PydanticCustomError(code, _MESSAGES.get(code, code))  # pyright: ignore[reportArgumentType]
            if (normalize := _NORMALIZERS.get(spec.datatype)) is not None:
                return parsed.model_copy(update={"value": normalize(parsed.value)})
        return parsed

    return AfterValidator(check)


def _build_model(spec_list: Sequence[PropertyDefSpec], mode: Mode) -> type[BaseModel]:
    fields: dict[str, Any] = {}
    for i, spec in enumerate(spec_list):
        value_model = create_model(
            f"Value{i}",
            __base__=ValueInput,
            value=(Annotated[Any, WithJsonSchema(_value_schema(spec))], ...),
        )
        union: Any = Annotated[
            value_model | EmptyInput | NoneInput,  # pyright: ignore[reportGeneralTypeIssues]
            Field(discriminator="state"),
            _field_validator(spec, {o.key: o for o in spec.options}),
        ]
        info = Field(alias=spec.key, title=spec.label, description=spec.datatype)
        if mode == "complete" and spec.required_for_complete:
            fields[f"f{i}"] = (union, info)
        else:
            fields[f"f{i}"] = (
                union | None,
                Field(None, alias=spec.key, title=spec.label, description=spec.datatype),
            )
    return create_model(
        f"Properties_{mode}",
        __config__=ConfigDict(extra="forbid", populate_by_name=False),
        **fields,
    )


class CompiledType:
    def __init__(self, node_type_id: UUID, defs: Sequence[PropertyDefSpec]) -> None:
        self.node_type_id = node_type_id
        self._defs: dict[str, PropertyDefSpec] = {d.key: d for d in defs if d.deprecated_at is None}
        self.required_keys: frozenset[str] = frozenset(
            d.key for d in self._defs.values() if d.required_for_complete
        )
        active = list(self._defs.values())
        self._models: dict[str, type[BaseModel]] = {
            "draft": _build_model(active, "draft"),
            "complete": _build_model(active, "complete"),
        }
        self._field_of = {d.key: f"f{i}" for i, d in enumerate(active)}

    @property
    def keys(self) -> frozenset[str]:
        return frozenset(self._defs)

    @property
    def has_user_ref(self) -> bool:
        """True when a property needs the workspace's member IDs to validate (user_ref)."""
        return any(d.datatype == "user_ref" for d in self._defs.values())

    def json_schema(self, mode: Mode = "draft") -> dict[str, Any]:
        """JSON Schema of the properties object (for AI describe_type and API docs)."""
        return self._models[mode].model_json_schema(by_alias=True)

    def validate_inputs(
        self,
        inputs: Mapping[str, Any],
        *,
        existing: Mapping[str, Any] | None = None,
        mode: Mode = "draft",
        member_ids: frozenset[UUID] = frozenset(),
    ) -> dict[str, _Parsed | None]:
        """Validate inputs keyed by property key. ``None`` means clear to unknown.

        ``existing`` maps keys to their current JSON values; an unchanged deprecated option or
        former member passes. ``member_ids`` are the workspace's current member user IDs (a new
        user_ref must be one). Raises ValidationFailed with all errors (location and code, never
        values).
        """
        try:
            model = self._models[mode].model_validate(
                dict(inputs), context={"existing": existing or {}, "member_ids": member_ids}
            )
        except ValidationError as exc:
            raise ValidationFailed(errors=_translate(exc)) from None
        out: dict[str, _Parsed | None] = {}
        for key in inputs:
            out[key] = getattr(model, self._field_of[key])
        return out

    def is_complete(self, active: Mapping[str, Any]) -> bool:
        """True when every required key has an active row with state value, empty or none.

        ``active`` maps property keys to their active value (an object with ``state`` or a
        dict with ``"state"``). A missing key is unknown, which does not count as an answer.
        """
        return all(key in active for key in self.required_keys)

    def missing_required(self, active: Mapping[str, Any]) -> list[str]:
        """Required keys without an active answer, in the definitions' display order."""
        return [k for k, d in self._defs.items() if d.required_for_complete and k not in active]

    def missing_required_errors(self, active: Mapping[str, Any]) -> list[dict[str, Any]]:
        """One ``missing_required`` error per unanswered required key (active save, decision 1).

        The message names the definition's label (ontology configuration, not a record value).
        """
        return [
            {
                "loc": ["properties", key],
                "code": "missing_required",
                "msg": f"{self._defs[key].label} is required for an active record. "
                "Fill it in or save as draft.",
            }
            for key in self.missing_required(active)
        ]


def _translate(exc: ValidationError) -> list[dict[str, Any]]:
    """Reduce pydantic errors to loc/code/msg. Never copies ``input`` or ``ctx``."""
    out: list[dict[str, Any]] = []
    seen: set[tuple[str, ...]] = set()
    for err in exc.errors(include_input=False, include_context=False, include_url=False):
        loc = [str(part) for part in err["loc"]]
        kind = err["type"]
        if kind in _MESSAGES and kind not in ("required", "invalid_input", "unknown_property"):
            code, where = kind, [loc[0], "value"]
        elif kind == "extra_forbidden" and len(loc) == 1:
            code, where = "unknown_property", [loc[0]]
        elif kind == "missing" and len(loc) == 1:
            code, where = "required", [loc[0]]
        else:
            code, where = "invalid_input", [loc[0]]
        entry = _error(where, code)
        if tuple(entry["loc"]) in seen:
            continue
        seen.add(tuple(entry["loc"]))
        out.append(entry)
    return out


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
    compiled = await _compile_from_rows(session, workspace_id, node_type_id)
    _cache[cache_key] = compiled
    while len(_cache) > CACHE_SIZE:
        _cache.popitem(last=False)
    return compiled


async def build_compiled(
    session: AsyncSession, workspace_id: UUID, node_type_id: UUID
) -> CompiledType:
    """Compile from the session's current (possibly uncommitted) rows; never touches the cache.

    Use inside a transaction that has changed definitions or the ontology revision: caching
    under an uncommitted revision would leave a stale entry behind if the transaction rolls back.
    """
    exists = (
        await session.execute(
            select(node_type.c.id).where(
                node_type.c.workspace_id == workspace_id, node_type.c.id == node_type_id
            )
        )
    ).first()
    if exists is None:
        raise NotFound()
    return await _compile_from_rows(session, workspace_id, node_type_id)


async def _compile_from_rows(
    session: AsyncSession, workspace_id: UUID, node_type_id: UUID
) -> CompiledType:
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
    return compile_validator(node_type_id, defs)
