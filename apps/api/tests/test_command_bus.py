from __future__ import annotations

import re
import uuid
from typing import ClassVar

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import (
    Command,
    CommandResult,
    Handler,
    WorkspaceContext,
    dispatch,
)
from octopus.platform.audit import append_audit
from octopus.platform.errors import ForbiddenAction, NotFound, VersionConflict
from tests.helpers import OwnerDB


class RenameProbe(Command):
    """Test-only command reusing an admin-level policy key."""

    name: ClassVar[str] = "membership.change_role"
    new_name: str


class Boom(RuntimeError):
    pass


def _ctx(ws: uuid.UUID | None, user: uuid.UUID) -> WorkspaceContext:
    return WorkspaceContext(workspace_id=ws, user_id=user, role=None, request_id="req-test-1")


async def _rename(session: AsyncSession, ctx: WorkspaceContext, cmd: RenameProbe) -> CommandResult:
    assert ctx.workspace_id is not None
    await session.execute(
        text("UPDATE workspace SET name = :n, version = version + 1 WHERE id = :id"),
        {"n": cmd.new_name, "id": ctx.workspace_id},
    )
    return CommandResult(value=None, target_ids=[ctx.workspace_id], field_keys=["name"])


async def _rename_then_fail(
    session: AsyncSession, ctx: WorkspaceContext, cmd: RenameProbe
) -> CommandResult:
    await _rename(session, ctx, cmd)
    raise Boom


async def test_dispatch_writes_audit_in_same_transaction(owner_db: OwnerDB) -> None:
    admin = await owner_db.insert_user("admin@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Original", admin)

    with pytest.raises(Boom):
        await dispatch(
            _ctx(ws, admin), RenameProbe(new_name="Synthetic Changed"), _rename_then_fail
        )
    rows = await owner_db.fetch("SELECT name FROM workspace WHERE id = :ws", {"ws": ws}, ws)
    assert rows[0]["name"] == "Synthetic Original"
    assert await owner_db.fetch("SELECT id FROM audit_event", workspace_id=ws) == []

    await dispatch(_ctx(ws, admin), RenameProbe(new_name="Synthetic Changed"), _rename)
    rows = await owner_db.fetch("SELECT name FROM workspace WHERE id = :ws", {"ws": ws}, ws)
    assert rows[0]["name"] == "Synthetic Changed"
    audits = await owner_db.fetch("SELECT * FROM audit_event", workspace_id=ws)
    assert len(audits) == 1
    event = audits[0]
    assert event["command"] == "membership.change_role"
    assert event["actor_id"] == admin
    assert event["actor_kind"] == "user"
    assert event["source"] == "manual"
    assert event["target_ids"] == [ws]
    assert event["field_keys"] == ["name"]
    assert event["request_id"] == "req-test-1"


async def test_dispatch_denies_insufficient_role(owner_db: OwnerDB) -> None:
    admin = await owner_db.insert_user("admin@synthetic.test")
    viewer = await owner_db.insert_user("viewer@synthetic.test")
    editor = await owner_db.insert_user("editor@synthetic.test")
    outsider = await owner_db.insert_user("outsider@synthetic.test")
    ws = await owner_db.insert_workspace(
        "Synthetic", admin, members={admin: "admin", viewer: "viewer", editor: "editor"}
    )

    # The role claimed in the context is ignored; it is resolved from membership in the tx.
    for user in (viewer, editor):
        forged = WorkspaceContext(workspace_id=ws, user_id=user, role="admin", request_id="r1")
        with pytest.raises(ForbiddenAction):
            await dispatch(forged, RenameProbe(new_name="Synthetic Hacked"), _rename)
    with pytest.raises(NotFound):
        await dispatch(_ctx(ws, outsider), RenameProbe(new_name="Synthetic Hacked"), _rename)

    rows = await owner_db.fetch("SELECT name FROM workspace WHERE id = :ws", {"ws": ws}, ws)
    assert rows[0]["name"] == "Synthetic"
    assert await owner_db.fetch("SELECT id FROM audit_event", workspace_id=ws) == []


ALLOWED_AUDIT_COLUMNS = {
    "workspace_id": "uuid",
    "id": "uuid",
    "occurred_at": "timestamp with time zone",
    "actor_id": "uuid",
    "actor_kind": "text",
    "approver_id": "uuid",
    "source": "text",
    "command": "text",
    "target_ids": "ARRAY:_uuid",
    "field_keys": "ARRAY:_text",
    "request_id": "text",
}


