import { Link } from "@tanstack/react-router"
import { ChevronLeft, ChevronRight, ExternalLink, Pencil, X } from "lucide-react"
import { useEffect, useId, useRef, useState, type ReactNode } from "react"

import type { Member, Node, PropertyDef } from "@/api/types"
import { errorMessage, isApiError } from "@/api/problem"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useMembers } from "@/features/admin/api"
import { EntitySummary, SummarizeButton } from "@/features/ai/EntitySummary"
import { useEntitySummary } from "@/features/ai/summary"
import { useNode, useUpdateNode } from "@/features/entities/api"
import { categoriesFor, useGroupCategories } from "@/features/groups/api"
import { CategoryField } from "@/features/groups/CategoryField"
import { sortDefs } from "@/features/entities/defs"
import { draftFromServer, normalise, validateDraft, type Draft } from "@/features/entities/draft"
import { incompleteParticipantsText } from "@/features/entities/participants"
import { PropertyField } from "@/features/entities/PropertyField"
import { propertyText } from "@/features/entities/propertyText"
import { PropertyValueView } from "@/features/entities/PropertyValueView"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useNodeTypes } from "@/features/ontology/api"
import { OPPORTUNITY_COLOR, OPPORTUNITY_ICON, OPPORTUNITY_KEY } from "@/features/opportunities/style"
import { MedpiccTagsEditor } from "@/features/opportunities/OpportunityControls"
import { ValidityText } from "@/features/relationships/ValidityText"
import { useWorkspace } from "@/features/workspaces/api"
import { iconUrl } from "@/graph/cytoscape/elements"
import { typeBadgeStyle } from "@/graph/iconSet"
import { isKnownIcon } from "@/lib/iconLabels"

import { closeOnEscape } from "./panelKeys"
import { MilestoneDetails } from "@/features/milestones/MilestoneDetails"
import { NotesSection } from "@/features/notes/NotesSection"

import { EventDetails, LinkedEventsList } from "./EventsSection"
import { PowerInterestField } from "./PowerInterestField"
import { useIsTeamMember } from "./teamMember"
import { groupByLabel, incidentEdges, type GraphView } from "./view"

/** The group category rows of the Properties block (Company, …, Power & interest), or null when there are none. */
function categoryRows(rows: ReactNode[], powerInterest: ReactNode): ReactNode {
  const all = powerInterest ? [...rows, powerInterest] : rows
  return all.length ? <>{all}</> : null
}

