import { useMutation, useQuery } from "@tanstack/react-query"
import { RotateCw } from "lucide-react"

import { api, unwrap } from "@/api/client"
import { errorMessage } from "@/api/problem"
import { Button } from "@/components/ui/button"
import { workspaceKeys } from "@/features/workspaces/api"

import { AnswerCard } from "./AiPanel"
import { OctopusAiIcon } from "./OctopusAiIcon"

const prompt = (name: string) =>
  `Give me a short overview of ${name}: who or what it is, its most important relationships and interactions, ` +
  "recent and upcoming events, what the notes say, and anything still unknown. Keep it brief and cite what you use."

/**
 * Octopus AI overview of one record, on request. It asks the same read-only chat agent as the AI panel,
 * scoped to this record, and is not saved to the chat history. It never changes the graph.
 */
export function EntitySummary({ workspaceId, nodeId, name }: { workspaceId: string; nodeId: string; name: string }) {
  const scope = { path: { workspace_id: workspaceId } }
  const status = useQuery({
    queryKey: [...workspaceKeys.all(workspaceId), "ai", "status"],
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/ai/status", { params: scope })),
  })
  const summary = useMutation({
    mutationFn: () => unwrap(api.POST("/api/v1/workspaces/{workspace_id}/ai/chat", {
      params: scope,
      body: { request: prompt(name), request_id: crypto.randomUUID(), focus_node_id: nodeId, selection_id: nodeId },
    })),
    gcTime: 0,
  })
  if (status.data?.provider !== "anthropic") return null
  const result = summary.data

  if (!result && !summary.isPending && !summary.isError) {
    return (
      <Button type="button" size="sm" variant="outline" className="w-fit gap-1.5" onClick={() => summary.mutate()}>
        <OctopusAiIcon className="size-4" /> Summarize with Octopus AI
      </Button>
    )
  }
  return (
    <section aria-label={`Octopus AI overview of ${name}`} aria-busy={summary.isPending} className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold"><OctopusAiIcon className="size-4" /> Overview</h3>
        {!summary.isPending ? (
          <Button type="button" size="icon-sm" variant="ghost" aria-label="Summarize again" title="Summarize again" onClick={() => summary.mutate()}>
            <RotateCw aria-hidden />
          </Button>
        ) : null}
      </div>
      {summary.isPending ? <p role="status" className="animate-pulse text-sm text-muted-foreground">Octopus AI is reading {name}…</p> : null}
      {summary.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(summary.error)}</p> : null}
      {result?.kind === "answer" ? <AnswerCard workspaceId={workspaceId} answer={result.answer} /> : null}
      {result?.kind === "message" ? <p className="rounded-lg border bg-background p-3 text-sm">{result.message}</p> : null}
      {result?.kind === "draft" ? <p className="text-sm text-muted-foreground">Octopus AI proposed a change instead of a summary. Review it under Change Sets.</p> : null}
    </section>
  )
}
