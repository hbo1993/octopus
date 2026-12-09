import { Archive, Link2, Pencil, Plus, RotateCcw } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import { errorMessage, isApiError } from "@/api/problem"
import type { RelationshipType } from "@/api/types"
import {
  EmptyState,
  ErrorState,
  NotFoundState,
  PermissionDeniedState,
  RedirectingState,
  TableSkeleton,
} from "@/components/states/States"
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
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useWorkspace } from "@/features/workspaces/api"

import { useRelationshipTypes, useSetRelationshipTypeArchived } from "./api"
import { RelationshipSentence } from "./EndpointPicker"
import { ruleSummary } from "./rules"
import { RelationshipTypeDialog } from "./RelationshipTypeDialog"

export function RelationshipTypesPage({ workspaceId }: { workspaceId: string }) {
  const workspace = useWorkspace(workspaceId)
  const [showArchived, setShowArchived] = useState(false)
  const types = useRelationshipTypes(workspaceId, { includeArchived: showArchived })
  const setArchived = useSetRelationshipTypeArchived(workspaceId)
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<RelationshipType | null>(null)
  const [archiving, setArchiving] = useState<RelationshipType | null>(null)

  if (isApiError(types.error, "unauthenticated")) return <RedirectingState />
  if (isApiError(types.error, "not_found")) return <NotFoundState />
  if (isApiError(types.error, "forbidden_action"))
    return (
      <PermissionDeniedState title="You can't view relationship types">Ask an administrator for access.</PermissionDeniedState>
    )

  const canEdit = workspace.data?.role === "admin"

  const confirmArchive = () => {
    if (!archiving) return
    const target = archiving
    const archive = target.archived_at === null
    setArchived.mutate(
      { relationshipType: target, archive },
      {
        onSuccess: () => {
          toast.success(`${target.label} ${archive ? "archived" : "restored"}`)
          setArchiving(null)
        },
        // Keep the confirmation open on error so the admin can retry or cancel.
        onError: (error) => toast.error(errorMessage(error)),
      },
    )
  }

  let body
  if (types.error) body = <ErrorState error={types.error} onRetry={() => void types.refetch()} />
  else if (types.isPending) body = <TableSkeleton label="Loading relationship types" />
  else if (types.data.length === 0)
    body = (
      <EmptyState
        icon={Link2}
        title="No relationship types yet"
        actions={
          canEdit ? (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus aria-hidden /> New relationship type
            </Button>
          ) : null
        }
      >
        {canEdit
          ? "Define how things can be linked, such as “leads”, “reports to” or “depends on”."
          : "An administrator hasn't defined any relationship types yet."}
      </EmptyState>
    )
  else
    body = (
      <ul className="flex flex-col gap-2" aria-label="Relationship types">
        {types.data.map((rt) => {
          const archived = rt.archived_at !== null
          return (
            <li key={rt.id} className="flex items-center gap-3 rounded-xl border bg-card px-3 py-2.5">
              <span
                aria-hidden
                className="size-3 shrink-0 rounded-full border"
                style={{ backgroundColor: rt.color ?? "var(--muted-foreground)" }}
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-medium">{rt.label}</span>
                  {rt.is_symmetric ? <Badge variant="secondary">Symmetric</Badge> : null}
                  {archived ? <Badge variant="outline">Archived</Badge> : null}
                  <span className="font-mono text-xs text-fg-faint">{rt.key}</span>
                </div>
                <RelationshipSentence
                  sourceNames={rt.source_types ? rt.source_types.map((t) => t.label) : null}
                  targetNames={rt.target_types ? rt.target_types.map((t) => t.label) : null}
                  forwardLabel={rt.forward_label}
                  inverseLabel={rt.inverse_label}
                  symmetric={rt.is_symmetric}
                />
                <p data-testid={`relationship-rules-${rt.id}`} className="text-xs text-muted-foreground">
                  {ruleSummary(rt).join(" · ")}
                </p>
              </div>
              {canEdit ? (
                <div className="flex gap-0.5">
                  <Button variant="ghost" size="icon-sm" aria-label={`Edit ${rt.label}`} onClick={() => setEditing(rt)}>
                    <Pencil aria-hidden />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`${archived ? "Restore" : "Archive"} ${rt.label}`}
                    onClick={() => setArchiving(rt)}
                  >
                    {archived ? <RotateCcw aria-hidden /> : <Archive aria-hidden />}
                  </Button>
                </div>
              ) : null}
            </li>
          )
        })}
      </ul>
    )

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-6 py-8">
      <header className="flex items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-fg-faint">Admin</p>
          <h1 className="text-3xl font-bold tracking-tight">
            Relationship types
            {types.data ? (
              <span className="tabular ml-2 text-sm font-normal text-muted-foreground">{types.data.length}</span>
            ) : null}
          </h1>
          <p className="text-sm text-muted-foreground">
            {canEdit
              ? "Define how things in this workspace can be linked, and which types each end allows."
              : "How things in this workspace can be linked. Only administrators can change them."}
          </p>
        </div>
        {canEdit ? (
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus aria-hidden /> New relationship type
          </Button>
        ) : null}
      </header>

      <label className="flex w-fit items-center gap-2 text-sm text-muted-foreground">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={showArchived}
          onChange={(e) => setShowArchived(e.target.checked)}
        />
        Show archived
      </label>

      {body}

      {canEdit ? (
        <>
          <RelationshipTypeDialog workspaceId={workspaceId} open={creating} onOpenChange={setCreating} />
          {editing ? (
            <RelationshipTypeDialog
              workspaceId={workspaceId}
              relationshipType={editing}
              open
              onOpenChange={(open) => !open && setEditing(null)}
            />
          ) : null}
        </>
      ) : null}

      <AlertDialog open={archiving !== null} onOpenChange={(open) => !open && setArchiving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {archiving?.archived_at ? "Restore" : "Archive"} {archiving?.label ?? "relationship type"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {archiving?.archived_at
                ? "New relationships of this type can be created again."
                : "No new relationships of this type can be created. Existing relationships stay. You can restore it later."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault()
                confirmArchive()
              }}
              disabled={setArchived.isPending}
            >
              {setArchived.isPending ? "Working…" : archiving?.archived_at ? "Restore" : "Archive"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
