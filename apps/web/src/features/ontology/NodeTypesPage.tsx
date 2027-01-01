import { Archive, ArrowDown, ArrowUp, ChevronRight, Eye, Pencil, Plus, RotateCcw, Shapes, Trash2 } from "lucide-react"
import { isNoColor, typeBadgeStyle } from "@/graph/iconSet"
import { Link } from "@tanstack/react-router"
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
import { Page, PageHeader } from "@/components/layout/Page"
import { OPPORTUNITY_KEY } from "@/features/opportunities/style"
import { sortDefs } from "@/features/entities/defs"
import { categoriesFor, useGroupCategories, type GroupCategory } from "@/features/groups/api"
import { useWorkspace } from "@/features/workspaces/api"
import { iconInk } from "@/graph/reactflow/icons"

import { useNodeTypes, useReorderProperties, useSetNodeTypeArchived, useUpdateNodeType } from "./api"
import { datatypeLabel } from "./datatypes"
import { DeletePropertyDialog } from "./DeletePropertyDialog"
import { NodeTypeDialog } from "./NodeTypeDialog"
import { EventChannelsSection } from "@/features/channels/EventChannelsSection"
import { ParticipantsEditor } from "./ParticipantsEditor"
import { PropertyDefDialog } from "./PropertyDefDialog"

function TypeChip({ nodeType }: { nodeType: NodeType }) {
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-md border text-sm font-semibold text-white"
      style={{ ...typeBadgeStyle(nodeType.color, "var(--muted-foreground)"), color: isNoColor(nodeType.color) ? "var(--fg)" : iconInk(nodeType.color) }}
    >
      {isKnownIcon(nodeType.icon) ? (
        <TypeIcon iconKey={nodeType.icon} />
      ) : (
        nodeType.label.trim().charAt(0).toUpperCase() || "?"
      )}
    </span>
  )
}

type RowActions = {
  /** Show the field as Display 1 or 2, or (null) stop showing it. */
  onSetDisplay: (slot: 1 | 2 | null) => void
  onEdit: () => void
  onDelete: () => void
  onMoveUp?: () => void
  onMoveDown?: () => void
  moving: boolean
  displaying: boolean
}

/** Which line of a record's label on the graph a field is shown on: 1 is the name, 2 the line under it. */
function DisplayTag({ line }: { line: 1 | 2 }) {
  const hint = line === 1 ? "Shown as the record's label on the graph" : "Shown under the label on the graph"
  return (
    <Badge variant="outline" title={hint} aria-label={`Display ${line}: ${hint}`} className="gap-1 border-primary/40 text-primary">
      <Eye aria-hidden className="size-3" /> Display {line}
    </Badge>
  )
}

/** The record's own name (Subject for events and milestones): always there, always Display 1. */
function NameRow({ nodeType }: { nodeType: NodeType }) {
  const subject = nodeType.is_event || nodeType.is_milestone
  const primary = nodeType.properties.find((p) => p.id === nodeType.primary_display_property_id)
  return (
    <li className="flex items-center gap-3 px-3 py-2 text-sm">
      <div className="min-w-0 flex-1">
        <span className="font-medium">{subject ? "Subject" : "Name"}</span>
        {primary ? <span className="text-muted-foreground"> · kept equal to {primary.label}</span> : null}
      </div>
      {primary ? null : <DisplayTag line={1} />}
      <span className="text-muted-foreground">Short text</span>
      <Badge variant="secondary">Required</Badge>
    </li>
  )
}

