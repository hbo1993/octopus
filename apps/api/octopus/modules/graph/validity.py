"""Business validity (ADR-0003, plan M1.4 decisions 3 and 5): representation, storage, as-of.

One rule set for relationships and temporal property values, reused by commands, queries and
(later) AI read tools:

* The API shape is the M1.2 ``date_range`` JSON: ``from`` is a dated bound or
  ``{"status": "unknown"}``; ``to`` is a dated bound, ``{"status": "open"}`` or
  ``{"status": "unknown"}``. A non-day precision needs the period's first day (``invalid_date``)
  and ``from`` may not be after the end of ``to``'s period (``range_order``); both rules are the
  ontology compiler's (``parse_date``, ``period_end``).
* Storage keeps unknown and open apart in ``*_status`` columns. ``valid_to`` is stored as the last
  day of its period and converted back to the period's first day on output, so input and output
  round-trip. Omitted validity is unknown -> open (the user asserts it holds now; the start is
  unknown).
* Unknown is never zero: an unknown bound is infinite for "could it hold on that day?" and every
  row that relies on one is only ``possible``, never ``definite``.
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from typing import Any, Final, Literal, cast

from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator, model_validator
from pydantic_core import PydanticCustomError

from octopus.modules.ontology.compiler import parse_date, period_end

Precision = Literal["day", "month", "quarter", "year"]
Certainty = Literal["definite", "possible"]

INVALID_DATE_MSG: Final = "Date or precision is invalid."
RANGE_ORDER_MSG: Final = "The start must not be after the end."
INVALID_BOUND_MSG: Final = "This bound is not allowed here."


def _parse_dated(value: Any) -> tuple[dt.date, Precision]:
    """A ``{"date", "precision"}`` input as (date, precision); raises ``invalid_date``."""
    parts = {str(k): v for k, v in cast("dict[Any, Any]", value).items()}
    raw = parts.get("date")
    if isinstance(raw, dt.date):
        raw = raw.isoformat()
    parsed = parse_date({"date": raw, "precision": parts.get("precision")})
    if parsed is None:
        raise PydanticCustomError("invalid_date", INVALID_DATE_MSG)
    return parsed[0], cast("Precision", parsed[1])


def _is_dated_input(value: Any) -> bool:
    return isinstance(value, dict) and set(cast("dict[Any, Any]", value)) == {"date", "precision"}


class DateBound(BaseModel):
    """A known bound: the first day of its period and the period's precision."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    date: dt.date
    precision: Precision

    @model_validator(mode="before")
    @classmethod
    def _check(cls, data: Any) -> Any:
        if _is_dated_input(data):
            day, precision = _parse_dated(data)
            return {"date": day, "precision": precision}
        return data  # pydantic reports the missing or extra keys