async def test_audit_contains_no_values(owner_db: OwnerDB) -> None:
    columns = await owner_db.fetch(
        "SELECT column_name, data_type, udt_name FROM information_schema.columns "
        "WHERE table_schema = 'public' AND table_name = 'audit_event'"
    )
    found = {
        c["column_name"]: c["data_type"]
        + (":" + c["udt_name"] if c["data_type"] == "ARRAY" else "")
        for c in columns
    }
    assert found == ALLOWED_AUDIT_COLUMNS

    admin = await owner_db.insert_user("admin@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic", admin)
    sentinel = "SENTINEL_VALUE_7f3a"
    await dispatch(_ctx(ws, admin), RenameProbe(new_name=sentinel), _rename)
    audits = await owner_db.fetch(
        "SELECT a::text AS t, field_keys FROM audit_event a", workspace_id=ws
    )
    assert audits and all(sentinel not in a["t"] for a in audits)
    for a in audits:
        assert all(re.fullmatch(r"[a-z_]+", k) for k in a["field_keys"])


async def test_append_audit_rejects_value_like_field_keys(owner_db: OwnerDB) -> None:
    from octopus.platform.db import workspace_session

    admin = await owner_db.insert_user("admin@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic", admin)
    with pytest.raises(ValueError, match="field key"):
        async with workspace_session(ws, admin) as s:
            await append_audit(s, _ctx(ws, admin), "workspace.create", [ws], ["Alice Smith"])


def test_lock_modes_in_policy() -> None:
    from octopus.modules.commands.policy import POLICY

    for name, policy in POLICY.items():
        if name == "graph.create_group":
            assert policy.lock == "key_share", name
        elif name in (
            "graph.create_opportunity",
            "graph.update_opportunity",
            "graph.update_group",
            "graph.update_group_category",
            "graph.create_event_channel",
            "graph.update_event_channel",
            "graph.reorder_event_channels",
        ):
            assert policy.lock == "update", name
        elif name.startswith("graph.") or name in (
            "change_set.stage",
            "change_set.edit",
            "change_set.revise_task_draft",
        ):
            assert policy.lock == "share", name  # must conflict with ontology_revision updates
        elif name.startswith("membership.") or name in (
            "workspace.seed_demo",
            "workspace.delete",
            "bootstrap.apply_schema",
            "change_set.apply",
            "change_set.undo",
            "client.add_entry",
        ):
            assert policy.lock == "update", name
        else:
            assert policy.lock == "key_share", name


def _rename_then_raise(sqlstate: str) -> Handler[RenameProbe]:
    async def handler(
        session: AsyncSession, ctx: WorkspaceContext, cmd: RenameProbe
    ) -> CommandResult:
        await _rename(session, ctx, cmd)
        await session.execute(
            text(
                "DO $$ BEGIN RAISE EXCEPTION 'synthetic concurrency failure' "
                f"USING ERRCODE = '{sqlstate}'; END $$"
            )
        )
        raise AssertionError("unreachable")

    return handler


@pytest.mark.parametrize("sqlstate", ["40P01", "40001"])
async def test_deadlock_and_serialization_failure_map_to_version_conflict(
    owner_db: OwnerDB, sqlstate: str
) -> None:
    """A deadlock or serialization failure is a lost race: 409 version_conflict, no retry."""
    admin = await owner_db.insert_user("admin@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Original", admin)

    with pytest.raises(VersionConflict):
        await dispatch(
            _ctx(ws, admin),
            RenameProbe(new_name="Synthetic Changed"),
            _rename_then_raise(sqlstate),
        )
    rows = await owner_db.fetch("SELECT name FROM workspace WHERE id = :ws", {"ws": ws}, ws)
    assert rows[0]["name"] == "Synthetic Original"
    assert await owner_db.fetch("SELECT id FROM audit_event", workspace_id=ws) == []


async def test_other_database_errors_are_not_mapped(owner_db: OwnerDB) -> None:
    from sqlalchemy.exc import DBAPIError

    admin = await owner_db.insert_user("admin@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Original", admin)
    with pytest.raises(DBAPIError):
        await dispatch(
            _ctx(ws, admin),
            RenameProbe(new_name="Synthetic Changed"),
            _rename_then_raise("22012"),  # division_by_zero
        )
