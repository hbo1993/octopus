import { Link } from "@tanstack/react-router"
import { ArrowLeft, ArrowLeftRight, ArrowRight, ChevronLeft, ChevronRight, CircleAlert, ExternalLink, History, ListTree, Pencil, Trash2, Waypoints, X } from "lucide-react"
import { useEffect, useId, useRef, useState, type ReactNode } from "react"

import type { Member, Node, NodeType, PropertyDef } from "@/api/types"
import { errorMessage, isApiError } from "@/api/problem"
import { Input } from "@/components/ui/input"
import { DeleteRelationshipByIdDialog } from "@/features/relationships/DeleteRelationshipByIdDialog"
import { FieldRow } from "@/components/layout/FieldRow"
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useNodeTypes, useRelationshipTypes } from "@/features/ontology/api"
import { OPPORTUNITY_COLOR, OPPORTUNITY_ICON, OPPORTUNITY_KEY } from "@/features/opportunities/style"
import { MedpiccTagsEditor } from "@/features/opportunities/OpportunityControls"
import { ValidityText } from "@/features/relationships/ValidityText"
import { useWorkspace } from "@/features/workspaces/api"

import { closeOnEscape } from "./panelKeys"
import { MilestoneDetails } from "@/features/milestones/MilestoneDetails"
import { NotesSection } from "@/features/notes/NotesSection"

import { EntityGlyph } from "./EntityGlyph"
import { EventFields, EventImportantButton, LinkedEventsList } from "./EventsSection"
import { InspectorEmpty, InspectorSection } from "./InspectorSection"
import { datatypeIcon } from "./datatypeIcon"
import { InspectorValue } from "./InspectorValue"
import { PowerInterestField } from "./PowerInterestField"
import { useIsTeamMember } from "./teamMember"
import { groupByLabel, incidentEdges, relationshipColorFor, type GraphView, type Incident } from "./view"

/**
 * The leading rows of the Properties block: an event's own fields, then the group categories (Company, …,
 * Power & interest); null when there are none.
 */
