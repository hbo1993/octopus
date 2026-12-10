import { Link } from "@tanstack/react-router"
import { Archive, ArchiveRestore, CalendarX, Network, Pencil, Plus, Trash2 } from "lucide-react"
import { useId, useMemo, useState } from "react"
import { toast } from "sonner"

import { errorMessage, isApiError } from "@/api/problem"
import type { NodeSummary } from "@/api/types"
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
import { Input } from "@/components/ui/input"
import { ClaimDetail, ClaimDetailToggle } from "@/features/claims/ClaimDetail"
import { ClaimEvidence } from "@/features/claims/ClaimEvidence"
import { ClaimHistorySection } from "@/features/claims/HistoryList"
import { ClaimMarks } from "@/features/claims/ClaimMarks"
import { formatDateValue } from "@/features/entities/dates"
import { MutationAlert } from "@/features/ontology/MutationAlert"
import { Skeleton } from "@/components/ui/skeleton"

import { relationshipErrorCopy, useNodeRelationships, useSetRelationshipArchived, type NodeRelationship } from "./api"
import { ConnectDialog } from "./ConnectDialog"
import { DeleteRelationshipDialog } from "./DeleteRelationshipDialog"
import { EditRelationshipDialog } from "./EditRelationshipDialog"
import { EndRelationshipDialog } from "./EndRelationshipDialog"
import { TypeChip } from "./TypeChip"
import { ValidityText } from "./ValidityText"

