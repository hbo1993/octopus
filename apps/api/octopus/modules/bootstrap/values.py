"""Name keys, datatype inference and conversion of document text into property inputs."""

from __future__ import annotations

import re
import unicodedata
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any, Final

_URL = re.compile(r"^(https?://|www\.)\S+$", re.IGNORECASE)
_PERCENT = re.compile(r"^-?\d+(?:[.,]\d+)?\s?%$")
_ISO_DAY = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")
_ISO_MONTH = re.compile(r"^(\d{4})-(\d{2})$")
_EU_DAY = re.compile(r"^(\d{1,2})[./](\d{1,2})[./](\d{4})$")
_YEAR = re.compile(r"^(19|20)\d{2}$")
_QUARTER = re.compile(r"^(?:Q([1-4])\s*(\d{4})|(\d{4})\s*Q([1-4]))$", re.IGNORECASE)
_NUMBER = re.compile(r"^[-+]?\d[\d' ,]*(?:\.\d+)?\s?[kKmMbB]?$|^[-+]?\d+(?:,\d+)?$")
_CURRENCY_SYMBOLS: Final = {"$": "USD", "€": "EUR", "£": "GBP", "¥": "JPY", "₹": "INR"}
_CURRENCY_CODES: Final = (
    "CHF", "EUR", "USD", "GBP", "AED", "SAR", "QAR", "JPY", "CAD", "AUD", "SEK", "NOK", "DKK",
    "PLN", "INR", "SGD", "CNY", "HKD",
)  # fmt: skip
_MONEY_HINTS: Final = (
    "revenue", "budget", "value", "amount", "price", "cost", "arr", "acv", "tcv", "fee",
    "spend", "deal size", "contract",
)  # fmt: skip
_BOOLEAN: Final = {"yes": True, "no": False, "true": True, "false": False, "y": True, "n": False}
_PERSONAL: Final = ("email", "e-mail", "phone", "mobile", "linkedin", "address", "birthday")
_HONORIFICS: Final = {"dr", "mr", "mrs", "ms", "prof", "sir", "madam", "dame", "mme", "m"}
_SPLIT: Final = re.compile(r"\s*[;\n]\s*")


