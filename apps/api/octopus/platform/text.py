"""Text hygiene shared by HTTP schemas, commands and the property compiler.

Submitted text must be storable (PostgreSQL text and jsonb reject NUL and lone surrogates) and
must not smuggle terminal/log control sequences. Single-line fields reject every C0 control
character (U+0000..U+001F) and lone surrogates; multi-line fields (long_text values and
descriptions) additionally allow TAB, LF and CR.
"""

from __future__ import annotations

import re
from typing import Annotated, Final

from pydantic import AfterValidator
from pydantic_core import PydanticCustomError

_SINGLE_LINE: Final = re.compile("[\u0000-\u001f\ud800-\udfff]")
_MULTI_LINE: Final = re.compile("[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff]")

INVALID_CHARACTERS: Final = "invalid_characters"


def has_invalid_characters(value: str, *, multiline: bool = False) -> bool:
    return (_MULTI_LINE if multiline else _SINGLE_LINE).search(value) is not None


def _single(value: str | None) -> str | None:
    if value is not None and has_invalid_characters(value):
        raise PydanticCustomError(INVALID_CHARACTERS, "Text contains invalid characters.")
    return value


def _multi(value: str | None) -> str | None:
    if value is not None and has_invalid_characters(value, multiline=True):
        raise PydanticCustomError(INVALID_CHARACTERS, "Text contains invalid characters.")
    return value


# Use inside Annotated[str, ..., NoControl]; tolerant of None for optional query parameters.
NoControl: Final = AfterValidator(_single)
NoControlMultiline: Final = AfterValidator(_multi)

SafeStr = Annotated[str, NoControl]
