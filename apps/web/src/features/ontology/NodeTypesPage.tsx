import { Archive, ChevronRight, Pencil, Plus, RotateCcw, Shapes } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import { errorMessage, isApiError } from "@/api/problem"
import type { NodeType, PropertyDef } from "@/api/types"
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
import { TypeIcon } from "@/components/TypeIcon"
import { isKnownIcon } from "@/lib/iconLabels"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useWorkspace } from "@/features/workspaces/api"
import { iconInk } from "@/graph/reactflow/icons"

import { useNodeTypes, useSetNodeTypeArchived } from "./api"
import { datatypeLabel } from "./datatypes"
import { NodeTypeDialog } from "./NodeTypeDialog"
import { ParticipantsEditor } from "./ParticipantsEditor"
import { PropertyDefDialog } from "./PropertyDefDialog"

function TypeChip({ nodeType }: { nodeType: NodeType }) {
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-md border text-sm font-semibold text-white"
      style={{ backgroundColor: nodeType.color ?? "var(--muted-foreground)", color: iconInk(nodeType.color) }}
    >
      {isKnownIcon(nodeType.icon) ? (
        <TypeIcon iconKey={nodeType.icon} />
      ) : (
        nodeType.label.trim().charAt(0).toUpperCase() || "?"
      )}
    </span>
  )
}

function PropertyRow({ property, onEdit, label }: { property: PropertyDef; onEdit?: () => void; label: string }) {
  const options = property.options.filter((o) => !o.deprecated).length
  return (
    <li className="flex items-center gap-3 px-3 py-2 text-sm">
      <div className="min-w-0 flex-1">
        <span className="font-medium">{property.label}</span>{" "}
        <span className="font-mono text-xs text-fg-faint">{property.key}</span>
      </div>
      <span className="text-muted-foreground">
        {datatypeLabel(property.datatype)}
        {property.options.length ? ` · ${options} option${options === 1 ? "" : "s"}` : ""}
      </span>
      {property.required_for_complete ? <Badge variant="secondary">Required</Badge> : null}
      {property.is_personal_data ? <Badge variant="outline">Personal data</Badge> : null}
      {onEdit ? (
        <Button variant="ghost" size="icon-sm" aria-label={`Edit property ${property.label} of ${label}`} onClick={onEdit}>
          <Pencil aria-hidden />
        </Button>
      ) : null}
    </li>
  )
}

