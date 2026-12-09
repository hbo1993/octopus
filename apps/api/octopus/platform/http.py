"""Small HTTP helpers shared by routers."""

from __future__ import annotations

import re
from typing import Final

from fastapi import Request

from octopus.platform.errors import ValidationFailed

_IF_MATCH: Final = re.compile(r'^"([0-9]{1,9})"$')


def parse_if_match(request: Request) -> int:
    """Parse ``If-Match: "<version>"`` (plain quoted integer; weak ``W/`` tags are rejected)."""
    match = _IF_MATCH.fullmatch(request.headers.get("if-match", ""))
    if match is None:
        raise ValidationFailed("If-Match required")
    return int(match.group(1))
