"""HTTP request/response schemas (strict: unknown fields rejected)."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from octopus.modules.client.service import MAX_CREATION_ENTRIES, ClientEntryIn
from octopus.modules.workspaces.models import Role

WorkspaceName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
]
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
Email = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        to_lower=True,
        min_length=3,
        max_length=320,
        pattern=r"^[^@\s]+@[^@\s]+$",
    ),
]


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CreateWorkspaceIn(_In):
    name: WorkspaceName
    client_entries: list[ClientEntryIn] = Field(
        default_factory=list,
        max_length=MAX_CREATION_ENTRIES,
        description="Optional client entries to add when the workspace is created.",
    )


class WorkspaceSummary(BaseModel):
    id: UUID
    name: str
    role: Role


class SelfNodeRef(BaseModel):
    id: UUID
    display_name: str


class WorkspaceOut(WorkspaceSummary):
    version: int
    self_node: SelfNodeRef | None = Field(
        default=None,
        description=(
            "The graph node that represents you in this workspace; null until you pick or create "
            "one. Every member can see who represents whom."
        ),
    )
    team_group: str = Field(description="Default group for the team's own people.")
    can_delete: bool = Field(
        description="True only for an administrator who created this workspace: they alone may "
        "delete it."
    )


class DeleteWorkspaceIn(_In):
    confirm_name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = Field(
        description="The exact workspace name, typed to confirm the permanent delete."
    )


class LinkSelfNodeIn(_In):
    node_id: UUID | None = Field(description="The node that represents you; null unlinks it.")


class AddMemberIn(_In):
    email: Email
    role: Role
    reason: Reason


class ChangeRoleIn(_In):
    role: Role


class MemberOut(BaseModel):
    user_id: UUID
    email: str
    display_name: str
    role: Role
    added_at: datetime
    node_id: UUID | None = Field(
        default=None,
        description="The graph node that represents this member, if linked. Every member can see "
        "who represents whom.",
    )


class AuditItem(BaseModel):
    id: UUID
    occurred_at: datetime
    actor_id: UUID
    actor_kind: Literal["user", "ai_for_user"]
    command: str
    target_ids: list[UUID]
    field_keys: list[str]


class AuditPage(BaseModel):
    items: list[AuditItem]
    next_cursor: str | None
