import { useNavigate } from "@tanstack/react-router"
import { useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { toast } from "sonner"

import { errorMessage, isApiError } from "@/api/problem"
import type { Node } from "@/api/types"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { SOURCE_TYPE_LABEL } from "@/features/claims/labels"

import { entityKeys, useDeleteNode, useNodeImpact } from "./api"

function evidenceItems(n: number) {
  return `${n} item${n === 1 ? "" : "s"}`
}

function relationships(n: number) {
  return `${n} relationship${n === 1 ? "" : "s"}`
}

export const STALE_PREVIEW_COPY = "This entity changed since the preview. Review the updated list."

/**
 * Hard delete (error correction). Renders the server's impact preview and sends back its fingerprint;
 * if anything changed in between, the server answers `preview_stale` (or `version_conflict`) and the
 * preview is refreshed so the user confirms exactly what will be deleted.
 */
export function DeleteEntityDialog({
  workspaceId,
  node,
  open,
  onOpenChange,
  onDeleted,
}: {
  workspaceId: string
  node: Pick<Node, "id" | "display_name">
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Where to go after deleting; the default opens the Entities list. */
  onDeleted?: () => void
}) {
  const impact = useNodeImpact(workspaceId, node.id, { enabled: open })
  const remove = useDeleteNode(workspaceId)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [stale, setStale] = useState(false)

  const close = (next: boolean) => {
    if (remove.isPending) return
    if (!next) {
      setStale(false)
      remove.reset()
    }
    onOpenChange(next)
  }

  const confirm = () => {
    if (!impact.data) return
    const { version, fingerprint } = impact.data
    setStale(false)
    remove.mutate(
      { node: { id: node.id, version }, fingerprint },
      {
        onSuccess: async () => {
          toast.success(`${node.display_name} deleted`)
          onOpenChange(false)
          if (onDeleted) onDeleted()
          else await navigate({ to: "/w/$workspaceId/entities", params: { workspaceId } })
          queryClient.removeQueries({ queryKey: entityKeys.detail(workspaceId, node.id), exact: true })
        },
        onError: (error) => {
          const changed =
            (isApiError(error, "confirmation_required") && error.code === "preview_stale") || isApiError(error, "version_conflict")
          if (changed) {
            setStale(true)
            remove.reset()
            void impact.refetch()
          }
        },
      },
    )
  }

  const data = impact.data
  const usedAsContext = data?.context_relationship_count ?? 0
  const hidden = data ? data.relationship_count - data.relationships.length : 0
  const mutationError = remove.error && !stale ? errorMessage(remove.error) : null

  return (
    <AlertDialog open={open} onOpenChange={close}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {node.display_name} permanently?</AlertDialogTitle>
          <AlertDialogDescription>
            Deleting is for correcting mistakes. The entity, its property values, every relationship below and their evidence
            are removed and can't be restored. To keep the history, archive it instead.
          </AlertDialogDescription>
        </AlertDialogHeader>

        {stale ? (
          <Alert role="status">
            <AlertDescription>{STALE_PREVIEW_COPY}</AlertDescription>
          </Alert>
        ) : null}

        {impact.isPending || impact.isFetching ? (
          <div role="status" aria-label="Loading relationships" className="flex flex-col gap-2">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        ) : impact.error ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center gap-2">
              Couldn't load what this delete affects. {errorMessage(impact.error)}
              <Button size="sm" variant="outline" onClick={() => void impact.refetch()}>
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        ) : data ? (
          <div className="flex flex-col gap-2 text-sm">
            <h3 className="font-medium">Relationships ({data.relationship_count})</h3>
            {data.relationships.length === 0 ? (
              <p className="text-muted-foreground">No relationships.</p>
            ) : (
              <ul aria-label="Relationships to delete" className="max-h-56 overflow-y-auto rounded-md border">
                {data.relationships.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-2 border-b px-3 py-1.5 last:border-b-0">
                    <span className="min-w-0 break-words">
                      {r.label} {r.other.display_name}
                    </span>
                    {r.lifecycle === "archived" ? <Badge variant="outline">Archived</Badge> : null}
                  </li>
                ))}
              </ul>
            )}
            {hidden > 0 ? <p className="text-muted-foreground">and {relationships(hidden)} more not shown.</p> : null}
            {data.evidence_count === 0 ? (
              <p className="text-muted-foreground">Evidence: none recorded</p>
            ) : (
              <>
                <h3 className="font-medium">{`Evidence: ${evidenceItems(data.evidence_count)}, deleted with it`}</h3>
                <ul aria-label="Evidence to delete" className="max-h-40 overflow-y-auto rounded-md border">
                  {data.evidence.map((e) => (
                    <li key={`${e.id}-${e.target.id}`} className="border-b px-3 py-1.5 break-words last:border-b-0">
                      {e.title ?? `${SOURCE_TYPE_LABEL[e.source_type]} (untitled)`}
                    </li>
                  ))}
                </ul>
                {data.evidence_count > data.evidence.length ? (
                  <p className="text-muted-foreground">and {evidenceItems(data.evidence_count - data.evidence.length)} more not shown.</p>
                ) : null}
              </>
            )}
            {data.note_count ? (
              <h3 className="font-medium">{`Notes: ${data.note_count} ${data.note_count === 1 ? "note" : "notes"}, deleted with it`}</h3>
            ) : null}
            {usedAsContext > 0 ? (
              <Alert role="status">
                <AlertDescription>
                  This entity is the context of {relationships(usedAsContext)}. Change or delete them first.
                </AlertDescription>
              </Alert>
            ) : null}
          </div>
        ) : null}

        {mutationError ? (
          <p role="alert" className="text-sm text-destructive">
            {mutationError}
          </p>
        ) : null}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel>
          {data && !impact.error ? (
            <AlertDialogAction
              variant="destructive"
              disabled={remove.isPending || impact.isFetching || usedAsContext > 0}
              onClick={(event) => {
                event.preventDefault()
                confirm()
              }}
            >
              {remove.isPending
                ? "Deleting…"
                : data.relationship_count === 0
                  ? "Delete entity"
                  : `Delete entity and ${relationships(data.relationship_count)}`}
            </AlertDialogAction>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