function categoryRows(own: ReactNode, rows: ReactNode[], powerInterest: ReactNode): ReactNode {
  const all = [own, ...rows, powerInterest].filter(Boolean)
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
  asOf,
  pastValues,
}: {
  workspaceId: string
  view: GraphView
  nodeId: string
  /** Time travel: the moment shown. The panel is read-only and shows only what the snapshot recorded. */
  asOf?: string
  /** The record's property values at `asOf` (by key), from the snapshot. */
  pastValues?: Record<string, unknown>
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
  const relationshipTypes = useRelationshipTypes(workspaceId, { includeArchived: true })
  const node = view.nodes.get(nodeId)
  const nodeType = nodeTypes.data?.find((t) => t.id === node?.type.id)
  const defs = sortDefs(nodeType?.properties ?? [])
  const members = useMembers(workspaceId, { enabled: defs.some((d) => d.datatype === "user_ref") })
  const workspace = useWorkspace(workspaceId)
  const categories = useGroupCategories(workspaceId)
  const isTeam = useIsTeamMember(workspaceId)
  const canEdit = !asOf && (workspace.data?.role === "admin" || workspace.data?.role === "editor")
  const [deletingRelationship, setDeletingRelationship] = useState<string | null>(null)
  const summary = useEntitySummary(workspaceId, nodeId, record.data?.display_name ?? node?.display_name ?? "")
  // A summary belongs to one record: clear it when the inspector moves to another.
  const resetSummary = summary.summary.reset
  useEffect(() => resetSummary(), [nodeId, resetSummary])
  if (!node && asOf) return <NotYetThere asOf={asOf} onClose={onClose} />
  if (!node) return null
  const groups = groupByLabel(incidentEdges(view, nodeId))
  // Time travel never falls back to today's record: properties come from the snapshot, other sections hide.
  const data = asOf ? pastRecord(node, pastValues) : record.data
  const opportunity = node.type.key === OPPORTUNITY_KEY
  const color = node.type.color ?? (opportunity ? OPPORTUNITY_COLOR : null)
  const icon = nodeType?.icon ?? (opportunity ? OPPORTUNITY_ICON : undefined)
  const openLabel = opportunity ? "Open opportunity" : "Open in entity editor"
  // The line under the name, as on the graph: the type's secondary property (such as Role), else the type.
  const secondaryDef = (nodeType?.properties ?? []).find((prop) => prop.id === nodeType?.secondary_display_property_id)
  const secondaryStored = secondaryDef ? (asOf ? pastRecord(node, pastValues) : record.data)?.properties[secondaryDef.key] : undefined
  const secondaryValue = secondaryStored ? (secondaryStored.state === "value" ? secondaryStored.value : undefined)
    : node.secondary_display?.value
  const subtitle = (secondaryDef && secondaryValue !== undefined && secondaryValue !== null
    ? propertyText(secondaryDef, secondaryValue).replace(/\s+/g, " ").trim() : "") || node.type.label

  const relColor = relationshipColorFor(relationshipTypes.data ?? [])
  const isEvent = Boolean(nodeType?.is_event)
  // An event's header names only its type: its date, status and channel are Properties rows (each value once).
  const subtitleExtra = !isEvent && subtitle !== node.type.label ? subtitle : null
  const stepper = eventGroup && eventGroup.length > 1 && onStep ? <EventStepper ids={eventGroup} current={nodeId} onStep={onStep} /> : null

  return (
    <aside aria-labelledby="graph-inspector-title" onKeyDown={(e) => closeOnEscape(e, onClose)}
      className="@container/inspector flex w-full flex-col overflow-y-auto border-b bg-card">
      <header className={`sticky top-0 z-10 flex flex-col border-b border-border/70 bg-card px-5 ${isEvent ? "gap-2 pt-3 pb-2.5" : "gap-2.5 pt-4 pb-3.5"}`}>
        <div className="flex items-start gap-3">
          <EntityGlyph color={color} icon={icon} appearance={nodeType?.appearance} size={isEvent ? 36 : 46} />
          <div className="min-w-0 flex-1 pt-0.5">
            <h2 id="graph-inspector-title" ref={heading} tabIndex={-1}
              className={`${isEvent ? "text-base" : "text-[19px]"} leading-6 font-semibold tracking-tight [overflow-wrap:anywhere] outline-none`}>
              {canEdit && record.data ? (
                <EditableTitle key={`${record.data.id}:${record.data.version}`} workspaceId={workspaceId} node={record.data}
                  label={isEvent ? "subject" : "name"} />
              ) : node.display_name}
            </h2>
            <div className="flex min-h-5 flex-wrap items-center gap-x-2">
              <p className={`${isEvent ? "text-xs" : "mt-0.5 text-[13px]"} leading-5 text-muted-foreground [overflow-wrap:anywhere]`}>
                {node.type.label}
                {subtitleExtra ? <span className="text-fg-faint"> · {subtitleExtra}</span> : null}
              </p>
              {stepper}
            </div>
          </div>
          <div role="group" aria-label="Entity actions" className="-mt-0.5 -mr-1.5 flex shrink-0 items-center gap-0.5">
            {!asOf && isEvent && data ? <EventImportantButton key={`${data.id}:${data.version}`} workspaceId={workspaceId} node={data} /> : null}
            {asOf ? null : <Tooltip>
              <TooltipTrigger asChild>
                <Button asChild size="icon-sm" variant="ghost" className="text-muted-foreground hover:text-foreground">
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
            </Tooltip>}
            {asOf ? null : <SummarizeButton state={summary} />}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="icon-sm" variant="ghost" className="text-muted-foreground hover:text-foreground" aria-label="Close inspector" onClick={onClose}>
                  <X aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Close <kbd className="ml-1 font-sans opacity-70">Esc</kbd></TooltipContent>
            </Tooltip>
          </div>
        </div>
        {node.is_draft || data?.groups?.length ? (
          <div className="flex flex-wrap items-center gap-1">
            {node.is_draft ? (
              <span className="inline-flex h-5 items-center rounded-[5px] border border-dashed border-fg-faint/60 px-1.5 text-[11px] font-medium text-muted-foreground">Incomplete</span>
            ) : null}
            {data?.groups?.map((group) => (
              <span key={group} className="inline-flex h-5 max-w-full items-center rounded-[5px] bg-muted px-1.5 text-[11px] font-medium text-foreground/80 ring-1 ring-inset ring-border/60">
                <span className="truncate">{group}</span>
              </span>
            ))}
          </div>
        ) : null}
        {asOf ? <AsOfChip asOf={asOf} /> : null}
        {!asOf && data && data.missing_participants.length > 0 ? (
          <p className="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground">
            <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-fg-faint" />
            <span>{incompleteParticipantsText(data, nodeType?.participants ?? [])}</span>
          </p>
        ) : null}
      </header>

      <div className="flex flex-col px-5 pb-5 [&>*]:py-4 [&>*+*]:border-t [&>*+*]:border-border/60">
        {data && !asOf ? <EntitySummary state={summary} workspaceId={workspaceId} name={data.display_name} /> : null}

        {opportunityId && !asOf ? <MedpiccTagsEditor key={`${opportunityId}:${nodeId}`} workspaceId={workspaceId} opportunityId={opportunityId} nodeId={nodeId} /> : null}

        {data && !asOf && nodeType?.is_milestone ? <MilestoneDetails key={`${data.id}:${data.version}`} workspaceId={workspaceId} node={data} /> : null}

        <PropertiesBlock
          leading={data && nodeType && !asOf ? categoryRows(
            isEvent ? <EventFields key={`event:${data.id}:${data.version}`} workspaceId={workspaceId} node={data} /> : null,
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
          loading={(!asOf && record.isPending) || nodeTypes.isPending}
          error={!asOf && record.isError && !isApiError(record.error, "unauthenticated") ? record.error : null}
          retry={() => void record.refetch()}
        />

        {data && !asOf && nodeType && !nodeType.is_event && nodeType.can_have_events ? <LinkedEventsList workspaceId={workspaceId} nodeId={data.id} nodeTypeId={nodeType?.id} /> : null}
        {data && !asOf && nodeType?.has_notes ? <NotesSection workspaceId={workspaceId} nodeId={data.id} /> : null}

        <InspectorSection title="Connected to" icon={Waypoints} count={groups.reduce((n, [, rows]) => n + rows.length, 0)} collapsible>
          {groups.length === 0 ? (
            <InspectorEmpty icon={Waypoints}>Nothing connected in this view.</InspectorEmpty>
          ) : (
            groups.map(([label, rows]) => (
              <ConnectionGroup key={label} nodeId={nodeId} label={label} rows={rows} color={relColor(rows[0]!.edge.type_key)} showCount={groups.length > 1}
                typeOf={(id) => nodeTypes.data?.find((t) => t.id === id)} onSelect={onSelect}
                onDelete={canEdit ? setDeletingRelationship : undefined} />
            ))
          )}
          {deletingRelationship ? (
            <DeleteRelationshipByIdDialog workspaceId={workspaceId} relationshipId={deletingRelationship}
              onClose={() => setDeletingRelationship(null)} />
          ) : null}
        </InspectorSection>
        {asOf && nodeType && (nodeType.has_notes || nodeType.can_have_events || nodeType.is_milestone) ? (
          <p className="text-xs leading-5 text-muted-foreground">Events, notes and milestone details show on the live graph only.</p>
        ) : null}
      </div>
    </aside>
  )
}

const asOfFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" })

/** The amber "As of" marker of Time travel. */
function AsOfChip({ asOf }: { asOf: string }) {
  return (
    <p className="inline-flex h-5 w-fit items-center gap-1 rounded-[5px] border border-[#FDE68A] bg-[#FFFBEB] px-1.5 text-[11px] font-medium text-[#92400E] dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300">
      <History aria-hidden className="size-3" /> As of {asOfFormat.format(new Date(asOf))} · read-only
    </p>
  )
}

/** The selected record isn't in the snapshot (it didn't exist yet, was removed, or is outside this view). */
function NotYetThere({ asOf, onClose }: { asOf: string; onClose: () => void }) {
  return (
    <aside aria-labelledby="graph-inspector-title" onKeyDown={(e) => closeOnEscape(e, onClose)} className="flex w-full flex-col gap-2 border-b bg-card px-5 py-4">
      <div className="flex items-start justify-between gap-2">
        <h2 id="graph-inspector-title" tabIndex={-1} className="text-[15px] font-semibold outline-none">Not in the graph on this date</h2>
        <Button size="icon-sm" variant="ghost" className="-mr-1.5 text-muted-foreground" aria-label="Close inspector" onClick={onClose}><X aria-hidden /></Button>
      </div>
      <AsOfChip asOf={asOf} />
      <p className="text-[13px] leading-5 text-muted-foreground">This record didn’t exist yet on {asOfFormat.format(new Date(asOf))}, had been removed, or isn’t in this view. Move the timeline to see it.</p>
    </aside>
  )
}

/** A read-only record built from a snapshot: the node's name and groups, its property values as they were. */
function pastRecord(node: GraphView["nodes"] extends Map<string, infer N> ? N : never, values: Record<string, unknown> | undefined): Node {
  const properties = Object.fromEntries(Object.entries(values ?? {}).filter(([, value]) => value !== null && value !== undefined)
    .map(([key, value]) => [key, { state: "value", value }]))
  return { id: node.id, display_name: node.display_name, groups: node.groups ?? [], properties, version: 0, missing_participants: [] } as unknown as Node
}

/** Rows shown per relationship group before "Show all": keeps a hub with hundreds of links scannable. */
const GROUP_PREVIEW = 8

/** Connected entities under one relationship label: colour marker, label, count and direction, then rows. */
function ConnectionGroup({ nodeId, label, rows, color, showCount, typeOf, onSelect, onDelete }: {
  nodeId: string
  label: string
  rows: Incident[]
  color: string
  /** Off when this is the only group: the section header already counts its rows. */
  showCount: boolean
  typeOf: (typeId: string) => NodeType | undefined
  onSelect: (id: string) => void
  /** Editors: delete one relationship (asks first). */
  onDelete?: (relationshipId: string) => void
}) {
  const [all, setAll] = useState(false)
  const first = rows[0]!.edge
  const Direction = first.is_symmetric ? ArrowLeftRight : first.source_id === nodeId ? ArrowRight : ArrowLeft
  const direction = first.is_symmetric ? "Both ways" : first.source_id === nodeId ? "Outgoing" : "Incoming"
  const shown = all ? rows : rows.slice(0, GROUP_PREVIEW)
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-0.5">
      <div className="flex items-center gap-1.5 px-0.5 pb-0.5 text-xs text-muted-foreground">
        <span aria-hidden className="h-0.5 w-3 shrink-0 rounded-full" style={{ backgroundColor: color }} />
        <span className="min-w-0 truncate font-medium">{label}</span>
        <Direction role="img" aria-label={direction} className="size-3 shrink-0 text-fg-faint" />
        {showCount ? <span className="tabular-nums text-fg-faint">{rows.length}</span> : null}
      </div>
      <ul className="flex flex-col">
        {shown.map((r) => {
          const opp = r.other.type.key === OPPORTUNITY_KEY
          const type = typeOf(r.other.type.id)
          return (
            <li key={r.edge.id} className="group/link relative">
              {onDelete && !r.edge.stakeholder_role && !r.edge.id.includes(":") ? (
                <Button type="button" size="icon-sm" variant="ghost" aria-label={`Delete the link to ${r.other.display_name}`} title="Delete relationship"
                  className="absolute top-1 right-4 z-[1] size-6 text-muted-foreground opacity-0 group-hover/link:opacity-100 hover:text-destructive focus-visible:opacity-100"
                  onClick={() => onDelete(r.edge.id)}>
                  <Trash2 aria-hidden />
                </Button>
              ) : null}
              <button type="button" onClick={() => onSelect(r.other.id)}
                className="group/row -mx-2 flex w-[calc(100%+1rem)] items-start gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors duration-100 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40">
                <EntityGlyph color={opp ? OPPORTUNITY_COLOR : r.other.type.color} icon={opp ? OPPORTUNITY_ICON : type?.icon}
                  appearance={type?.appearance} size={22} className="mt-px" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-[13px] leading-5 [overflow-wrap:anywhere]">{r.other.display_name}</span>
                  <span className="truncate text-[11px] leading-4 text-fg-faint">{r.other.type.label}</span>
                </span>
                <ChevronRight aria-hidden className="mt-0.5 size-3.5 shrink-0 text-fg-faint opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-visible/row:opacity-100" />
              </button>
            </li>
          )
        })}
      </ul>
      {rows.length > GROUP_PREVIEW ? (
        <button type="button" onClick={() => setAll((v) => !v)} aria-expanded={all}
          className="self-start rounded-sm px-0.5 text-xs font-medium text-ink-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40">
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      ) : null}
    </div>
  )
}

/** Merged events: a compact "‹ 2 / 5 ›" beside the type, the latest first. The arrows step through the group. */
function EventStepper({ ids, current, onStep }: { ids: string[]; current: string; onStep: (id: string) => void }) {
  const index = Math.max(0, ids.indexOf(current))
  const step = (to: number, label: string, Icon: typeof ChevronLeft, disabled: boolean) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button size="icon-xs" variant="ghost" aria-label={label} disabled={disabled} onClick={() => onStep(ids[to]!)}
          className="size-5 text-muted-foreground hover:text-foreground">
          <Icon aria-hidden className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
  return (
    <div role="group" aria-label="Merged events" className="ml-auto flex items-center rounded-md bg-muted/60 text-[11px] leading-5 tabular-nums text-muted-foreground">
      {step(index - 1, "Newer event", ChevronLeft, index === 0)}
      <span aria-live="polite" className="px-0.5" title={index === 0 ? "The latest of the merged events" : undefined}>
        {index + 1} / {ids.length}<span className="sr-only">{index === 0 ? ", latest" : ""}</span>
      </span>
      {step(index + 1, "Older event", ChevronRight, index === ids.length - 1)}
    </div>
  )
}

/** Properties: values formatted by data type (a missing value is a dash; Empty and Not applicable keep their words); editors change one in place. */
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
  return (
    <InspectorSection title="Properties" icon={ListTree}>
      {error ? (
        <div role="alert" className="flex flex-col items-start gap-2 text-[13px]">
          <span>{errorMessage(error)}</span>
          <Button size="sm" variant="outline" onClick={retry}>
            Try again
          </Button>
        </div>
      ) : loading ? (
        <p role="status" className="animate-pulse text-xs text-muted-foreground">Loading properties…</p>
      ) : defs.length === 0 && !leading ? (
        <InspectorEmpty>This type has no properties.</InspectorEmpty>
      ) : (
        <div className="flex flex-col">
          {leading}
          {defs.map((def) => (
            <PropertyRow key={`${def.key}:${node?.version ?? 0}`} def={def} node={node} workspaceId={workspaceId} canEdit={canEdit && Boolean(node)} members={members} />
          ))}
        </div>
      )}
    </InspectorSection>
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
      <form className="-mx-5 my-1 flex flex-col border-y border-border/60 bg-muted/40 py-1" onSubmit={(e) => { e.preventDefault(); save() }}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setDraft(undefined) } }}>
        <PropertyField workspaceId={workspaceId} def={def} draft={draft} stored={value} onChange={setDraft} error={problem ?? (update.isError ? errorMessage(update.error) : undefined)}
          showError members={{ data: members, error: false }} />
        <div className="flex gap-2 px-5 pb-3">
          <Button type="submit" size="sm" disabled={update.isPending || Boolean(problem)}>Save</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(undefined)}>Cancel</Button>
        </div>
      </form>
    )
  }
  return (
    <FieldRow label={def.label} labelId={labelId} icon={datatypeIcon(def.datatype)} editable={canEdit}
      action={canEdit ? (
        <Button type="button" size="icon-sm" variant="ghost" aria-label={`Edit ${def.label}`} title={`Edit ${def.label}`}
          className="size-6 shrink-0 text-muted-foreground opacity-0 group-hover/prop:opacity-100 focus-visible:opacity-100"
          onClick={() => setDraft(draftFromServer(value))}>
          <Pencil aria-hidden />
        </Button>
      ) : null}>
      <InspectorValue def={def} value={value} members={members} />
      {def.is_temporal && value?.validity ? <span className="mt-0.5 block text-xs text-muted-foreground"><ValidityText validity={value.validity} /></span> : null}
    </FieldRow>
  )
}

