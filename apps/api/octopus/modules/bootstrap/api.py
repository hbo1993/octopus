"""HTTP routes for workspace bootstrap from a file."""

from asyncio import timeout
from uuid import UUID

from fastapi import APIRouter, Request, Response

from octopus.modules.ai.anthropic import ProviderUnavailable
from octopus.modules.ai.budget import PilotBudget
from octopus.modules.ai.service import AiUnavailable
from octopus.modules.bootstrap.create import BootstrapCreateIn, create_graph
from octopus.modules.bootstrap.provider import BootstrapExtractor
from octopus.modules.bootstrap.service import (
    BootstrapApplyIn,
    BootstrapCreateRunIn,
    BootstrapDecisionsIn,
    BootstrapProposalIn,
    BootstrapRunOut,
    BootstrapRunSummary,
    BootstrapStageOut,
    BootstrapVersionIn,
    advance,
    apply_schema,
    create_run,
    decide,
    delete_run,
    get_run,
    list_runs,
    stage_next,
    update_proposal,
)
from octopus.modules.identity.deps import CsrfProtected
from octopus.modules.workspaces.api import Member

# One section: a first reading (Claude allows 55 s) plus a second one capped at 60 s.
STEP_SECONDS = 125

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/bootstrap", tags=["bootstrap"])


def _extractor(request: Request) -> BootstrapExtractor | None:
    if request.app.state.llm_mode == "disabled":
        return None
    provider = request.app.state.llm_provider
    if isinstance(provider, PilotBudget) and provider.bootstrap_extractor is not None:
        return provider
    return None


@router.get("")
async def runs(ctx: Member, response: Response) -> list[BootstrapRunSummary]:
    response.headers["Cache-Control"] = "no-store"
    return await list_runs(ctx)


@router.post("", dependencies=[CsrfProtected])
async def start(
    body: BootstrapCreateRunIn, ctx: Member, request: Request, response: Response
) -> BootstrapRunOut:
    response.headers["Cache-Control"] = "no-store"
    return await create_run(ctx, body, _extractor(request))


@router.get("/{run_id}")
async def run(run_id: UUID, ctx: Member, response: Response) -> BootstrapRunOut:
    response.headers["Cache-Control"] = "no-store"
    return await get_run(ctx, run_id)


@router.delete("/{run_id}", dependencies=[CsrfProtected], status_code=204)
async def remove(run_id: UUID, ctx: Member) -> None:
    await delete_run(ctx, run_id)


@router.post("/{run_id}/advance", dependencies=[CsrfProtected])
async def next_section(
    run_id: UUID, body: BootstrapVersionIn, ctx: Member, request: Request, response: Response
) -> BootstrapRunOut:
    response.headers["Cache-Control"] = "no-store"
    try:
        async with timeout(STEP_SECONDS):
            return await advance(ctx, run_id, body, _extractor(request))
    except ProviderUnavailable:
        raise AiUnavailable("Claude could not read this section. Try again.") from None
    except TimeoutError:
        raise AiUnavailable("This section took too long. Try again.") from None


@router.put("/{run_id}/proposal", dependencies=[CsrfProtected])
async def edit(
    run_id: UUID, body: BootstrapProposalIn, ctx: Member, response: Response
) -> BootstrapRunOut:
    response.headers["Cache-Control"] = "no-store"
    return await update_proposal(ctx, run_id, body)


@router.post("/{run_id}/schema", dependencies=[CsrfProtected])
async def schema(
    run_id: UUID, body: BootstrapApplyIn, ctx: Member, response: Response
) -> BootstrapRunOut:
    response.headers["Cache-Control"] = "no-store"
    return await apply_schema(ctx, run_id, body)


@router.post("/{run_id}/decisions", dependencies=[CsrfProtected])
async def decisions(
    run_id: UUID, body: BootstrapDecisionsIn, ctx: Member, response: Response
) -> BootstrapRunOut:
    response.headers["Cache-Control"] = "no-store"
    return await decide(ctx, run_id, body)


@router.post("/{run_id}/stage", dependencies=[CsrfProtected])
async def stage(
    run_id: UUID, body: BootstrapVersionIn, ctx: Member, response: Response
) -> BootstrapStageOut:
    response.headers["Cache-Control"] = "no-store"
    return await stage_next(ctx, run_id, body)


@router.post("/{run_id}/create", dependencies=[CsrfProtected])
async def create(
    run_id: UUID, body: BootstrapCreateIn, ctx: Member, response: Response
) -> BootstrapRunOut:
    """Apply the reviewed import in one go; what the file leaves missing becomes tasks."""
    response.headers["Cache-Control"] = "no-store"
    return await create_graph(ctx, run_id, body)