class UnknownBound(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    status: Literal["unknown"]


class OpenBound(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    status: Literal["open"]


def _bound(value: Any, statuses: tuple[str, ...]) -> Any:
    """Pre-validate one bound so errors carry a stable code at the bound's location."""
    if isinstance(value, DateBound):
        return value
    if isinstance(value, UnknownBound | OpenBound):
        if value.status in statuses:
            return value
        raise PydanticCustomError("invalid_bound", INVALID_BOUND_MSG)
    if _is_dated_input(value):
        day, precision = _parse_dated(value)
        return DateBound(date=day, precision=precision)
    if (
        isinstance(value, dict)
        and set(cast("dict[Any, Any]", value)) == {"status"}
        and cast("dict[str, Any]", value)["status"] in statuses
    ):
        return value
    raise PydanticCustomError("invalid_bound", INVALID_BOUND_MSG)


class Validity(BaseModel):
    """Business validity of a claim. ``to`` is shown as the first day of its period."""

    model_config = ConfigDict(
        extra="forbid", populate_by_name=True, serialize_by_alias=True, frozen=True
    )
    from_: DateBound | UnknownBound = Field(alias="from")
    to: DateBound | OpenBound | UnknownBound

    @field_validator("from_", mode="before")
    @classmethod
    def _check_from(cls, value: Any) -> Any:
        return _bound(value, ("unknown",))  # open-ended applies to the end only

    @field_validator("to", mode="before")
    @classmethod
    def _check_to(cls, value: Any) -> Any:
        return _bound(value, ("open", "unknown"))

    @field_validator("to")
    @classmethod
    def _check_order(
        cls, value: DateBound | OpenBound | UnknownBound, info: ValidationInfo
    ) -> DateBound | OpenBound | UnknownBound:
        start = info.data.get("from_")
        if (
            isinstance(start, DateBound)
            and isinstance(value, DateBound)
            and start.date > period_end(value.date, value.precision)
        ):
            raise PydanticCustomError("range_order", RANGE_ORDER_MSG)
        return value


UNKNOWN_TO_OPEN: Final = Validity.model_validate(
    {"from": UnknownBound(status="unknown"), "to": OpenBound(status="open")}
)


@dataclass(frozen=True)
class ValidityCols:
    """The six stored columns (DATA_MODEL section 6.1); ``valid_to`` is its period's last day."""

    valid_from: dt.date | None
    valid_from_precision: Precision | None
    valid_from_status: Literal["known", "unknown"]
    valid_to: dt.date | None
    valid_to_precision: Precision | None
    valid_to_status: Literal["known", "open", "unknown"]

    def as_params(self) -> dict[str, Any]:
        return asdict(self)


VALIDITY_FIELDS: Final = (
    "valid_from",
    "valid_from_precision",
    "valid_from_status",
    "valid_to",
    "valid_to_precision",
    "valid_to_status",
)
# Select list (unqualified: no other joined table has these names) and INSERT fragments.
VALIDITY_COLUMNS_SQL: Final[str] = ", ".join(VALIDITY_FIELDS)
VALIDITY_PARAMS_SQL: Final[str] = ", ".join(f":{f}" for f in VALIDITY_FIELDS)
# "Ended" (decision 5): a known end before the database's current date (UTC).
ENDED_SQL: Final[str] = "(r.valid_to_status = 'known' AND r.valid_to < current_date)"


def to_columns(v: Validity | None) -> ValidityCols:
    """Columns for a validity; ``None`` is unknown -> open."""
    v = v or UNKNOWN_TO_OPEN
    start, end = v.from_, v.to
    return ValidityCols(
        valid_from=start.date if isinstance(start, DateBound) else None,
        valid_from_precision=start.precision if isinstance(start, DateBound) else None,
        valid_from_status="known" if isinstance(start, DateBound) else "unknown",
        valid_to=period_end(end.date, end.precision) if isinstance(end, DateBound) else None,
        valid_to_precision=end.precision if isinstance(end, DateBound) else None,
        valid_to_status="known" if isinstance(end, DateBound) else end.status,
    )


def range_bounds(cols: ValidityCols) -> tuple[dt.date | None, dt.date | None]:
    """The ``[lower, upper)`` bounds of the stored ``validity`` daterange for these columns
    (``None`` = infinite). Unknown and open bounds are both infinite, so a rule compared with
    ``&&`` can never be bypassed by leaving a date unknown."""
    lower = cols.valid_from if cols.valid_from_status == "known" else None
    upper = (
        cols.valid_to + dt.timedelta(days=1)
        if cols.valid_to_status == "known" and cols.valid_to is not None
        else None
    )
    return lower, upper


def cols_of(row: Mapping[Any, Any]) -> ValidityCols:
    return ValidityCols(**{f: row[f] for f in VALIDITY_FIELDS})


def period_start(end: dt.date, precision: str) -> dt.date:
    """First day of the precision period whose last day is ``end``."""
    if precision == "day":
        return end
    if precision == "month":
        return end.replace(day=1)
    if precision == "quarter":  # the quarter containing ``end``; never raises on a stray month
        return dt.date(end.year, (end.month - 1) // 3 * 3 + 1, 1)
    return dt.date(end.year, 1, 1)


def from_columns(row: Mapping[Any, Any]) -> Validity:
    cols = cols_of(row)
    start: DateBound | UnknownBound = (
        DateBound(date=cols.valid_from, precision=cols.valid_from_precision)
        if cols.valid_from_status == "known"
        and cols.valid_from is not None
        and cols.valid_from_precision is not None
        else UnknownBound(status="unknown")
    )
    end: DateBound | OpenBound | UnknownBound
    if (
        cols.valid_to_status == "known"
        and cols.valid_to is not None
        and cols.valid_to_precision is not None
    ):
        end = DateBound(
            date=period_start(cols.valid_to, cols.valid_to_precision),
            precision=cols.valid_to_precision,
        )
    elif cols.valid_to_status == "unknown":
        end = UnknownBound(status="unknown")
    else:
        end = OpenBound(status="open")
    return Validity.model_validate({"from": start, "to": end})


def as_of_certainty(cols: ValidityCols, day: dt.date) -> Certainty | None:
    """Whether the claim holds on ``day``: ``None`` when it does not, ``possible`` when that
    relies on an unknown bound or ``day`` falls inside a coarse bound's own period, otherwise
    ``definite``."""
    possible = False
    if cols.valid_from_status == "known":
        assert cols.valid_from is not None and cols.valid_from_precision is not None
        if day < cols.valid_from:
            return None
        if day <= period_end(cols.valid_from, cols.valid_from_precision):
            possible = possible or cols.valid_from_precision != "day"
    else:
        possible = True
    if cols.valid_to_status == "known":
        assert cols.valid_to is not None and cols.valid_to_precision is not None
        if day > cols.valid_to:
            return None
        if day >= period_start(cols.valid_to, cols.valid_to_precision):
            possible = possible or cols.valid_to_precision != "day"
    elif cols.valid_to_status == "unknown":
        possible = True
    return "possible" if possible else "definite"