/** Node summary panel opened with Enter / double-click / "Details". */
export function GraphInspector({
  workspaceId,
  view,
  nodeId,
  opportunityId,
  focusToken,
  onClose,
  onSelect,
  eventGroup,
  onStep,
}: {
  workspaceId: string
  view: GraphView
  nodeId: string
  /** Merged events (latest first) this event belongs to: the header steps through them. */
  eventGroup?: string[]
  onStep?: (id: string) => void
  opportunityId?: string
  /** Changes when the user explicitly opens the panel: only then does focus move to the heading. */
  focusToken: number
  onClose: () => void
  onSelect: (id: string) => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus()
  }, [focusToken])
  // The record itself (properties and missing participants) through the entity page's query.
  const record = useNode(workspaceId, nodeId)
  const nodeTypes = useNodeTypes(workspaceId, { includeArchived: true })
  const node = view.nodes.get(nodeId)
  const nodeType = nodeTypes.data?.find((t) => t.id === node?.type.id)
  const defs = sortDefs(nodeType?.properties ?? [])
  const members = useMembers(workspaceId, { enabled: defs.some((d) => d.datatype === "user_ref") })
  const workspace = useWorkspace(workspaceId)
  const categories = useGroupCategories(workspaceId)
  const isTeam = useIsTeamMember(workspaceId)
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const summary = useEntitySummary(workspaceId, nodeId, record.data?.display_name ?? node?.display_name ?? "")
  // A summary belongs to one record: clear it when the inspector moves to another.
  const resetSummary = summary.summary.reset
  useEffect(() => resetSummary(), [nodeId, resetSummary])
  if (!node) return null
  const groups = groupByLabel(incidentEdges(view, nodeId))
  const data = record.data
  const opportunity = node.type.key === OPPORTUNITY_KEY
  const color = opportunity ? OPPORTUNITY_COLOR : node.type.color
  const icon = opportunity ? OPPORTUNITY_ICON : nodeType?.icon
  const openLabel = opportunity ? "Open opportunity" : "Open in entity editor"
  // The line under the name, as on the graph: the type's secondary property (such as Role), else the type.
  const secondaryDef = (nodeType?.properties ?? []).find((prop) => prop.id === nodeType?.secondary_display_property_id)
  const secondaryStored = secondaryDef ? data?.properties[secondaryDef.key] : undefined
  const secondaryValue = secondaryStored ? (secondaryStored.state === "value" ? secondaryStored.value : undefined)
    : node.secondary_display?.value
  const subtitle = (secondaryDef && secondaryValue !== undefined && secondaryValue !== null
    ? propertyText(secondaryDef, secondaryValue).replace(/\s+/g, " ").trim() : "") || node.type.label

  return (
    <aside aria-labelledby="graph-inspector-title" onKeyDown={(e) => closeOnEscape(e, onClose)} className="flex w-full flex-col gap-4 overflow-y-auto border-b bg-card p-4 [&>*+*]:border-t [&>*+*]:pt-4">
      <div className="flex flex-col gap-2">
        {eventGroup && eventGroup.length > 1 && onStep ? <EventStepper ids={eventGroup} current={nodeId} onStep={onStep} /> : null}
        <div className="flex items-start gap-3">
          <TypeIcon color={color} icon={icon} className="size-10" iconClassName="size-5" />
          <div className="min-w-0 flex-1 pt-0.5">
            <h2 id="graph-inspector-title" ref={heading} tabIndex={-1} className="line-clamp-2 break-words text-[15px] leading-snug font-semibold tracking-tight outline-none" title={node.display_name}>
              {node.display_name}
            </h2>
            <p className="truncate text-[13px] text-muted-foreground" title={subtitle !== node.type.label ? `${node.type.label}: ${subtitle}` : undefined}>{subtitle}</p>
          </div>
          <div className="-mt-1 -mr-2 flex shrink-0 items-center">
            <Tooltip>
              <TooltipTrigger asChild>
            <Button asChild size="icon-sm" variant="ghost" className="shrink-0 text-muted-foreground hover:text-foreground">
              {opportunity ? (
                <Link to="/w/$workspaceId/opportunities/$opportunityId" params={{ workspaceId, opportunityId: nodeId }} aria-label={openLabel}>
                  <ExternalLink aria-hidden />
                </Link>
              ) : (
                <Link to="/w/$workspaceId/entities/$nodeId" params={{ workspaceId, nodeId }} aria-label={openLabel}>
                  <ExternalLink aria-hidden />
                </Link>
              )}
            </Button>
              </TooltipTrigger>
              <TooltipContent>{openLabel}</TooltipContent>
            </Tooltip>
            <SummarizeButton state={summary} />
            <Button size="icon-sm" variant="ghost" className="text-muted-foreground hover:text-foreground" aria-label="Close inspector" onClick={onClose}>
              <X aria-hidden />
            </Button>
          </div>
        </div>
        {node.is_draft || data?.groups?.length ? (
          <div className="flex flex-wrap items-center gap-1.5 pl-13">
            {node.is_draft ? <Badge variant="outline">Incomplete</Badge> : null}
            {data?.groups?.map((group) => <Badge key={group} variant="secondary" className="font-normal">{group}</Badge>)}
          </div>
        ) : null}
        {data && data.missing_participants.length > 0 ? (
          <p className="text-sm">{incompleteParticipantsText(data, nodeType?.participants ?? [])}</p>
        ) : null}
      </div>

      {data ? <EntitySummary state={summary} workspaceId={workspaceId} name={data.display_name} /> : null}

      {opportunityId ? <MedpiccTagsEditor key={`${opportunityId}:${nodeId}`} workspaceId={workspaceId} opportunityId={opportunityId} nodeId={nodeId} /> : null}

      {data && nodeType?.is_event ? <EventDetails key={`${data.id}:${data.version}`} workspaceId={workspaceId} node={data} /> : null}
      {data && nodeType?.is_milestone ? <MilestoneDetails key={`${data.id}:${data.version}`} workspaceId={workspaceId} node={data} /> : null}

      <PropertiesBlock
        leading={data && nodeType ? categoryRows(
          categoriesFor(categories.data, nodeType.id).filter((category) => category.id !== null)
            .map((category) => <CategoryField key={category.id} workspaceId={workspaceId} node={data} category={category} />),
          // The built-in Power & interest category comes last and keeps its own field (power_interest).
          // The team's own people (team group or members' own nodes) never show it.
          nodeType.has_power_interest && !isTeam(data) ? <PowerInterestField key="power_interest" workspaceId={workspaceId} node={data} /> : null) : null}
        defs={defs}
        node={data}
        workspaceId={workspaceId}
        canEdit={canEdit}
        members={members.data}
        loading={record.isPending || nodeTypes.isPending}
        error={record.isError && !isApiError(record.error, "unauthenticated") ? record.error : null}
        retry={() => void record.refetch()}
      />

      {data && nodeType && !nodeType.is_event && nodeType.can_have_events ? <LinkedEventsList workspaceId={workspaceId} nodeId={data.id} nodeTypeId={nodeType?.id} /> : null}
      {data && nodeType?.has_notes ? <NotesSection workspaceId={workspaceId} nodeId={data.id} /> : null}

      <section aria-labelledby="graph-inspector-rels" className="flex flex-col gap-2">
        <h3 id="graph-inspector-rels" className="text-sm font-semibold">
          Connected to
        </h3>
        {groups.length === 0 ? (
          <p className="text-xs text-muted-foreground">Nothing connected in this view.</p>
        ) : (
          groups.map(([label, rows]) => (
            <div key={label} role="group" aria-label={label} className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">{label}</span>
              <ul className="flex flex-col gap-0.5">
                {rows.map((r) => (
                  <li key={r.edge.id}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                      onClick={() => onSelect(r.other.id)}
                    >
                      <TypeIcon color={r.other.type.key === OPPORTUNITY_KEY ? OPPORTUNITY_COLOR : r.other.type.color}
                        icon={r.other.type.key === OPPORTUNITY_KEY ? OPPORTUNITY_ICON : nodeTypes.data?.find((t) => t.id === r.other.type.id)?.icon}
                        className="size-5" iconClassName="size-3" />
                      <span className="truncate">{r.other.display_name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </section>
    </aside>
  )
}

/** Merged events: "‹ 2 of 5 ›", the latest first. Arrows (and ←/→ on the buttons) step through the group. */
function EventStepper({ ids, current, onStep }: { ids: string[]; current: string; onStep: (id: string) => void }) {
  const index = Math.max(0, ids.indexOf(current))
  return (
    <div role="group" aria-label="Merged events" className="-mt-1 flex items-center gap-1 text-xs text-muted-foreground">
      <Button size="icon-sm" variant="ghost" aria-label="Newer event" disabled={index === 0} onClick={() => onStep(ids[index - 1]!)}>
        <ChevronLeft aria-hidden />
      </Button>
      <span aria-live="polite">{index + 1} of {ids.length}{index === 0 ? " · latest" : ""}</span>
      <Button size="icon-sm" variant="ghost" aria-label="Older event" disabled={index === ids.length - 1} onClick={() => onStep(ids[index + 1]!)}>
        <ChevronRight aria-hidden />
      </Button>
    </div>
  )
}

/** A node type's icon on its colour, as on the graph. Decorative: the type is named next to it. */
function TypeIcon({ color, icon, className, iconClassName }: { color: string | null | undefined; icon: string | null | undefined; className: string; iconClassName: string }) {
  return (
    <span aria-hidden className={`grid shrink-0 place-items-center rounded-full ${className}`} style={typeBadgeStyle(color)}>
      {isKnownIcon(icon) ? <img src={iconUrl(icon, color ?? null)} alt="" className={iconClassName} /> : null}
    </span>
  )
}

/** Properties: values as on the entity page (Unknown, Empty and Not applicable stay distinct); editors change one in place. */
function PropertiesBlock({
  leading,
  defs,
  node,
  workspaceId,
  canEdit,
  members,
  loading,
  error,
  retry,
}: {
  leading?: ReactNode
  defs: PropertyDef[]
  node: Node | undefined
  workspaceId: string
  canEdit: boolean
  members: readonly Member[] | undefined
  loading: boolean
  error: unknown
  retry: () => void
}) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-semibold">
        Properties
      </h3>
      {error ? (
        <div role="alert" className="flex flex-col items-start gap-2 text-sm">
          <span>{errorMessage(error)}</span>
          <Button size="sm" variant="outline" onClick={retry}>
            Try again
          </Button>
        </div>
      ) : loading ? (
        <p className="text-sm text-muted-foreground">Loading properties…</p>
      ) : defs.length === 0 && !leading ? (
        <p className="text-xs text-muted-foreground">This type has no properties.</p>
      ) : (
        <div className="flex flex-col gap-1">
          {leading}
          {defs.map((def) => (
            <PropertyRow key={`${def.key}:${node?.version ?? 0}`} def={def} node={node} workspaceId={workspaceId} canEdit={canEdit && Boolean(node)} members={members} />
          ))}
        </div>
      )}
    </section>
  )
}

function PropertyRow({ def, node, workspaceId, canEdit, members }: {
  def: PropertyDef
  node: Node | undefined
  workspaceId: string
  canEdit: boolean
  members: readonly Member[] | undefined
}) {
  const labelId = useId()
  const value = node?.properties[def.key]
  const [draft, setDraft] = useState<Draft | undefined>(undefined)
  const update = useUpdateNode(workspaceId)
  const editing = draft !== undefined
  if (editing && node) {
    const next = normalise(draft)
    const problem = validateDraft(def, next, value, members?.map((m) => m.user_id))
    const save = () => {
      if (problem) return
      update.mutate(
        { node, body: { properties: { [def.key]: next }, mode: node.saved_as_draft ? "draft" : "active" } },
        { onSuccess: () => setDraft(undefined) },
      )
    }
    return (
      <form className="-mx-4 flex flex-col rounded-md bg-muted/40" onSubmit={(e) => { e.preventDefault(); save() }}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setDraft(undefined) } }}>
        <PropertyField def={def} draft={draft} stored={value} onChange={setDraft} error={problem ?? (update.isError ? errorMessage(update.error) : undefined)}
          showError members={{ data: members, error: false }} />
        <div className="flex gap-2 px-4 pb-3">
          <Button type="submit" size="sm" disabled={update.isPending || Boolean(problem)}>Save</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(undefined)}>Cancel</Button>
        </div>
      </form>
    )
  }
  return (
    <div role="group" aria-labelledby={labelId} className="group/prop -mx-1.5 flex items-start gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-muted/50">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span id={labelId} className="text-xs font-medium text-muted-foreground">
          {def.label}
        </span>
        <PropertyValueView def={def} value={value} members={members} />
        {def.is_temporal && value?.validity ? <ValidityText validity={value.validity} /> : null}
      </div>
      {canEdit ? (
        <Button type="button" size="icon-sm" variant="ghost" aria-label={`Edit ${def.label}`} title={`Edit ${def.label}`}
          className="shrink-0 text-muted-foreground opacity-0 group-hover/prop:opacity-100 focus-visible:opacity-100"
          onClick={() => setDraft(draftFromServer(value))}>
          <Pencil aria-hidden />
        </Button>
      ) : null}
    </div>
  )
}
