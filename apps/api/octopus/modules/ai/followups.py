"""Resolve chat follow-ups against the user's most recent Change Set."""

import re

from octopus.modules.ai.proposals import _key, _node, _task_due_on, _trim, proposal_receipt
from octopus.modules.ai.schemas import (
    ChatClarification,
    ChatDraft,
    ChatDraftExplanation,
    DraftContext,
    DraftGraphSource,
)
from octopus.modules.changesets.schemas import AddOpportunity, AddTask
from octopus.modules.changesets.service import (
    ReviseTaskDraft,
    get_change_set,
    handle_revise_task_draft,
)
from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.workspaces.queries import get_workspace
from octopus.platform.errors import ForbiddenAction, NotFound, ValidationFailed

_REQUEST = r"(?:(?:can|could|would) you |please )?"
_TASK = r"(?P<task>that task|(?:the )?task(?: .+?)?|it)"
_ASSIGN = re.compile(
    rf"{_REQUEST}(?:assign|reassign) {_TASK} to (?P<value>.+?)(?: instead)?",
    re.IGNORECASE,
)
_DUE = re.compile(
    rf"{_REQUEST}(?:make {_TASK} due(?: on)?|set (?:the )?due date (?:for|of) "
    r"(?P<due_task>that task|(?:the )?task(?: .+?)?|it) to) (?P<value>.+?)(?: instead)?",
    re.IGNORECASE,
)
_EXPLAIN = re.compile(
    rf"{_REQUEST}(?:(?:show|tell) me |explain )?why (?:did you |you )?"
    r"(?:suggest|propose|suggested|proposed) "
    r"(?P<target>that opportunity|(?:the )?opportunity(?: .+?)?|it)",
    re.IGNORECASE,
)


def _target_name(ref: str, noun: str) -> str | None:
    if _key(ref) in ("it", noun, f"the {noun}", f"that {noun}"):
        return None
    return _key(_trim(re.sub(rf"^(?:the )?{noun} ", "", ref, flags=re.IGNORECASE)))


async def draft_follow_up(
    ctx: WorkspaceContext, message: str, context: DraftContext | None
) -> ChatDraft | ChatDraftExplanation | ChatClarification | None:
    line = message.rstrip("?.!")
    assignment = _ASSIGN.fullmatch(line)
    due = _DUE.fullmatch(line)
    explanation = _EXPLAIN.fullmatch(line)
    if not (assignment or due or explanation):
        return None

    workspace = await get_workspace(ctx)
    if workspace.data_flag != "synthetic":
        raise ForbiddenAction()
    if (assignment or due) and workspace.role not in ("admin", "editor"):
        raise ForbiddenAction()
    if context is None:
        return ChatClarification(message="Draft a task or opportunity in this chat first.")

    proposal = await get_change_set(ctx, context.change_set_id)
    if proposal.proposed_by != ctx.user_id or proposal.source not in (
        "ai_command",
        "ai_inference",
        "capture_text",
    ):
        raise NotFound()

    if explanation:
        name = _target_name(explanation["target"], "opportunity")
        candidates = [
            item
            for item in proposal.items
            if isinstance(item, AddOpportunity)
            and (name is None or _key(item.display_name) == name)
        ]
        if len(candidates) != 1:
            return ChatClarification(
                message=(
                    "Name the opportunity you want me to explain."
                    if len(candidates) > 1
                    else "I couldn't find that opportunity in the last Change Set."
                )
            )
        opportunity = candidates[0]
        sources: list[DraftGraphSource] = []
        if opportunity.suggestion:
            for ref in (opportunity.suggestion.topic, opportunity.suggestion.sponsor):
                if (
                    ref
                    and ref.id in proposal.labels.nodes
                    and all(source.id != ref.id for source in sources)
                ):
                    sources.append(DraftGraphSource(id=ref.id, label=proposal.labels.nodes[ref.id]))
            reason = (
                "The notes identify a pain point and name a potential sponsor or an upcoming "
                "decision for this entity. That makes it a candidate for follow-up."
            )
        elif opportunity.source_span:
            reason = "The meeting notes include a decision to create this opportunity."
        else:
            reason = "You requested this opportunity in chat."
        return ChatDraftExplanation(
            title=opportunity.display_name,
            message=reason,
            passages=list(
                dict.fromkeys(
                    span.quote
                    for span in [opportunity.source_span, *opportunity.supporting_spans]
                    if span
                )
            ),
            sources=sources,
            open_questions=opportunity.suggestion.open_questions if opportunity.suggestion else [],
        )

    if proposal.status != "draft":
        return ChatClarification(message="That Change Set has already been reviewed.")
    edit = assignment or due
    assert edit is not None
    reference = edit["task"] or edit["due_task"]
    name = _target_name(reference, "task")
    tasks = [
        item
        for item in proposal.items
        if isinstance(item, AddTask) and (name is None or _key(item.title) == name)
    ]
    if len(tasks) != 1:
        return ChatClarification(
            message=(
                "Name the draft task you want to change."
                if len(tasks) > 1
                else "I couldn't find that task in the last Change Set."
            )
        )
    try:
        assignee = await _node(ctx, edit["value"]) if assignment else None
        due_on = _task_due_on(edit["value"]) if due else None
    except ValidationFailed as error:
        return ChatClarification(message=error.detail or "Confirm the assignee or due date.")

    result = await dispatch(
        ctx.model_copy(update={"origin": "ai"}),
        ReviseTaskDraft(
            id=proposal.id,
            fingerprint=context.fingerprint,
            task_item_id=tasks[0].id,
            assignee=assignee,
            due_on=due_on,
        ),
        handle_revise_task_draft,
    )
    return ChatDraft(draft=proposal_receipt(result.value))
