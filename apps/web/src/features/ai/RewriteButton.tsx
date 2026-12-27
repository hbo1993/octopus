import { useMutation, useQuery } from "@tanstack/react-query"
import { useState } from "react"

import { api, unwrap } from "@/api/client"
import { errorMessage } from "@/api/problem"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { workspaceKeys } from "@/features/workspaces/api"

import { OctopusAiIcon } from "./OctopusAiIcon"

export type RewriteKind = "note" | "event" | "client" | "text"

const LABEL = "Rewrite with Octopilot: factual and concise"

/** Whether a model (or the local stand-in) can rewrite text; the button hides otherwise. */
function useRewriteAvailable(workspaceId: string) {
  const status = useQuery({
    queryKey: [...workspaceKeys.all(workspaceId), "ai", "status"],
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/ai/status", { params: { path: { workspace_id: workspaceId } } })),
  })
  return status.data !== undefined && status.data.provider !== "disabled"
}

/**
 * Rewrites the draft text of a note or an event, factual and concise. Only text comes back: the
 * field is replaced and stays editable, "Undo" restores the original, and nothing is saved until
 * the user saves the form through the usual command.
 */
export function RewriteButton({
  workspaceId,
  kind,
  value,
  onChange,
  recordName,
}: {
  workspaceId: string
  kind: RewriteKind
  value: string
  onChange: (text: string) => void
  recordName?: string
}) {
  const available = useRewriteAvailable(workspaceId)
  const [original, setOriginal] = useState<string | null>(null)
  const rewrite = useMutation({
    mutationFn: (text: string) =>
      unwrap(api.POST("/api/v1/workspaces/{workspace_id}/ai/rewrite", {
        params: { path: { workspace_id: workspaceId } },
        body: { kind, text, ...(recordName ? { record_name: recordName.slice(0, 200) } : {}) },
      })),
    gcTime: 0,
  })
  if (!available) return null
  const text = value.trim()
  return (
    <span className="inline-flex items-center gap-1.5">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button type="button" size="icon-sm" variant="ghost" aria-label={LABEL} disabled={!text || rewrite.isPending}
            onClick={() => {
              const before = value
              rewrite.mutate(text, {
                onSuccess: (out) => {
                  setOriginal((kept) => kept ?? before)
                  onChange(out.text)
                },
              })
            }}>
            <OctopusAiIcon className={`size-4${rewrite.isPending ? " animate-pulse" : ""}`} />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{LABEL}</TooltipContent>
      </Tooltip>
      {rewrite.isPending ? <span role="status" className="text-xs text-muted-foreground">Rewriting…</span> : null}
      {original !== null && !rewrite.isPending ? (
        <button type="button" className="text-xs underline underline-offset-2 hover:text-foreground"
          onClick={() => {
            onChange(original)
            setOriginal(null)
          }}>
          Undo
        </button>
      ) : null}
      {rewrite.isError ? <span role="alert" className="text-xs text-destructive">{errorMessage(rewrite.error)}</span> : null}
    </span>
  )
}

const EVENT_LABEL = "Write the subject and description with Octopilot: factual and concise"

/**
 * One Octopilot button for an event's subject and description: the description (or, without one, the
 * subject) becomes a short title-like subject, and the description is rewritten factual and concise.
 * Only text comes back; "Undo" restores both fields, and nothing is saved until the form is saved.
 */
export function EventRewriteButton({
  workspaceId,
  subject,
  description,
  onChange,
}: {
  workspaceId: string
  subject: string
  /** null when the event type has no description field. */
  description: string | null
  onChange: (subject: string, description: string | null) => void
}) {
  const available = useRewriteAvailable(workspaceId)
  const [original, setOriginal] = useState<{ subject: string; description: string | null } | null>(null)
  const call = (kind: RewriteKind, text: string) =>
    unwrap(api.POST("/api/v1/workspaces/{workspace_id}/ai/rewrite", {
      params: { path: { workspace_id: workspaceId } },
      body: { kind, text },
    })).then((out) => out.text)
  const rewrite = useMutation({
    mutationFn: async ({ subjectSource, body }: { subjectSource: string; body: string }) => {
      const [nextSubject, nextBody] = await Promise.all([call("event", subjectSource), body ? call("text", body) : Promise.resolve(null)])
      return { subject: nextSubject, description: nextBody }
    },
    gcTime: 0,
  })
  if (!available) return null
  const body = description?.trim() ?? ""
  const source = body || subject.trim()
  return (
    <span className="inline-flex items-center gap-1.5">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button type="button" size="icon-sm" variant="ghost" aria-label={EVENT_LABEL} disabled={!source || rewrite.isPending}
            onClick={() => {
              const before = { subject, description }
              rewrite.mutate({ subjectSource: source, body }, {
                onSuccess: (out) => {
                  setOriginal((kept) => kept ?? before)
                  onChange(out.subject, out.description ?? description)
                },
              })
            }}>
            <OctopusAiIcon className={`size-4${rewrite.isPending ? " animate-pulse" : ""}`} />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{EVENT_LABEL}</TooltipContent>
      </Tooltip>
      {rewrite.isPending ? <span role="status" className="text-xs text-muted-foreground">Writing…</span> : null}
      {original !== null && !rewrite.isPending ? (
        <button type="button" className="text-xs underline underline-offset-2 hover:text-foreground"
          onClick={() => {
            onChange(original.subject, original.description)
            setOriginal(null)
          }}>
          Undo
        </button>
      ) : null}
      {rewrite.isError ? <span role="alert" className="text-xs text-destructive">{errorMessage(rewrite.error)}</span> : null}
    </span>
  )
}
