import { Link } from "@tanstack/react-router"
import { Archive, Network, Plus } from "lucide-react"
import { useMemo, useState } from "react"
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
import { Button } from "@/components/ui/button"
import { MutationAlert } from "@/features/ontology/MutationAlert"
import { Skeleton } from "@/components/ui/skeleton"

import { graphHref, useNodeRelationships, useSetRelationshipArchived, type NodeRelationship } from "./api"
import { ConnectDialog } from "./ConnectDialog"
import { TypeChip } from "./TypeChip"

export function RelationshipsSection({
  workspaceId,
  node,
  canEdit,
}: {
  workspaceId: string
  node: NodeSummary
  canEdit: boolean
}) {
  const query = useNodeRelationships(workspaceId, node.id)
  const archive = useSetRelationshipArchived(workspaceId)
  const [connecting, setConnecting] = useState(false)
  const [pending, setPending] = useState<NodeRelationship | null>(null)
  const readOnly = node.lifecycle === "archived"
  const editable = canEdit && !readOnly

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
                    <span className="ml-auto flex items-center gap-1">
                      {/* Plain anchor: the graph route is added with the graph view. */}
                      <a
                        href={graphHref(workspaceId, r.other.id)}
                        aria-label={`Open ${r.other.display_name} in graph`}
                        className="rounded px-2 py-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                      >
                        Open in graph
                      </a>
                      {editable ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Archive relationship with ${r.other.display_name}`}
                          onClick={() => setPending(r)}
                        >
                          <Archive aria-hidden />
                        </Button>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {editable && connecting ? <ConnectDialog workspaceId={workspaceId} from={node} open onOpenChange={setConnecting} /> : null}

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
              It is hidden from lists and the graph. Nothing is deleted, and you can restore it later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <MutationAlert error={archive.error} onReload={() => void query.refetch().then(() => setPending(null))} />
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