export function NodeTypesPage({ workspaceId }: { workspaceId: string }) {
  const workspace = useWorkspace(workspaceId)
  const [showArchived, setShowArchived] = useState(false)
  const nodeTypes = useNodeTypes(workspaceId, { includeArchived: showArchived })
  const setArchived = useSetNodeTypeArchived(workspaceId)
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<NodeType | null>(null)
  const [addingTo, setAddingTo] = useState<NodeType | null>(null)
  const [editingProperty, setEditingProperty] = useState<{ nodeType: NodeType; property: PropertyDef } | null>(null)
  const [archiving, setArchiving] = useState<NodeType | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  if (isApiError(nodeTypes.error, "unauthenticated")) return <RedirectingState />
  if (isApiError(nodeTypes.error, "not_found")) return <NotFoundState />
  if (isApiError(nodeTypes.error, "forbidden_action"))
    return <PermissionDeniedState title="You can't view node types">Ask an administrator for access.</PermissionDeniedState>

  const canEdit = workspace.data?.role === "admin"
  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })

  const confirmArchive = () => {
    if (!archiving) return
    const target = archiving
    const archive = target.archived_at === null
    setArchived.mutate(
      { nodeType: target, archive },
      {
        onSuccess: () => toast.success(`${target.label} ${archive ? "archived" : "restored"}`),
        onError: (error) => toast.error(errorMessage(error)),
        onSettled: () => setArchiving(null),
      },
    )
  }

  let body
  if (nodeTypes.error) body = <ErrorState error={nodeTypes.error} onRetry={() => void nodeTypes.refetch()} />
  else if (nodeTypes.isPending) body = <TableSkeleton label="Loading node types" />
  else if (nodeTypes.data.length === 0)
    body = (
      <EmptyState
        icon={Shapes}
        title="No node types yet"
        actions={
          canEdit ? (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus aria-hidden /> New node type
            </Button>
          ) : null
        }
      >
        {canEdit
          ? "Define the kinds of things you want to track, such as organisations, people or systems."
          : "An administrator hasn't defined any node types yet."}
      </EmptyState>
    )
  else
    body = (
      <ul className="flex flex-col gap-2" aria-label="Node types">
        {nodeTypes.data.map((nt) => {
          const isOpen = expanded.has(nt.id)
          const archived = nt.archived_at !== null
          const panelId = `props-${nt.id}`
          const count = nt.properties.length
          return (
            <li key={nt.id} className="overflow-hidden rounded-xl border bg-card">
              <div className="flex items-center gap-3 px-3 py-2.5">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  aria-label={`${isOpen ? "Hide" : "Show"} properties of ${nt.label}`}
                  onClick={() => toggle(nt.id)}
                >
                  <ChevronRight aria-hidden className={isOpen ? "rotate-90 transition-transform" : "transition-transform"} />
                </Button>
                <TypeChip nodeType={nt} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{nt.label}</span>
                    {archived ? <Badge variant="outline">Archived</Badge> : null}
                    {nt.is_association ? <Badge variant="outline">Association</Badge> : null}
                  </div>
                  <span className="font-mono text-xs text-fg-faint">{nt.key}</span>
                </div>
                <span className="tabular text-sm text-muted-foreground">
                  {count} {count === 1 ? "property" : "properties"}
                </span>
                {canEdit ? (
                  <div className="flex gap-0.5">
                    <Button variant="ghost" size="icon-sm" aria-label={`Edit ${nt.label}`} onClick={() => setEditing(nt)}>
                      <Pencil aria-hidden />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`${archived ? "Restore" : "Archive"} ${nt.label}`}
                      onClick={() => setArchiving(nt)}
                    >
                      {archived ? <RotateCcw aria-hidden /> : <Archive aria-hidden />}
                    </Button>
                  </div>
                ) : null}
              </div>
              {isOpen ? (
                <div id={panelId} className="border-t bg-surface-1">
                  {nt.description ? <p className="px-3 pt-2 text-sm text-muted-foreground">{nt.description}</p> : null}
                  {count === 0 ? (
                    <p className="px-3 py-3 text-sm text-muted-foreground">No properties yet.</p>
                  ) : (
                    <ul className="divide-y" aria-label={`Properties of ${nt.label}`}>
                      {[...nt.properties]
                        .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0))
                        .map((p) => (
                          <PropertyRow
                            key={p.id}
                            property={p}
                            label={nt.label}
                            onEdit={canEdit ? () => setEditingProperty({ nodeType: nt, property: p }) : undefined}
                          />
                        ))}
                    </ul>
                  )}
                  {canEdit ? (
                    <div className="border-t px-3 py-2">
                      <Button size="sm" variant="outline" aria-label={`Add property to ${nt.label}`} onClick={() => setAddingTo(nt)}>
                        <Plus aria-hidden /> Add property
                      </Button>
                    </div>
                  ) : null}
                  {nt.is_association ? <ParticipantsEditor workspaceId={workspaceId} nodeType={nt} /> : null}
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
            Node types
            {nodeTypes.data ? (
              <span className="tabular ml-2 text-sm font-normal text-muted-foreground">{nodeTypes.data.length}</span>
            ) : null}
          </h1>
          <p className="text-sm text-muted-foreground">
            {canEdit
              ? "Define the kinds of things in this workspace and the fields each one carries."
              : "The kinds of things in this workspace. Only administrators can change them."}
          </p>
        </div>
        {canEdit ? (
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus aria-hidden /> New node type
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
          <NodeTypeDialog workspaceId={workspaceId} open={creating} onOpenChange={setCreating} />
          {editing ? (
            <NodeTypeDialog workspaceId={workspaceId} nodeType={editing} open onOpenChange={(open) => !open && setEditing(null)} />
          ) : null}
          {addingTo ? (
            <PropertyDefDialog
              workspaceId={workspaceId}
              nodeType={addingTo}
              open
              onOpenChange={(open) => !open && setAddingTo(null)}
            />
          ) : null}
          {editingProperty ? (
            <PropertyDefDialog
              workspaceId={workspaceId}
              nodeType={editingProperty.nodeType}
              property={editingProperty.property}
              open
              onOpenChange={(open) => !open && setEditingProperty(null)}
            />
          ) : null}
        </>
      ) : null}

      <AlertDialog open={archiving !== null} onOpenChange={(open) => !open && setArchiving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {archiving?.archived_at ? "Restore" : "Archive"} {archiving?.label ?? "node type"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {archiving?.archived_at
                ? "New items of this type can be created again."
                : "No new items of this type can be created. Existing items stay readable and editable. You can restore it later."}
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