def strip_accents(value: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", value) if not unicodedata.combining(c))


def key(value: str) -> str:
    """Exact comparison key: whitespace collapsed, case folded."""
    return " ".join(value.split()).casefold()


def loose_key(value: str) -> str:
    """Matching key for entity resolution: no accents, punctuation, honorifics or order."""
    words = re.sub(r"[^\w\s]", " ", strip_accents(value).casefold()).split()
    words = [w for w in words if w not in _HONORIFICS]
    return " ".join(sorted(words))


def singular(label: str) -> str:
    words = label.strip().split()
    if not words:
        return label
    last = words[-1]
    lower = last.casefold()
    if lower.endswith("ies") and len(last) > 4:
        last = last[:-3] + ("Y" if last[-3:].isupper() else "y")
    elif lower.endswith(("ses", "xes", "ches", "shes")) and len(last) > 4:
        last = last[:-2]
    elif lower.endswith("s") and not lower.endswith(("ss", "us", "is")) and len(last) > 3:
        last = last[:-1]
    return " ".join([*words[:-1], last])


def ref(label: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", strip_accents(singular(label)).casefold()).strip("_")
    return (slug or "item")[:80]


def split_values(value: str) -> list[str]:
    return [part for part in _SPLIT.split(value.strip()) if part]


_PEOPLE: Final = frozenset({
    "person", "people", "contact", "stakeholder", "contractor", "consultant", "employee", "staff",
    "member", "contributor", "freelancer", "individual", "colleague", "advisor", "adviser",
    "expert", "executive", "sponsor", "champion", "manager", "engineer", "developer",
    "analyst", "architect", "fde", "pm",
})  # fmt: skip


def is_people_label(label: str) -> bool:
    """True when a node type label names people; the last word decides ("Client contact")."""
    words = key(singular(label)).split()
    return bool(words) and words[-1] in _PEOPLE


def is_personal(header: str) -> bool:
    lowered = header.casefold()
    return any(hint in lowered for hint in _PERSONAL)


def header_currency(header: str) -> str | None:
    upper = header.upper()
    for code in _CURRENCY_CODES:
        if re.search(rf"\b{code}\b", upper):
            return code
    for symbol, code in _CURRENCY_SYMBOLS.items():
        if symbol in header:
            return code
    return None


def _money_parts(value: str) -> tuple[str | None, str]:
    text = value.strip()
    for symbol, code in _CURRENCY_SYMBOLS.items():
        if symbol in text:
            return code, text.replace(symbol, "").strip()
    for code in _CURRENCY_CODES:
        if re.match(rf"^{code}\b", text, re.IGNORECASE) or re.search(
            rf"\b{code}$", text, re.IGNORECASE
        ):
            return code, re.sub(rf"\b{code}\b", "", text, flags=re.IGNORECASE).strip()
    return None, text


def parse_number(value: str) -> Decimal | None:
    text = value.strip().replace("\u2019", "'")
    if not _NUMBER.match(text):
        return None
    multiplier = Decimal(1)
    if text[-1] in "kKmMbB":
        multiplier = {"k": Decimal(1_000), "m": Decimal(1_000_000), "b": Decimal(1_000_000_000)}[
            text[-1].lower()
        ]
        text = text[:-1].strip()
    text = text.replace("'", "").replace(" ", "")
    if text.count(",") == 1 and "." not in text and len(text.split(",")[1]) != 3:
        text = text.replace(",", ".")  # decimal comma
    text = text.replace(",", "")
    try:
        number = Decimal(text) * multiplier
    except InvalidOperation:
        return None
    return number.normalize() if number == number.to_integral() else number


def _plain(number: Decimal) -> str:
    text = format(number, "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def parse_date(value: str) -> dict[str, str] | None:
    text = value.strip()
    try:
        if match := _ISO_DAY.match(text):
            day = date(int(match[1]), int(match[2]), int(match[3]))
            return {"date": day.isoformat(), "precision": "day"}
        if match := _ISO_MONTH.match(text):
            return {"date": date(int(match[1]), int(match[2]), 1).isoformat(), "precision": "month"}
        if match := _EU_DAY.match(text):
            day = date(int(match[3]), int(match[2]), int(match[1]))
            return {"date": day.isoformat(), "precision": "day"}
        if _YEAR.match(text):
            return {"date": date(int(text), 1, 1).isoformat(), "precision": "year"}
        if match := _QUARTER.match(text):
            quarter, year = (match[1], match[2]) if match[1] else (match[4], match[3])
            month = (int(quarter) - 1) * 3 + 1
            return {"date": date(int(year), month, 1).isoformat(), "precision": "quarter"}
    except ValueError:
        return None
    return None


def infer_datatype(
    header: str, values: list[str], *, select_hint: bool = False
) -> tuple[str, list[str], str | None]:
    """Return (datatype, options, currency) for a column's non-empty values."""
    if not values:
        return "short_text", [], None
    lowered = [v.casefold() for v in values]
    if all(_URL.match(v) for v in values):
        return "url", [], None
    if all(v in _BOOLEAN for v in lowered):
        return "boolean", [], None
    if all(_PERCENT.match(v) for v in values):
        return "percentage", [], None
    currency = header_currency(header)
    money_header = any(hint in header.casefold() for hint in _MONEY_HINTS)
    parts = [_money_parts(v) for v in values]
    codes = {code for code, _ in parts if code}
    if all(parse_number(amount) is not None for _, amount in parts):
        if len(codes) == 1:
            return "money", [], codes.pop()
        if not codes and currency and money_header:
            return "money", [], currency
    if all(parse_number(v) is not None for v in values):
        if "%" in header or "percent" in header.casefold():
            return "percentage", [], None
        return "number", [], None
    if all(parse_date(v) is not None for v in values):
        return "date", [], None
    distinct: dict[str, str] = {}
    multi = any(";" in v for v in values)
    for value in values:
        for part in split_values(value) if multi else [value]:
            distinct.setdefault(key(part), part)
    if (
        1 < len(distinct) <= (20 if select_hint else 12)
        and (select_hint or len(values) >= 2 * len(distinct))
        and all(len(v) <= 60 for v in distinct.values())
    ):
        return ("multi_select" if multi else "single_select"), sorted(distinct.values()), None
    if max(len(v) for v in values) > 200:
        return "long_text", [], None
    return "short_text", [], None


def to_input(
    datatype: str,
    raw: str,
    *,
    options: dict[str, str] | None = None,
    currency: str | None = None,
    max_length: int | None = None,
) -> dict[str, Any] | None:
    """Convert document text to a ``{"state": "value", ...}`` input, or None if it does not fit.

    ``options`` maps a casefolded option label or key to the option key."""
    text = raw.strip()
    if not text:
        return None
    value: Any
    if datatype in ("short_text", "long_text"):
        if datatype == "short_text":
            text = " ".join(text.split())
        if max_length is not None and len(text) > max_length:
            return None
        value = text
    elif datatype == "url":
        if not _URL.match(text):
            return None
        value = text if text.casefold().startswith("http") else f"https://{text}"
    elif datatype == "boolean":
        if text.casefold() not in _BOOLEAN:
            return None
        value = _BOOLEAN[text.casefold()]
    elif datatype in ("number", "percentage"):
        number = parse_number(text.rstrip("%").strip())
        if number is None:
            return None
        value = _plain(number)
    elif datatype == "money":
        code, amount = _money_parts(text)
        number = parse_number(amount)
        code = code or currency
        if number is None or code is None:
            return None
        value = {"amount": _plain(number), "currency": code}
    elif datatype == "date":
        value = parse_date(text)
        if value is None:
            return None
    elif datatype == "single_select":
        option = (options or {}).get(key(text))
        if option is None:
            return None
        value = option
    elif datatype == "text_list":
        # One item per line; bullets and semicolons also separate items.
        items = [
            " ".join(part.lstrip("-*•· ").split())
            for line in text.splitlines()
            for part in line.split(";")
        ]
        value = list(dict.fromkeys(item[:500] for item in items if item))[:50]
        if not value:
            return None
    elif datatype == "multi_select":
        keys = [(options or {}).get(key(part)) for part in split_values(text)]
        if not keys or any(k is None for k in keys):
            return None
        value = list(dict.fromkeys(keys))
    else:
        return None
    return {"state": "value", "value": value}
