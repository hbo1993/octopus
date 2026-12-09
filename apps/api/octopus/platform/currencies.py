"""ISO 4217 currency codes and minor units, loaded from the one committed source.

``fixtures/validation/currencies.json`` (``[{"code": "CHF", "minor_units": 2}, ...]``) is shared
with the web client. It lists the active ISO 4217 codes that have a defined number of minor units
(precious metals, testing and no-currency codes are excluded). Money amounts may carry at most
``MINOR_UNITS[currency]`` fractional digits.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Final, cast

CURRENCIES_PATH: Final = Path(__file__).resolve().parents[4] / "fixtures/validation/currencies.json"
_CODE_RE: Final = re.compile(r"^[A-Z]{3}$")


def _load() -> dict[str, int]:
    raw = cast("object", json.loads(CURRENCIES_PATH.read_text(encoding="utf-8")))
    if not isinstance(raw, list):
        raise RuntimeError("currencies.json must be a list")
    out: dict[str, int] = {}
    for item in cast("list[object]", raw):
        if not isinstance(item, dict):
            raise RuntimeError("currencies.json entries must be objects")
        entry = cast("dict[str, object]", item)
        code, units = entry.get("code"), entry.get("minor_units")
        if (
            not isinstance(code, str)
            or not _CODE_RE.fullmatch(code)
            or code in out
            or not isinstance(units, int)
            or isinstance(units, bool)
            or not 0 <= units <= 4
        ):
            raise RuntimeError("currencies.json has an invalid or duplicate entry")
        out[code] = units
    return out


MINOR_UNITS: Final[dict[str, int]] = _load()
ISO_4217: Final[frozenset[str]] = frozenset(MINOR_UNITS)
ISO_4217_ORDERED: Final[tuple[str, ...]] = tuple(sorted(MINOR_UNITS))
