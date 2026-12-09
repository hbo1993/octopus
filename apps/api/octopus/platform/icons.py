"""Curated node type icon keys (lucide names), loaded from the one committed source.

``fixtures/validation/icon_keys.json`` is shared with the web client (``src/graph/iconSet.ts``),
which renders the same keys inline and as same-origin SVG files. Growing the set means adding to
that JSON and running ``pnpm --dir apps/web bench:icons``.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Final, cast

ICON_KEYS_PATH: Final = Path(__file__).resolve().parents[4] / "fixtures/validation/icon_keys.json"


def _load() -> tuple[str, ...]:
    raw = cast("object", json.loads(ICON_KEYS_PATH.read_text(encoding="utf-8")))
    if not isinstance(raw, list) or not all(isinstance(k, str) for k in cast("list[object]", raw)):
        raise RuntimeError("icon_keys.json must be a list of strings")
    return tuple(cast("list[str]", raw))


ICON_KEYS_ORDERED: Final[tuple[str, ...]] = _load()
ICON_KEYS: Final[frozenset[str]] = frozenset(ICON_KEYS_ORDERED)
