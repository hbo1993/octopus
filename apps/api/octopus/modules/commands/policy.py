"""Single declarative command policy table (SEC01). Keys are command names."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final, Literal

Role = Literal["viewer", "editor", "admin"]
ROLES: Final[tuple[Role, ...]] = ("viewer", "editor", "admin")
ROLE_RANK: Final[dict[Role, int]] = {"viewer": 0, "editor": 1, "admin": 2}

Lock = Literal["key_share", "share", "update"]
AiExposure = Literal["direct_eligible", "changeset_only", "confirmation", "manual_only"]


@dataclass(frozen=True)
class Policy:
    required_role: Role | Literal["org_creator"]
    ai_exposure: AiExposure
    # Workspace row lock dispatch() takes before resolving the caller's role:
    # - "update" (governance: membership/roles) = FOR UPDATE, serializes against everything.
    # - "share" (graph writes) = FOR SHARE. It conflicts with the plain UPDATE of
    #   workspace.ontology_revision (FOR NO KEY UPDATE) that every ontology command performs,
    #   so a graph write and an ontology change on one workspace never run concurrently, and
    #   whichever goes second sees the other's committed result (READ COMMITTED).
    # - "key_share" (default) = FOR KEY SHARE: conflicts only with FOR UPDATE (governance), so
    #   the role read still sees any committed membership change.
    lock: Lock = "key_share"


POLICY: Final[dict[str, Policy]] = {
    "change_set.stage": Policy(required_role="editor", ai_exposure="manual_only", lock="share"),
    "change_set.edit": Policy(required_role="editor", ai_exposure="manual_only", lock="share"),
    "change_set.revise_task_draft": Policy(
        required_role="editor", ai_exposure="changeset_only", lock="share"
    ),
    "change_set.apply": Policy(required_role="editor", ai_exposure="manual_only", lock="update"),
    "change_set.undo": Policy(required_role="editor", ai_exposure="manual_only", lock="update"),
    "workspace.create": Policy(required_role="org_creator", ai_exposure="manual_only"),
    # Permanent delete of the whole workspace: admin here, and the handler (plus the
    # ws_delete_app RLS policy) further requires the workspace's creator. Never an AI tool.
    "workspace.delete": Policy(required_role="admin", ai_exposure="manual_only", lock="update"),
    "workspace.seed_demo": Policy(required_role="admin", ai_exposure="manual_only", lock="update"),
    "membership.add": Policy(required_role="admin", ai_exposure="manual_only", lock="update"),
    "membership.change_role": Policy(
        required_role="admin", ai_exposure="manual_only", lock="update"
    ),
    "membership.remove": Policy(required_role="admin", ai_exposure="manual_only", lock="update"),
    # A member's own representing node: their own row only (RLS), never another member's.
    "membership.link_self_node": Policy(
        required_role="viewer", ai_exposure="manual_only", lock="update"
    ),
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
            "create_relationship_type",
            "update_relationship_type",
            "archive_relationship_type",
            "restore_relationship_type",
            "add_participant_def",
            "update_participant_def",
        )
    },
    # Permanent delete of a property and all its values, and reordering a type's properties:
    # admin only, never an AI tool, never staged in a Change Set. The delete also needs the
    # impact preview's fingerprint; the database function re-checks the admin role.
    "ontology.delete_property_def": Policy(required_role="admin", ai_exposure="manual_only"),
    "ontology.reorder_property_defs": Policy(required_role="admin", ai_exposure="manual_only"),
    "graph.update_group": Policy(required_role="admin", ai_exposure="manual_only", lock="update"),
    # Groups proposed by workspace bootstrap are created only after an administrator reviews
    # and confirms the schema (ADR-0015); there is no direct AI path.
    "graph.create_group": Policy(required_role="admin", ai_exposure="confirmation"),
    # Group categories are schema: admin only, never an AI tool. Create is confirmation so the
    # reviewed import (ADR-0015) can add the default "Company" category; update takes the write
    # lock because record validation reads the types a category applies to.
    "graph.create_group_category": Policy(
        required_role="admin", ai_exposure="confirmation", lock="share"
    ),
    "graph.update_group_category": Policy(
        required_role="admin", ai_exposure="manual_only", lock="update"
    ),
    # Event channels (ADR-0026) are schema: admin only, manual only, never an AI tool and never
    # staged in a Change Set. The write lock serializes them with graph writes, which read
    # whether a channel is archived.
    **{
        f"graph.{name}": Policy(required_role="admin", ai_exposure="manual_only", lock="update")
        for name in ("create_event_channel", "update_event_channel", "reorder_event_channels")
    },
    # Bootstrap schema apply: the administrator's explicit confirmation of a reviewed proposal.
    "bootstrap.apply_schema": Policy(
        required_role="admin", ai_exposure="manual_only", lock="update"
    ),
    "graph.create_opportunity": Policy(
        required_role="editor", ai_exposure="confirmation", lock="update"
    ),
    "graph.update_opportunity": Policy(
        required_role="editor", ai_exposure="confirmation", lock="update"
    ),
    "graph.set_medpicc_tags": Policy(
        required_role="editor", ai_exposure="manual_only", lock="share"
    ),
    "graph.create_task": Policy(required_role="editor", ai_exposure="confirmation", lock="share"),
    "graph.update_task": Policy(required_role="editor", ai_exposure="confirmation", lock="share"),
    # Answering an actionable task may merge two records: manual only, never an AI tool.
    "graph.resolve_task": Policy(required_role="editor", ai_exposure="manual_only", lock="share"),
    "graph.merge_nodes": Policy(required_role="editor", ai_exposure="manual_only", lock="share"),
    "graph.add_note": Policy(required_role="editor", ai_exposure="confirmation", lock="share"),
    "graph.update_note": Policy(required_role="editor", ai_exposure="confirmation", lock="share"),
    "graph.archive_note": Policy(required_role="editor", ai_exposure="confirmation", lock="share"),
    # Notes on a relationship instance: written by hand only (no AI tool yet).
    "graph.add_relationship_note": Policy(
        required_role="editor", ai_exposure="manual_only", lock="share"
    ),
    "graph.archive_relationship_note": Policy(
        required_role="editor", ai_exposure="manual_only", lock="share"
    ),
    # Client entries (ADR-0022): workspace-level context, not graph facts; independent of the
    # ontology, so the lightest workspace lock. Row locks on the entries serialize edits.
    # Adds take the workspace row lock so the 50-entry limit and positions hold under concurrency.
    "client.add_entry": Policy(required_role="editor", ai_exposure="confirmation", lock="update"),
    "client.update_entry": Policy(required_role="editor", ai_exposure="confirmation"),
    "client.archive_entry": Policy(required_role="editor", ai_exposure="confirmation"),
    # Entity commands: editors act directly; archive/restore need confirmation when AI-driven.
    "graph.create_node": Policy(
        required_role="editor", ai_exposure="direct_eligible", lock="share"
    ),
    # ADR-0006: overwrite/clear paths must never be direct-executed by AI. The M2 policy
    # engine must classify overwrite/clear per call (or split this command) before any AI
    # tool is registered for it.
    "graph.update_node": Policy(
        required_role="editor", ai_exposure="direct_eligible", lock="share"
    ),
    "graph.archive_node": Policy(required_role="editor", ai_exposure="confirmation", lock="share"),
    "graph.restore_node": Policy(required_role="editor", ai_exposure="confirmation", lock="share"),
    # Hard delete (error correction, spec 4.2/5.9): explicit preview + confirmation always; the
    # command itself refuses to run without the impact preview's fingerprint.
    "graph.delete_node": Policy(required_role="editor", ai_exposure="confirmation", lock="share"),
    "graph.create_relationship": Policy(
        required_role="editor", ai_exposure="direct_eligible", lock="share"
    ),
    "graph.archive_relationship": Policy(
        required_role="editor", ai_exposure="confirmation", lock="share"
    ),
    "graph.restore_relationship": Policy(
        required_role="editor", ai_exposure="confirmation", lock="share"
    ),
    # Spec 4.2 "Archive / end relationship": editors; AI only behind preview + confirmation.
    "graph.end_relationship": Policy(
        required_role="editor", ai_exposure="confirmation", lock="share"
    ),
    # Every field a correction changes overwrites an existing claim (ADR-0006: never direct).
    "graph.update_relationship": Policy(
        required_role="editor", ai_exposure="confirmation", lock="share"
    ),
    # Hard delete (error correction, spec 4.2): explicit preview + confirmation always.
    "graph.delete_relationship": Policy(
        required_role="editor", ai_exposure="confirmation", lock="share"
    ),
    # Spec 4.2 "Change verification or claim type of an existing claim": editors; AI only behind
    # preview + confirmation (plan M1.6 decision 3). PO must review.
    "graph.update_claim": Policy(required_role="editor", ai_exposure="confirmation", lock="share"),
    # Reconfirm asserts the claim still holds, so it is never inferred (decision 4). PO must
    # review.
    "graph.reconfirm_claim": Policy(
        required_role="editor", ai_exposure="confirmation", lock="share"
    ),
    # Spec 4.2 "Create/edit ... evidence": an add/fill action (plan M1.6 decision 5). M2 taint
    # rules stage it whenever the turn read untrusted free text. PO must review.
    "graph.attach_evidence": Policy(
        required_role="editor", ai_exposure="direct_eligible", lock="share"
    ),
}


def role_allows(role: Role | None, required: Role | Literal["org_creator"]) -> bool:
    if required == "org_creator" or role is None:
        return False
    return ROLE_RANK[role] >= ROLE_RANK[required]
