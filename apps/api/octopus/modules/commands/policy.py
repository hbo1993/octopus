"""Single declarative command policy table (SEC01). Keys are command names."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final, Literal

Role = Literal["viewer", "editor", "admin"]
ROLES: Final[tuple[Role, ...]] = ("viewer", "editor", "admin")
ROLE_RANK: Final[dict[Role, int]] = {"viewer": 0, "editor": 1, "admin": 2}

AiExposure = Literal["direct_eligible", "changeset_only", "confirmation", "manual_only"]


@dataclass(frozen=True)
class Policy:
    required_role: Role | Literal["org_creator"]
    ai_exposure: AiExposure


POLICY: Final[dict[str, Policy]] = {
    "workspace.create": Policy(required_role="org_creator", ai_exposure="manual_only"),
    "membership.add": Policy(required_role="admin", ai_exposure="manual_only"),
    "membership.change_role": Policy(required_role="admin", ai_exposure="manual_only"),
    "membership.remove": Policy(required_role="admin", ai_exposure="manual_only"),
}


def role_allows(role: Role | None, required: Role | Literal["org_creator"]) -> bool:
    if required == "org_creator" or role is None:
        return False
    return ROLE_RANK[role] >= ROLE_RANK[required]
