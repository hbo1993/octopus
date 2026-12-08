"""HTTP request/response schemas (strict: unknown fields rejected)."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, StringConstraints

from octopus.modules.workspaces.models import DataFlag, Role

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
    data_flag: Literal["synthetic"]  # CP1 offers synthetic only


class WorkspaceSummary(BaseModel):
    id: UUID
    name: str
    data_flag: DataFlag
    role: Role


class WorkspaceOut(WorkspaceSummary):
    version: int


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
