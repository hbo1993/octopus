import { RotateCw } from "lucide-react"

import { errorMessage } from "@/api/problem"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

import { AnswerCard } from "./AiPanel"
import { OctopusAiIcon } from "./OctopusAiIcon"
import type { EntitySummaryState } from "./summary"

/** The small Octopilot icon in the inspector header; hover says what it does. */
export function SummarizeButton({ state }: { state: EntitySummaryState }) {
  if (!state.available) return null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" size="icon-sm" variant="ghost" className="shrink-0" aria-label="Summarize with Octopilot"
          disabled={state.summary.isPending} onClick={() => state.summary.mutate()}>
          <OctopusAiIcon className="size-5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>Summarize with Octopilot</TooltipContent>
    </Tooltip>
  )
}

/** The overview, once asked for. */
export function EntitySummary({ state, workspaceId, name }: { state: EntitySummaryState; workspaceId: string; name: string }) {
  const { summary } = state
  const result = summary.data
  if (!result && !summary.isPending && !summary.isError) return null
  return (
    <section aria-label={`Octopilot overview of ${name}`} aria-busy={summary.isPending} className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold"><OctopusAiIcon className="size-4" /> Overview</h3>
        {!summary.isPending ? (
          <Button type="button" size="icon-sm" variant="ghost" aria-label="Summarize again" title="Summarize again" onClick={() => summary.mutate()}>
            <RotateCw aria-hidden />
          </Button>
        ) : null}
      </div>
      {summary.isPending ? <p role="status" className="animate-pulse text-sm text-muted-foreground">Octopilot is reading {name}…</p> : null}
      {summary.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(summary.error)}</p> : null}
      {result?.kind === "answer" ? <AnswerCard workspaceId={workspaceId} answer={result.answer} /> : null}
      {result?.kind === "message" ? <p className="rounded-lg border bg-background p-3 text-sm">{result.message}</p> : null}
      {result?.kind === "draft" ? <p className="text-sm text-muted-foreground">Octopilot proposed a change instead of a summary. Review it under Change Sets.</p> : null}
    </section>
  )
}