/**
 * The inspector's title, editable in place by editors: click it (or its pencil), type, Enter or blur saves
 * through the ordinary node update; Escape cancels. For an event this is its subject, its label on the graph.
 */
function EditableTitle({ workspaceId, node, label }: { workspaceId: string; node: Node; label: string }) {
  const update = useUpdateNode(workspaceId)
  const [draft, setDraft] = useState<string | null>(null)
  const save = () => {
    const next = (draft ?? "").trim()
    if (!next || next === node.display_name) return setDraft(null)
    update.mutate({ node, body: { display_name: next.slice(0, 200), mode: node.saved_as_draft ? "draft" : "active" } },
      { onSuccess: () => setDraft(null) })
  }
  if (draft !== null) {
    return (
      <span className="flex flex-col gap-1">
        <Input autoFocus aria-label={`Edit the ${label}`} value={draft} maxLength={200} disabled={update.isPending}
          className="h-8 text-[15px] font-semibold"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); save() }
            else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); update.reset(); setDraft(null) }
          }} />
        {update.isError ? <span role="alert" className="text-xs font-normal text-destructive">{errorMessage(update.error)}</span> : null}
      </span>
    )
  }
  return (
    <button type="button" title={`Edit the ${label}`} aria-label={`${node.display_name}. Edit the ${label}`}
      className="group/title -mx-1 inline-flex max-w-full items-start gap-1.5 rounded px-1 text-left hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      onClick={() => setDraft(node.display_name)}>
      <span className="min-w-0 [overflow-wrap:anywhere]">{node.display_name}</span>
      <Pencil aria-hidden className="mt-1 size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/title:opacity-100 group-focus-visible/title:opacity-100" />
    </button>
  )
}
