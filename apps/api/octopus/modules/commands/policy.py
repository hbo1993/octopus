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
    # Governance commands change membership/roles. dispatch() takes the workspace row lock
    # FOR UPDATE before resolving the caller's role, serializing them per workspace; other
    # commands take FOR KEY SHARE, which still waits for any in-flight governance change.
    governance: bool = False


POLICY: Final[dict[str, Policy]] = {
    "workspace.create": Policy(required_role="org_creator", ai_exposure="manual_only"),
    "membership.add": Policy(required_role="admin", ai_exposure="manual_only", governance=True),
    "membership.change_role": Policy(
        required_role="admin", ai_exposure="manual_only", governance=True
    ),
    "membership.remove": Policy(required_role="admin", ai_exposure="manual_only", governance=True),
    # Schema changes: admin only; AI may only propose them behind explicit preview/confirmation.
    **{
        f"ontology.{name}": Policy(required_role="admin", ai_exposure="confirmation")
        for name in (
            "create_node_type",
            "update_node_type",
            "archive_node_type",
            "restore_node_type",
            "add_property_def",
            "update_property_def",
        )
    },
    # Entity commands: editors act directly; archive/restore need confirmation when AI-driven.
    "graph.create_node": Policy(required_role="editor", ai_exposure="direct_eligible"),
    "graph.update_node": Policy(required_role="editor", ai_exposure="direct_eligible"),
    "graph.archive_node": Policy(required_role="editor", ai_exposure="confirmation"),
    "graph.restore_node": Policy(required_role="editor", ai_exposure="confirmation"),
}


def role_allows(role: Role | None, required: Role | Literal["org_creator"]) -> bool:
    if required == "org_creator" or role is None:
        return False
    return ROLE_RANK[role] >= ROLE_RANK[required]