function PropertyRow({ property, actions, label, display }: { property: PropertyDef; actions?: RowActions; label: string; display?: 1 | 2 }) {
  const options = property.options.filter((o) => !o.deprecated).length
  return (
    <li className="group flex items-center gap-3 px-3 py-2 text-sm">
      <div className="min-w-0 flex-1">
        <span className="font-medium">{property.label}</span>{" "}
      </div>
      {actions ? (
        display ? (
          <span className="flex items-center gap-0.5">
          {display === 2 && property.datatype === "short_text" ? (
            <Button variant="ghost" size="sm" disabled={actions.displaying} onClick={() => actions.onSetDisplay(1)}
              aria-label={`Use ${property.label} as the record's label on the graph (Display 1)`} title="Use as the record's label"
              className="h-6 gap-1 px-2 text-xs text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100">
              <Eye aria-hidden className="size-3" /> Display 1
            </Button>
          ) : null}
          <Button variant="outline" size="sm" aria-pressed
            aria-label={`Display ${display}: ${property.label} is ${display === 1 ? "the record's label" : "shown under the label"} on the graph. Click to stop`}
            title="Click to stop showing it" disabled={actions.displaying} onClick={() => actions.onSetDisplay(null)}
            className="h-6 gap-1 border-primary/40 px-2 text-xs text-primary">
            <Eye aria-hidden className="size-3" /> Display {display}
          </Button>
          </span>
        ) : (
          <span className="flex gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
            {property.datatype === "short_text" ? (
              <Button variant="ghost" size="sm" disabled={actions.displaying} onClick={() => actions.onSetDisplay(1)}
                aria-label={`Use ${property.label} as the record's label on the graph (Display 1)`} title="Use as the record's label"
                className="h-6 gap-1 px-2 text-xs text-muted-foreground">
                <Eye aria-hidden className="size-3" /> Display 1
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" disabled={actions.displaying} onClick={() => actions.onSetDisplay(2)}
              aria-label={`Show ${property.label} under the label on the graph (Display 2)`} title="Show under the label"
              className="h-6 gap-1 px-2 text-xs text-muted-foreground">
              <Eye aria-hidden className="size-3" /> Display 2
            </Button>
          </span>
        )
      ) : display ? <DisplayTag line={display} /> : null}
      <span className="text-muted-foreground">
        {datatypeLabel(property.datatype)}
        {property.options.length ? ` · ${options} option${options === 1 ? "" : "s"}` : ""}
      </span>
      {property.required_for_complete ? <Badge variant="secondary">Required</Badge> : null}
      {actions ? (
        <div className="flex gap-0.5">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Move ${property.label} up`}
            disabled={!actions.onMoveUp || actions.moving}
            onClick={actions.onMoveUp}
          >
            <ArrowUp aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Move ${property.label} down`}
            disabled={!actions.onMoveDown || actions.moving}
            onClick={actions.onMoveDown}
          >
            <ArrowDown aria-hidden />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label={`Edit property ${property.label} of ${label}`} onClick={actions.onEdit}>
            <Pencil aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Delete property ${property.label} of ${label}`}
            onClick={actions.onDelete}
          >
            <Trash2 aria-hidden />
          </Button>
        </div>
      ) : null}
    </li>
  )
}

/** A group that applies to the type, listed with its properties: one value per record, shown as a tag. */
function GroupRow({ category, workspaceId }: { category: GroupCategory; workspaceId: string }) {
  const values = category.values.map((v) => v.name)
  return (
    <li className="flex items-center gap-3 px-3 py-2 text-sm">
      <div className="min-w-0 flex-1">
        <span className="font-medium">{category.name}</span>{" "}
        {category.built_in ? <Badge variant="outline" className="ml-1">Built-in</Badge> : null}
      </div>
      <span className="truncate text-muted-foreground" title={values.join(", ")}>
        Group · {values.length} value{values.length === 1 ? "" : "s"}
      </span>
      <Link to="/w/$workspaceId/admin/groups" params={{ workspaceId }} className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">
        Groups
      </Link>
    </li>
  )
}

export function NodeTypesPage({ workspaceId }: { workspaceId: string }) {
  const categories = useGroupCategories(workspaceId)
  const workspace = useWorkspace(workspaceId)
  const [showArchived, setShowArchived] = useState(false)
  const nodeTypes = useNodeTypes(workspaceId, { includeArchived: showArchived })
  const setArchived = useSetNodeTypeArchived(workspaceId)
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<NodeType | null>(null)
  const [addingTo, setAddingTo] = useState<NodeType | null>(null)
  const [editingProperty, setEditingProperty] = useState<{ nodeType: NodeType; property: PropertyDef } | null>(null)
  const [archiving, setArchiving] = useState<NodeType | null>(null)
  const [deletingProperty, setDeletingProperty] = useState<{ nodeType: NodeType; property: PropertyDef } | null>(null)
  const reorder = useReorderProperties(workspaceId)
  const updateType = useUpdateNodeType(workspaceId)
  const [choosingPrimary, setChoosingPrimary] = useState<{ nodeType: NodeType; property: PropertyDef } | null>(null)
  const setDisplay = (nt: NodeType, property: PropertyDef, slot: 1 | 2 | null, onDone?: () => void) => {
    const body: { primary_display_property_id?: string | null; secondary_display_property_id?: string | null } = {}
    if (slot === 1 || nt.primary_display_property_id === property.id) body.primary_display_property_id = slot === 1 ? property.id : null
    if (slot === 2 || nt.secondary_display_property_id === property.id) body.secondary_display_property_id = slot === 2 ? property.id : null
    const message = slot === 1 ? `${property.label} is now the record's label`
      : slot === 2 ? `${property.label} is now shown under the label` : `${property.label} is no longer shown on the graph`
    updateType.mutate({ nodeType: nt, body }, {
      onSuccess: () => { toast.success(message); onDone?.() },
      onError: (error) => toast.error(errorMessage(error)),
    })
  }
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

  const move = (nt: NodeType, from: number, to: number) => {
    const ids = sortDefs(nt.properties).map((p) => p.id)
    const [moved] = ids.splice(from, 1)
    if (moved === undefined) return
    ids.splice(to, 0, moved)
    reorder.mutate({ nodeType: nt, propertyIds: ids }, { onError: (error) => toast.error(errorMessage(error)) })
  }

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
  else {
    const isBuiltIn = (nt: NodeType) => nt.is_event || nt.is_milestone || nt.is_person || nt.key === OPPORTUNITY_KEY
    const builtIns = nodeTypes.data.filter(isBuiltIn)
    const own = nodeTypes.data.filter((nt) => !isBuiltIn(nt))
    const kindOf = (nt: NodeType) => nt.is_person ? 0 : nt.is_event ? 1 : nt.is_milestone ? 2 : 3
    builtIns.sort((a, b) => kindOf(a) - kindOf(b) || a.label.localeCompare(b.label))
    const hasOpportunity = nodeTypes.data.some((nt) => nt.key === OPPORTUNITY_KEY)
    const row = (nt: NodeType) => {
          const isOpen = expanded.has(nt.id)
          const archived = nt.archived_at !== null
          const panelId = `props-${nt.id}`
          const count = nt.properties.length
          const groups = categoriesFor(categories.data, nt.id)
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
                </div>
                <span className="tabular text-sm text-muted-foreground">
                  {count} {count === 1 ? "property" : "properties"}
                  {groups.length ? ` · ${groups.length} group${groups.length === 1 ? "" : "s"}` : ""}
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
                  {groups.length ? (
                    <ul className="divide-y border-b" aria-label={`Groups of ${nt.label}`}>
                      {groups.map((category) => (
                        <GroupRow key={category.id ?? "power_interest"} category={category} workspaceId={workspaceId} />
                      ))}
                    </ul>
                  ) : null}
                  <ul className="divide-y" aria-label={`Properties of ${nt.label}`}>
                    <NameRow nodeType={nt} />
                      {sortDefs(nt.properties).map((p, i) => (
                        <PropertyRow
                          key={p.id}
                          property={p}
                          label={nt.label}
                          display={p.id === nt.primary_display_property_id ? 1 : p.id === nt.secondary_display_property_id ? 2 : undefined}
                          actions={
                            canEdit
                              ? {
                                  onSetDisplay: (slot) => slot === 1 ? setChoosingPrimary({ nodeType: nt, property: p }) : setDisplay(nt, p, slot),
                                  displaying: updateType.isPending,
                                  onEdit: () => setEditingProperty({ nodeType: nt, property: p }),
                                  onDelete: () => setDeletingProperty({ nodeType: nt, property: p }),
                                  onMoveUp: i > 0 ? () => move(nt, i, i - 1) : undefined,
                                  onMoveDown: i < count - 1 ? () => move(nt, i, i + 1) : undefined,
                                  moving: reorder.isPending,
                                }
                              : undefined
                          }
                        />
                      ))}
                  </ul>
                  {count === 0 ? <p className="px-3 py-2 text-sm text-muted-foreground">No other properties yet.</p> : null}
                  {canEdit ? (
                    <div className="border-t px-3 py-2">
                      <Button size="sm" variant="outline" aria-label={`Add property to ${nt.label}`} onClick={() => setAddingTo(nt)}>
                        <Plus aria-hidden /> Add property
                      </Button>
                    </div>
                  ) : null}
                  {nt.is_association ? <ParticipantsEditor workspaceId={workspaceId} nodeType={nt} /> : null}
                  {nt.is_event ? <div className="border-t px-3 py-3"><EventChannelsSection workspaceId={workspaceId} admin={canEdit} /></div> : null}
                </div>
              ) : null}
            </li>
          )
    }
    body = (
      <>
        <section aria-labelledby="built-in-types" className="flex flex-col gap-2">
          <h2 id="built-in-types" className="text-sm font-medium text-muted-foreground">Built-in</h2>
          <ul className="flex flex-col gap-2" aria-label="Built-in types">
            {builtIns.map(row)}
            {hasOpportunity ? null : (
              <li className="flex items-center gap-3 rounded-xl border border-dashed bg-card px-3 py-2.5">
                <span className="font-medium">Opportunity</span>
                <span className="text-sm text-muted-foreground">Created with your first opportunity</span>
              </li>
            )}
            <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-xl border border-dashed bg-card px-3 py-2.5">
              <span className="font-medium">Notes</span>
              <span className="text-sm text-muted-foreground">
                Not a type: notes are entries attached to records. Turn them on per type with Can have Notes.
              </span>
            </li>
          </ul>
        </section>
        <section aria-labelledby="own-types" className="flex flex-col gap-2">
          <h2 id="own-types" className="text-sm font-medium text-muted-foreground">Your types</h2>
          {own.length ? (
            <ul className="flex flex-col gap-2" aria-label="Node types">{own.map(row)}</ul>
          ) : <p className="text-sm text-muted-foreground">No types of your own yet.</p>}
        </section>
      </>
    )
  }

  return (
    <Page width="narrow">
      <PageHeader title="Node types" count={nodeTypes.data?.length}
        description={canEdit
              ? "Define the kinds of things in this workspace and the fields each one carries."
              : "The kinds of things in this workspace. Only administrators can change them."}
        actions={<>{canEdit ? (
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus aria-hidden /> New node type
          </Button>
        ) : null}</>} />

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
          {deletingProperty ? (
            <DeletePropertyDialog
              workspaceId={workspaceId}
              nodeType={deletingProperty.nodeType}
              property={deletingProperty.property}
              onOpenChange={(open) => !open && setDeletingProperty(null)}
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
      <AlertDialog open={choosingPrimary !== null} onOpenChange={(open) => !open && setChoosingPrimary(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Use {choosingPrimary?.property.label} as the label of {choosingPrimary?.nodeType.label} records?</AlertDialogTitle>
            <AlertDialogDescription>
              Records that have a {choosingPrimary?.property.label} take it as their name; their old name stays in
              their history. Records without one get their current name copied into {choosingPrimary?.property.label}.
              From then on, renaming a record updates {choosingPrimary?.property.label}, and editing it renames the record.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={updateType.isPending}
              onClick={(event) => {
                event.preventDefault()
                if (choosingPrimary) setDisplay(choosingPrimary.nodeType, choosingPrimary.property, 1, () => setChoosingPrimary(null))
              }}>
              {updateType.isPending ? "Applying…" : "Use as Display 1"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  )
}