export function RelationshipsSection({
  workspaceId,
  node,
  canEdit,
}: {
  workspaceId: string
  node: NodeSummary
  canEdit: boolean
}) {
  const readOnly = node.lifecycle === "archived"
  const [showArchived, setShowArchived] = useState(false)
  /** "As of" day (YYYY-MM-DD) on business validity; "" = the current list. */
  const [asOf, setAsOf] = useState("")
  const asOfId = useId()
  const viewingAsOf = Boolean(asOf) && !readOnly
  // An archived entity's relationships are hidden by the server; don't ask for archived rows then. An as-of view
  // lists active relationships only (the server rejects the combination).
  const includeArchived = showArchived && !readOnly && !viewingAsOf
  const query = useNodeRelationships(workspaceId, node.id, includeArchived, viewingAsOf ? asOf : undefined)
  const archive = useSetRelationshipArchived(workspaceId)
  const restore = useSetRelationshipArchived(workspaceId)
  const [connecting, setConnecting] = useState(false)
  const [pending, setPending] = useState<NodeRelationship | null>(null)
  const [ending, setEnding] = useState<NodeRelationship | null>(null)
  const [editing, setEditing] = useState<NodeRelationship | null>(null)
  const [deleting, setDeleting] = useState<NodeRelationship | null>(null)
  const [restoreFailed, setRestoreFailed] = useState<{ row: NodeRelationship; error: unknown } | null>(null)
  /** Relationship rows whose claim detail is open. */
  const [claimOpen, setClaimOpen] = useState<ReadonlySet<string>>(new Set())
  const toggleClaim = (id: string) =>
    setClaimOpen((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const claimRegionId = useId()
  const editable = canEdit && !readOnly

  const restoreRow = (r: NodeRelationship) => {
    setRestoreFailed(null)
    restore.mutate(
      { relationship: r, archive: false, nodeIds: [node.id, r.other.id] },
      {
        onSuccess: () => toast.success("Relationship restored"),
        onError: (error) => setRestoreFailed({ row: r, error }),
      },
    )
  }

  const groups = useMemo(() => {
    const map = new Map<string, NodeRelationship[]>()
    for (const r of query.data ?? []) map.set(r.label, [...(map.get(r.label) ?? []), r])
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [query.data])

  const confirmArchive = () => {
    if (!pending) return
    archive.mutate(
      { relationship: pending, archive: true, nodeIds: [node.id, pending.other.id] },
      {
        onSuccess: () => {
          toast.success("Relationship archived")
          setPending(null)
        },
      },
    )
  }

  return (
    <section aria-labelledby="relationships-heading" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 id="relationships-heading" className="text-lg font-semibold">
          Relationships
        </h2>
        {editable ? (
          <Button size="sm" variant="outline" onClick={() => setConnecting(true)}>
            <Plus aria-hidden /> Connect
          </Button>
        ) : null}
      </div>

      {readOnly ? null : (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <label htmlFor={asOfId}>As of</label>
            <Input id={asOfId} type="date" className="h-8 w-44" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
          </div>
          {viewingAsOf ? null : (
            <label className="flex w-fit items-center gap-2 text-sm text-muted-foreground">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={showArchived}
                onChange={(e) => {
                  setShowArchived(e.target.checked)
                  setRestoreFailed(null)
                }}
              />
              Show archived
            </label>
          )}
        </div>
      )}

      {viewingAsOf ? (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span role="status">Viewing as of {formatDateValue(asOf, "day")}</span>
            <Button size="sm" variant="outline" onClick={() => setAsOf("")}>
              Clear
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {restoreFailed && !isApiError(restoreFailed.error, "unauthenticated") ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>
            Couldn't restore the relationship with {restoreFailed.row.other.display_name}:{" "}
            {relationshipErrorCopy(restoreFailed.error) ?? errorMessage(restoreFailed.error)}
          </AlertDescription>
        </Alert>
      ) : null}

      {query.isPending ? (
        <div aria-busy="true" aria-label="Loading relationships" className="flex flex-col gap-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : query.isError ? (
        isApiError(query.error, "forbidden_action") ? (
          <Alert role="alert">
            <AlertDescription>You don't have access to this entity's relationships.</AlertDescription>
          </Alert>
        ) : (
          <Alert variant="destructive" role="alert">
            <AlertDescription className="flex flex-col gap-2">
              <span>{errorMessage(query.error)}</span>
              <span>
                <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
                  Try again
                </Button>
              </span>
            </AlertDescription>
          </Alert>
        )
      ) : readOnly ? (
        <p className="flex items-center gap-2 rounded-xl border border-dashed px-4 py-6 text-sm text-muted-foreground">
          <Network aria-hidden className="size-4" /> Relationships are hidden while this entity is archived — restore the entity to see
          them.
        </p>
      ) : groups.length === 0 && viewingAsOf ? (
        <p className="flex items-center gap-2 rounded-xl border border-dashed px-4 py-6 text-sm text-muted-foreground">
          <Network aria-hidden className="size-4" /> No recorded relationship was valid on {formatDateValue(asOf, "day")}.
        </p>
      ) : groups.length === 0 ? (
        <p className="flex items-center gap-2 rounded-xl border border-dashed px-4 py-6 text-sm text-muted-foreground">
          <Network aria-hidden className="size-4" /> No relationships recorded yet
          {editable ? ". Use Connect to add the first one." : "."}
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {groups.map(([label, rows]) => (
            <div key={label} role="group" aria-label={label} className="flex flex-col gap-1.5">
              <h3 className="text-sm font-medium text-muted-foreground">{label}</h3>
              <ul className="divide-y rounded-xl border bg-card">
                {rows.map((r) => (
                  <li key={r.id} id={`relationship-${r.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                    <TypeChip label={r.other.type.label} color={r.other.type.color} />
                    <Link
                      to="/w/$workspaceId/entities/$nodeId"
                      params={{ workspaceId, nodeId: r.other.id }}
                      className="font-medium hover:underline"
                    >
                      {r.other.display_name}
                    </Link>
                    <span className="text-xs text-muted-foreground">{r.other.type.label}</span>
                    {r.lifecycle === "archived" ? <Badge variant="outline">Archived</Badge> : null}
                    <ClaimMarks claim={r.claim} density="compact" />
                    <ValidityText validity={r.validity} ended={r.ended} />
                    {r.context ? (
                      <span className="text-xs text-muted-foreground">
                        in{" "}
                        <Link
                          to="/w/$workspaceId/entities/$nodeId"
                          params={{ workspaceId, nodeId: r.context.id }}
                          className="font-medium text-foreground hover:underline"
                        >
                          {r.context.display_name}
                          {r.context.archived ? " (archived)" : ""}
                        </Link>
                      </span>
                    ) : null}
                    {r.possible_duplicate_ids.length > 0 ? (
                      <Link
                        to="/w/$workspaceId/entities/$nodeId"
                        params={{ workspaceId, nodeId: node.id }}
                        hash={`relationship-${r.possible_duplicate_ids[0]}`}
                        onClick={() =>
                          document.getElementById(`relationship-${r.possible_duplicate_ids[0]}`)?.scrollIntoView?.({ block: "center" })
                        }
                        title="Another relationship of this type between the same entities overlaps in time"
                      >
                        <Badge variant="outline">Possible duplicate</Badge>
                      </Link>
                    ) : null}
                    {r.as_of_certainty === "possible" ? (
                      <>
                        <Badge variant="outline">Uncertain on this day</Badge>
                        <span className="sr-only">Its dates are unknown or too coarse to tell whether it held on this day.</span>
                      </>
                    ) : null}
                    <span className="ml-auto flex items-center gap-1">
                      <ClaimDetailToggle
                        label={`${r.label} ${r.other.display_name}`}
                        expanded={claimOpen.has(r.id)}
                        controls={`${claimRegionId}-${r.id}`}
                        onToggle={() => toggleClaim(r.id)}
                      />
                      <Link
                        to="/w/$workspaceId/graph"
                        params={{ workspaceId }}
                        search={{ focus: r.other.id }}
                        aria-label={`Open ${r.other.display_name} in graph`}
                        className="rounded px-2 py-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                      >
                        Open in graph
                      </Link>
                      {editable && r.lifecycle === "archived" ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Restore relationship with ${r.other.display_name}`}
                          disabled={restore.isPending}
                          onClick={() => restoreRow(r)}
                        >
                          <ArchiveRestore aria-hidden /> Restore
                        </Button>
                      ) : editable ? (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Edit relationship with ${r.other.display_name}`}
                            title="Edit: correct its dates or context"
                            onClick={() => setEditing(r)}
                          >
                            <Pencil aria-hidden />
                          </Button>
                          {"date" in r.validity.to ? null : (
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`End relationship with ${r.other.display_name}`}
                              title="End: it stopped being true"
                              onClick={() => setEnding(r)}
                            >
                              <CalendarX aria-hidden />
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Archive relationship with ${r.other.display_name}`}
                            onClick={() => setPending(r)}
                          >
                            <Archive aria-hidden />
                          </Button>
                        </>
                      ) : null}
                      {editable ? (
                        // Error correction, kept apart from End and Archive (UI_DESIGN 3d).
                        <span className="ml-1 flex items-center border-l pl-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-destructive hover:text-destructive"
                            aria-label={`Delete relationship with ${r.other.display_name}`}
                            title="Delete: it was entered in error"
                            onClick={() => setDeleting(r)}
                          >
                            <Trash2 aria-hidden />
                          </Button>
                        </span>
                      ) : null}
                    </span>
                    {claimOpen.has(r.id) ? (
                      <div className="basis-full">
                        <ClaimDetail
                          id={`${claimRegionId}-${r.id}`}
                          workspaceId={workspaceId}
                          claimRef={{ kind: "relationship", id: r.id }}
                          claim={r.claim}
                          ownerVersion={r.version}
                          label={`${r.label} ${r.other.display_name}`}
                          canEdit={editable}
                        >
                          <ClaimEvidence
                            workspaceId={workspaceId}
                            owner={{ kind: "relationship", id: r.id }}
                            claimRef={{ kind: "relationship", id: r.id }}
                            claim={r.claim}
                            label={`${r.label} ${r.other.display_name}`}
                            canAttach={editable}
                          />
                          <ClaimHistorySection workspaceId={workspaceId} owner={{ kind: "relationship", id: r.id }} currentClaims={{ [r.id]: r.claim }} />
                        </ClaimDetail>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {editable && connecting ? <ConnectDialog workspaceId={workspaceId} from={node} open onOpenChange={setConnecting} /> : null}

      {editable && ending ? (
        <EndRelationshipDialog
          workspaceId={workspaceId}
          relationship={ending}
          subjectName={node.display_name}
          onClose={() => setEnding(null)}
          onReload={() => void query.refetch()}
        />
      ) : null}

      {editable && editing ? (
        <EditRelationshipDialog
          workspaceId={workspaceId}
          relationship={editing}
          subject={node}
          onClose={() => setEditing(null)}
          onReload={() => void query.refetch()}
        />
      ) : null}

      {editable && deleting ? (
        <DeleteRelationshipDialog
          workspaceId={workspaceId}
          relationship={deleting}
          subject={node}
          onClose={() => setDeleting(null)}
          onReload={() => void query.refetch()}
        />
      ) : null}

      <AlertDialog open={pending !== null} onOpenChange={(o) => {
          if (!o) {
            setPending(null)
            archive.reset()
          }
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive this relationship?</AlertDialogTitle>
            <AlertDialogDescription>
              {pending ? `${node.display_name} ${pending.label} ${pending.other.display_name}. ` : ""}
              It is hidden from lists and the graph. Nothing is deleted: use “Show archived” to find and restore it later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <MutationAlert
            error={archive.error}
            onReload={() =>
              void query.refetch().then(() => {
                archive.reset()
                setPending(null)
              })
            }
          />
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={archive.isPending}
              onClick={(event) => {
                event.preventDefault()
                confirmArchive()
              }}
            >
              {archive.isPending ? "Working…" : "Archive"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
