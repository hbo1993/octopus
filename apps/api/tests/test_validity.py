"""Business validity (G07): representation, normalisation and as-of certainty (unit)."""

from __future__ import annotations

from datetime import date
from typing import Any

import pytest
from pydantic import ValidationError

from octopus.modules.graph.validity import (
    DateBound,
    Validity,
    ValidityCols,
    as_of_certainty,
    from_columns,
    to_columns,
)


def _v(raw: dict[str, Any]) -> Validity:
    return Validity.model_validate(raw)


def _cols(raw: dict[str, Any]) -> ValidityCols:
    return to_columns(_v(raw))


def test_to_columns_normalises_periods() -> None:
    v = _v(
        {"from": {"date": "2026-03-01", "precision": "month"},
         "to": {"date": "2026-06-01", "precision": "month"}}
    )  # fmt: skip
    cols = to_columns(v)
    assert cols.valid_from == date(2026, 3, 1) and cols.valid_from_status == "known"
    assert cols.valid_to == date(2026, 6, 30) and cols.valid_to_precision == "month"
    back = from_columns(cols.as_params())
    assert back.model_dump(mode="json")["to"] == {"date": "2026-06-01", "precision": "month"}
    assert back == v
    quarter = to_columns(
        _v({"from": {"status": "unknown"}, "to": {"date": "2026-04-01", "precision": "quarter"}})
    )
    assert quarter.valid_to == date(2026, 6, 30)
    assert from_columns(quarter.as_params()).to == DateBound(
        date=date(2026, 4, 1), precision="quarter"
    )


def test_none_is_unknown_to_open() -> None:
    cols = to_columns(None)
    assert (cols.valid_from_status, cols.valid_to_status) == ("unknown", "open")
    assert cols.valid_from is None and cols.valid_to is None
    assert from_columns(cols.as_params()).model_dump(mode="json") == {
        "from": {"status": "unknown"},
        "to": {"status": "open"},
    }


def _error(raw: dict[str, Any]) -> Any:
    with pytest.raises(ValidationError) as info:
        _v(raw)
    return info.value.errors()[0]


def test_validity_rejects_bad_input() -> None:
    err = _error({"from": {"status": "open"}, "to": {"status": "open"}})
    assert err["loc"][0] == "from"
    err = _error({"from": {"date": "2026-03-15", "precision": "month"}, "to": {"status": "open"}})
    assert err["type"] == "invalid_date" and err["loc"][0] == "from"
    err = _error(
        {"from": {"date": "2026-05-01", "precision": "month"},
         "to": {"date": "2026-04-01", "precision": "month"}}
    )  # fmt: skip
    assert err["type"] == "range_order" and err["loc"][0] == "to"
    err = _error({"from": {"status": "unknown"}, "to": {"date": "2026-02-30", "precision": "day"}})
    assert err["type"] == "invalid_date" and err["loc"][0] == "to"
    err = _error({"from": {"status": "unknown"}, "to": {"status": "open"}, "extra": 1})
    assert err["type"] == "extra_forbidden"
    with pytest.raises(ValidationError) as info:
        DateBound.model_validate({"date": "2026-02-01", "precision": "quarter"})
    assert info.value.errors()[0]["type"] == "invalid_date"
    # Same-month day bounds in order are fine; a coarse to compares with its period's end.
    _v(
        {"from": {"date": "2026-06-15", "precision": "day"},
         "to": {"date": "2026-06-01", "precision": "month"}}
    )  # fmt: skip


def test_as_of_precision_boundaries() -> None:
    mar_jun = _cols(
        {"from": {"date": "2026-03-01", "precision": "month"},
         "to": {"date": "2026-06-01", "precision": "month"}}
    )  # fmt: skip
    assert as_of_certainty(mar_jun, date(2026, 2, 28)) is None
    assert as_of_certainty(mar_jun, date(2026, 3, 1)) == "possible"
    assert as_of_certainty(mar_jun, date(2026, 3, 31)) == "possible"
    assert as_of_certainty(mar_jun, date(2026, 4, 1)) == "definite"
    assert as_of_certainty(mar_jun, date(2026, 5, 31)) == "definite"
    assert as_of_certainty(mar_jun, date(2026, 6, 15)) == "possible"
    assert as_of_certainty(mar_jun, date(2026, 6, 30)) == "possible"
    assert as_of_certainty(mar_jun, date(2026, 7, 1)) is None
    unknown_open = to_columns(None)
    assert as_of_certainty(unknown_open, date(2020, 1, 1)) == "possible"
    day_open = _cols({"from": {"date": "2026-03-01", "precision": "day"}, "to": {"status": "open"}})
    assert as_of_certainty(day_open, date(2026, 3, 1)) == "definite"
    assert as_of_certainty(day_open, date(2026, 2, 28)) is None
    known_unknown = _cols(
        {"from": {"date": "2026-03-01", "precision": "day"}, "to": {"status": "unknown"}}
    )
    assert as_of_certainty(known_unknown, date(2030, 1, 1)) == "possible"
    year = _cols({"from": {"status": "unknown"}, "to": {"date": "2025-01-01", "precision": "year"}})
    assert as_of_certainty(year, date(2025, 12, 31)) == "possible"
    assert as_of_certainty(year, date(2026, 1, 1)) is None


def test_as_of_quarter_and_year_start_boundaries() -> None:
    q2 = _cols({"from": {"date": "2026-04-01", "precision": "quarter"}, "to": {"status": "open"}})
    assert as_of_certainty(q2, date(2026, 3, 31)) is None
    assert as_of_certainty(q2, date(2026, 4, 1)) == "possible"
    assert as_of_certainty(q2, date(2026, 6, 30)) == "possible"
    assert as_of_certainty(q2, date(2026, 7, 1)) == "definite"
    y = _cols({"from": {"date": "2026-01-01", "precision": "year"}, "to": {"status": "open"}})
    assert as_of_certainty(y, date(2025, 12, 31)) is None
    assert as_of_certainty(y, date(2026, 1, 1)) == "possible"
    assert as_of_certainty(y, date(2026, 12, 31)) == "possible"
    assert as_of_certainty(y, date(2027, 1, 1)) == "definite"


def test_period_start_never_raises_on_a_malformed_quarter_end() -> None:
    from octopus.modules.graph.validity import period_start

    assert period_start(date(2026, 6, 30), "quarter") == date(2026, 4, 1)
    assert period_start(date(2026, 2, 28), "quarter") == date(2026, 1, 1)  # stray month: no raise
    assert period_start(date(2026, 12, 31), "year") == date(2026, 1, 1)
