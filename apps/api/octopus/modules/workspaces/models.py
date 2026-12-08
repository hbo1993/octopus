"""Workspace domain types. Persistence is plain SQL in commands/queries (RLS-scoped)."""

from __future__ import annotations

from typing import Final, Literal

from octopus.modules.commands.policy import Role

DataFlag = Literal["synthetic", "real"]
MembershipChangeKind = Literal["add", "change_role", "remove"]
NOTIFICATION_MEMBER_ADDED: Final = "membership.added"

__all__ = ["NOTIFICATION_MEMBER_ADDED", "DataFlag", "MembershipChangeKind", "Role"]
