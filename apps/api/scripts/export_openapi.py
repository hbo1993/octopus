"""Write the OpenAPI snapshot consumed by apps/web (openapi-typescript). No DB access needed."""

from __future__ import annotations

import json
import sys
from pathlib import Path

API_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(API_DIR))

from octopus.main import create_app  # noqa: E402


def main() -> None:
    spec = create_app().openapi()
    out = API_DIR / "openapi.json"
    out.write_text(json.dumps(spec, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"wrote {out.relative_to(API_DIR.parents[1])}")


if __name__ == "__main__":
    main()
