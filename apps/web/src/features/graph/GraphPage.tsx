import { useQueryClient } from "@tanstack/react-query"
import { EventsPanel, WorkspaceEventsPanel } from "./EventsPanel"
import { EventsPanelContext, type EventsPanelTarget } from "./eventsPanelContext"
import { Link, useNavigate } from "@tanstack/react-router"
import { ChevronDown, Crosshair, Expand, Eye, Grid2x2, Hexagon, History, LayoutGrid, Maximize2, Minus, MoreHorizontal, Network, Layers, Plus, Scan, SlidersHorizontal, Sparkles, Tag, Undo2, X, type LucideIcon } from "lucide-react"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { createPortal } from "react-dom"
import { type CSSProperties, type ReactNode, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react"

import { errorMessage, isApiError } from "@/api/problem"
import { toast } from "sonner"
import { useWorkspace } from "@/features/workspaces/api"
import type { MedpiccTag } from "@/features/opportunities/medpicc"
import { ErrorState, PageSkeleton, RedirectingState } from "@/components/states/States"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { useChannelMap } from "@/features/channels/api"
import { useGroupCategories } from "@/features/groups/api"
import { AiPanel } from "@/features/ai/AiPanel"
import { useAnswerEvidence, type AnswerEvidence } from "@/features/ai/answerEvidence"
import { OctopusAiIcon } from "@/features/ai/OctopusAiIcon"
import { useNodeTypes, useRelationshipTypes } from "@/features/ontology/api"
import { nodeQuery, useSetNodeArchived } from "@/features/entities/api"
import { DeleteEntityDialog } from "@/features/entities/DeleteEntityDialog"
import { ConnectDialog } from "@/features/relationships/ConnectDialog"
import { OpportunityPicker } from "@/features/opportunities/OpportunityControls"
import { GraphCanvas, type GraphCanvasHandle, type KeyCommand } from "@/graph/GraphCanvas"
import { clearOtherWorkspacePositions, loadPositions, savePositions, type Positions } from "@/graph/positions"
import { seedFromString } from "@/graph/seed"
import type { GraphLayout } from "@/graph/types"
import { cn } from "@/lib/utils"

import {
  classifyGraphError,
  graphKeys,
  recentFocus,
  useExpansions,
  useGraphEdges,
  useNeighbourhood,
  useSnapshot,
} from "./api"
import { SpotlightSearch } from "./SpotlightSearch"
import { FiltersButton, GraphKey, type GroupFilterSection } from "./GraphLegend"
import { withDefaults } from "@/graph/appearance"
import { EventCreateForm } from "./EventsSection"
import { GraphInspector } from "./GraphInspector"
import { KeyboardShortcuts } from "./KeyboardShortcuts"
import { GroupedGraph, type ColumnLayout, type LaneRef } from "./GroupedGraph"
import { laneOf } from "./lanes"
import { useMoveNode, type NodeMove } from "./moveNode"
import { compareSnapshots } from "./replayChanges"
import { TimeTravelBar } from "./TimeTravelBar"
import { GraphStart } from "./GraphStart"
import { NodeMenu } from "./NodeMenu"
import { RelationshipInspector } from "./RelationshipInspector"
import { collapsible, describeNode, eventGroups, filterView, groupFilterKey, incidentEdges, mergeView, relationshipColorFor, TEAM_BADGE_URL, toCanvasElements, type GraphFilters, toggleSet, withEventDefault } from "./view"
import { type GraphSearch } from "./viewState"
import { POWER_INTEREST, useEdgeLabelsShown, useMergeEvents, usePowerInterestShown, type PowerInterest } from "./powerInterest"
import { SHOW_ALL_LIMITS, useShowAll, type ShowAllLimit } from "./showAll"
import { PowerInterestBadge } from "./PowerInterestBadge"
import { useIsTeamMember, withoutTeamPowerInterest } from "./teamMember"

export type GraphDepth = 1 | 2

const layoutLabels = { free: "Free layout", group: "By group", type: "By node type", medpicc: "By MEDPICC", power_interest: "By power / interest" } as const

type Isolation = { ids: string[]; expanded: string[] }
type GraphUndoEntry = { label: string } & (
  | { kind: "positions"; positions: Positions }
  | {
    kind: "view"
    expanded: string[]
    isolated: Isolation | null
    hidden: ReadonlySet<string>
    filters: GraphFilters
    columnLayout?: ColumnLayout
    collapseAssociations: boolean
    selection: string[]
    activeNodeId: string
    activeEdgeId: string | null
  }
)

/** Every view change navigates with the route's search object (viewState.ts), like a later AI action would. */
function useGraphNavigate(workspaceId: string, opportunityId?: string) {
  const navigate = useNavigate()
  return useCallback(
    (search: GraphSearch, replace = false) =>
      void navigate({
        to: "/w/$workspaceId/graph",
        params: { workspaceId },
        replace,
        search: { opportunity: opportunityId, ...search, ...(search.depth === 2 ? {} : { depth: undefined }) },
      }),
    [navigate, workspaceId, opportunityId],
  )
}

const dockedPanelQuery = "(min-width: 64rem)"
const panelIsDocked = () => window.matchMedia(dockedPanelQuery).matches
function subscribeToPanelLayout(whenChanged: () => void) {
  const media = window.matchMedia(dockedPanelQuery)
  media.addEventListener("change", whenChanged)
  return () => media.removeEventListener("change", whenChanged)
}

export function GraphPage({
  workspaceId,
  opportunityId,
  focus,
  depth,
  citation,
  assistant,
  replayAt,
  replayItem,
  active = true,
}: {
  workspaceId: string
  opportunityId?: string
  focus?: string
  depth: GraphDepth
  citation?: string
  assistant?: true
  replayAt?: string
  replayItem?: string
  active?: boolean
}) {
  const go = useGraphNavigate(workspaceId, opportunityId)
  // Time travel is a mode of this same graph: `at` is the moment shown, `from` the one before (for the
  // change halos). The graph, panels, filters and positions stay; only the data comes from the snapshot.
  const [timeTravel, setTimeTravel] = useState<{ workspaceId: string; at: string; from?: string } | null>(() =>
    replayAt ? { workspaceId, at: replayAt } : null)
  const travel = timeTravel?.workspaceId === workspaceId ? timeTravel : null
  const replay = Boolean(travel)
  const [openRequest, setOpenRequest] = useState<{ id: string; token: number }>()
  const moveTo = useCallback((at: string) => setTimeTravel((previous) => previous && previous.at !== at
    ? { workspaceId: previous.workspaceId, at, from: previous.at } : previous), [])
  const startTimeTravel = () => setTimeTravel({ workspaceId, at: new Date().toISOString() })
  const exitTimeTravel = () => {
    setTimeTravel(null)
    if (replayAt) go({ focus, depth, citation, assistant }, true)
  }
  const docked = useSyncExternalStore(subscribeToPanelLayout, panelIsDocked)
  const [filters, setFilters] = useState<GraphFilters>(() => ({ nodeTypes: new Set(), relationshipTypes: new Set(), hideUnlinked: true }))
  const [layoutChoice, setLayoutChoice] = useState<{ opportunityId?: string; layout?: ColumnLayout }>()
  // The group category "By group" shows (a view setting only); unset = the first category.
  const [groupCategoryId, setGroupCategoryId] = useState<string>()
  const columnLayout = layoutChoice && layoutChoice.opportunityId === opportunityId
    ? layoutChoice.layout : opportunityId ? "medpicc" : undefined
  const previousFocus = useRef<string | undefined>(undefined)
  // Octopilot opens on demand; until then the workspace's events fill the side panel (open by default
  // where the panel docks beside the graph).
  const [panelPreference, setPanelPreference] = useState<boolean | null>(() => assistant ?? null)
  const showAi = panelPreference ?? false
  const [eventsPreference, setEventsPreference] = useState<boolean | null>(null)
  const aiToggle = useRef<HTMLButtonElement>(null)
  // The black header's tool slot (TopBar): Search, Time travel and Octopilot live there while the graph is open.
  const headerSlot = useSyncExternalStore(noSubscription, findHeaderSlot, () => null)
  // Panel widths are shares of the whole workspace row (graph + inspector + Octopilot), so the graph keeps ~50%.
  const workspaceRow = useRef<HTMLDivElement>(null)
  const [rowWidth, setRowWidth] = useState(0)
  useEffect(() => {
    const row = workspaceRow.current
    if (!row || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => entry.contentRect.width > 0 && setRowWidth(entry.contentRect.width))
    observer.observe(row)
    return () => observer.disconnect()
  }, [])
  const [inspectorOpen, setInspectorOpen] = useState(false)
  // The Events panel takes Octopilot's place while open; closing it brings Octopilot back if it was open.
  const [eventsPanel, setEventsPanel] = useState<EventsPanelTarget | null>(null)
  const showWorkspaceEvents = !showAi && !eventsPanel && (eventsPreference ?? docked)
  const inspectorSize = useInspectorWidth(rowWidth, showAi || eventsPanel !== null || showWorkspaceEvents)
  const graphFocus = focus ?? opportunityId ?? (replay ? replayItem : undefined)
  const viewKey = `${graphFocus ?? ""}:${depth}:${citation ?? ""}:${opportunityId ?? ""}`
  const evidenceContext = JSON.stringify([workspaceId, viewKey])
  const [evidenceView, setEvidenceView] = useState<{ context: string; answer: AnswerEvidence }>()
  const evidence = evidenceView?.context === evidenceContext ? evidenceView : undefined
  const [selection, setSelection] = useState<{ view: string; id?: string }>()
  const aiFocus = selection?.view === viewKey ? selection.id : graphFocus
  const start = useCallback((id: string, demo?: true) => {
    if (active) go({ focus: id, depth: demo ? 2 : 1 }, !demo)
  }, [active, go])

  function closeAi() {
    setPanelPreference(false)
    setEventsPreference(null) // closing the chat brings the events back
    aiToggle.current?.focus()
  }

  // Layout and recents belong to one workspace: drop other workspaces' session entries on entry/switch.
  useEffect(() => {
    clearOtherWorkspacePositions(workspaceId)
    recentFocus.clearOthers(workspaceId)
  }, [workspaceId])

  const opportunityPicker = (quiet = false) => (
    <OpportunityPicker
      key={workspaceId}
      quiet={quiet}
      workspaceId={workspaceId}
      opportunityId={opportunityId}
      overview={columnLayout === "medpicc" && !opportunityId}
      onOverview={(id) => {
        setLayoutChoice({ layout: "medpicc" })
        go({ focus: focus ?? id, depth, opportunity: undefined })
      }}
      onChange={(id) => {
        if (!id) setLayoutChoice(undefined)
        if (id && !opportunityId) previousFocus.current = focus
        go({ focus: id ?? (opportunityId ? previousFocus.current : focus), depth, opportunity: id })
      }}
    />
  )

  return (
    <EventsPanelContext.Provider value={setEventsPanel}>
    <div className="flex h-full min-h-0 flex-col">
      <h1 className="sr-only">Graph</h1>
      {headerSlot ? createPortal(
        <>
          <Button ref={aiToggle} type="button" size="sm" variant="ghost"
            className={cn("ml-1 h-8 gap-1.5 rounded-[7px] pr-2.5 pl-1.5 text-[13px] text-header-fg/85 hover:bg-white/10 hover:text-header-fg",
              "aria-expanded:bg-white/12 aria-expanded:text-header-fg")}
            aria-label="Ask Octopilot" aria-controls="octopus-ai" aria-expanded={showAi && !eventsPanel}
            onClick={() => {
              if (eventsPanel) {
                setEventsPanel(null)
                setPanelPreference(true)
              } else if (showAi) closeAi()
              else {
                setPanelPreference(true)
                window.requestAnimationFrame(() => document.getElementById("octopus-ai-title")?.focus())
              }
            }}>
            <OctopusAiIcon className="size-5" />
            <span className="hidden md:inline">Octopilot</span>
          </Button>
        </>, headerSlot) : null}
      <div ref={workspaceRow} className="relative flex min-h-0 flex-1">
        <div className="@container flex min-w-0 flex-1 flex-col">
          {graphFocus ? (
            <GraphWorkspace key={viewKey} workspaceId={workspaceId} focus={graphFocus} depth={depth} opportunityId={opportunityId}
              citation={citation} answerEvidence={replay ? undefined : evidence?.answer} active={active} filters={filters} setFilters={setFilters} columnLayout={columnLayout}
              opportunityPicker={opportunityPicker} groupCategoryId={groupCategoryId} setGroupCategoryId={setGroupCategoryId}
              inspectorSize={inspectorSize} onInspectorOpenChange={setInspectorOpen} onTimeTravel={startTimeTravel}
              asOf={travel?.at} asOfFrom={travel?.from} onExitTimeTravel={exitTimeTravel} openRequest={openRequest}
              timeline={travel ? <TimeTravelBar workspaceId={workspaceId} at={travel.at} onAt={moveTo} onExit={exitTimeTravel}
                onOpenChange={(change) => {
                  moveTo(change.view_at)
                  setOpenRequest((previous) => ({ id: change.id, token: (previous?.token ?? 0) + 1 }))
                }} /> : null}
              setColumnLayout={(layout) => setLayoutChoice({ opportunityId, layout })} onSelectForAi={(id) => setSelection({ view: viewKey, id })}
              aiContextId={showAi ? aiFocus : undefined} />
          ) : (
            <>
              <div className="flex h-11 shrink-0 items-center gap-1 border-b bg-card px-3">
                <SpotlightSearch workspaceId={workspaceId} onPick={(id) => go({ focus: id, depth })} triggerClassName={toolbarIconClass} />
                <span aria-hidden className="mx-1 h-4 w-px bg-border" />
                {opportunityPicker()}
              </div>
              <GraphStart workspaceId={workspaceId} onStart={start} />
            </>
          )}
        </div>
        {showWorkspaceEvents ? <WorkspaceEventsPanel workspaceId={workspaceId} onClose={() => setEventsPreference(false)} /> : null}
        {eventsPanel ? <EventsPanel key={`${eventsPanel.nodeId}:${eventsPanel.focusEventId ?? ""}`} workspaceId={workspaceId} target={eventsPanel} onClose={() => setEventsPanel(null)} /> : null}
        <AiPanel key={workspaceId} workspaceId={workspaceId} selection={aiFocus} open={showAi && !eventsPanel} onClose={closeAi} withInspector={inspectorOpen}
          historical={replay} onAnswerEvidence={(answer) => { if (!replay) setEvidenceView({ context: evidenceContext, answer }) }} />
      </div>
    </div>
    </EventsPanelContext.Provider>
  )
}

/**
 * What the side panel shows: an entity or a relationship (one at a time). `focusToken` changes only when the user
 * explicitly opens a panel; the panel moves focus to its heading then, never when it merely follows the selection.
 */
type Inspecting = { kind: "node" | "relationship"; id: string; focusToken: number } | null

function GraphWorkspace({ workspaceId, focus, depth, citation, answerEvidence, active, filters, setFilters, columnLayout, setColumnLayout, onSelectForAi, opportunityId, opportunityPicker, groupCategoryId, setGroupCategoryId, aiContextId, inspectorSize, onInspectorOpenChange, onTimeTravel, asOf, asOfFrom, onExitTimeTravel, timeline, openRequest }: {
  /** Time travel: the moment shown (read-only, data from the snapshot); `asOfFrom` is the previous moment. */
  asOf?: string
  asOfFrom?: string
  onExitTimeTravel: () => void
  /** The floating timeline, drawn over the bottom of the canvas while time travelling. */
  timeline?: ReactNode
  /** Select and inspect this record (a change picked in the timeline). */
  openRequest?: { id: string; token: number }
  /** Opens Time travel (the historical graph view). */
  onTimeTravel: () => void
  inspectorSize: InspectorSize
  onInspectorOpenChange: (open: boolean) => void
  /** The record Octopilot's Context shows, marked on the canvas when it isn't the selection. */
  aiContextId?: string
  workspaceId: string; focus: string; depth: GraphDepth; citation?: string
  active: boolean
  answerEvidence?: AnswerEvidence
  opportunityId?: string
  opportunityPicker: (quiet?: boolean) => ReactNode
  columnLayout?: ColumnLayout
  setColumnLayout: (layout?: ColumnLayout) => void
  groupCategoryId?: string
  setGroupCategoryId: (id: string) => void
  filters: GraphFilters
  setFilters: (filters: GraphFilters) => void
  onSelectForAi: (id?: string) => void
}) {
  const go = useGraphNavigate(workspaceId, opportunityId)
  const nodeTypes = useNodeTypes(workspaceId, { includeArchived: true })
  // Events without a channel start hidden, events with one show: a view default through the legend's type
  // filter (GraphFilters.channelEvents), never a graph fact. The legend's Event toggle shows or hides them all.
  const eventsDefaulted = useRef(false)
  useEffect(() => {
    if (eventsDefaulted.current || !nodeTypes.data) return
    eventsDefaulted.current = true
    const eventTypeIds = nodeTypes.data.filter((t) => t.is_event).map((t) => t.id)
    if (eventTypeIds.length) setFilters(withEventDefault(filters, eventTypeIds))
  }, [nodeTypes.data, filters, setFilters])
  const channels = useChannelMap(workspaceId)
  const eventTypeIdSet = useMemo(() => new Set((nodeTypes.data ?? []).filter((t) => t.is_event).map((t) => t.id)), [nodeTypes.data])
  const answerRecords = useAnswerEvidence(workspaceId, answerEvidence, nodeTypes.data)
  const categories = useGroupCategories(workspaceId)
  const groupCategories = useMemo(() => (categories.data ?? []).filter((category) => category.id !== null), [categories.data])
  // The default layout keeps members of the same company side by side (or the first category's values).
  const layoutGroups = useMemo(() => {
    const category = groupCategories.find((c) => c.name.toLowerCase() === "company") ?? groupCategories[0]
    return category ? new Set(category.values.map((value) => value.name.toLowerCase())) : undefined
  }, [groupCategories])
  const shownCategory = columnLayout === "group"
    ? groupCategories.find((category) => category.id === groupCategoryId) ?? groupCategories[0]
    : undefined
  const relationshipTypes = useRelationshipTypes(workspaceId, { includeArchived: true })
  const relationshipColor = useMemo(() => relationshipColorFor(relationshipTypes.data ?? []), [relationshipTypes.data])
  const medpiccOverview = !opportunityId && columnLayout === "medpicc"
  const [showAll, setShowAll, setShowAllLimit] = useShowAll(workspaceId)
  const base = useNeighbourhood(workspaceId, focus, depth, opportunityId, medpiccOverview || undefined, showAll ?? undefined, asOf)
  const snapshot = useSnapshot(workspaceId, asOf)
  const fromSnapshot = useSnapshot(workspaceId, asOfFrom)

  const [expanded, setExpanded] = useState<string[]>([])
  const [isolated, setIsolated] = useState<Isolation | null>(null)
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set())
  const [visibilityRevision, setVisibilityRevision] = useState(0)
  const [nodeMenu, setNodeMenu] = useState<{ ids: string[]; x: number; y: number } | null>(null)
  /** "Link to…" or "Delete…" chosen from the node menu. */
  // "connect": one node to a record to search; "link": two selected nodes together; "delete": a queue,
  // one impact preview per node (cancelling stops the rest).
  const [menuAction, setMenuAction] = useState<{ kind: "connect" | "link" | "delete" | "event"; ids: string[] } | null>(null)
  const queryClient = useQueryClient()
  const [fitGrouped, setFitGrouped] = useState(true)
  const expansions = useExpansions(workspaceId, expanded, asOf)
  const expandedView = expanded.filter((_, index) => expansions[index]?.isSuccess).join(",")
  const neighbourhoods = [base, ...expansions]
  const dataKey = neighbourhoods.map((q) => q.dataUpdatedAt).join(",")
  const parts = useMemo(
    () => [
      { data: base.data, mode: "all" as const },
      ...expansions.map((q) => ({ data: q.data, mode: "all" as const })),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dataKey tracks every query's data identity
    [dataKey],
  )
  // Include server relationships among nodes loaded from different neighbourhoods.
  const nodeIds = useMemo(() => [...mergeView(parts).nodes.keys()].sort(), [parts])
  const edgeSet = useGraphEdges(workspaceId, nodeIds, asOf)
  const fullView = useMemo(() => {
    const edges = edgeSet.data && !edgeSet.isPlaceholderData
      ? edgeSet.data.edges
      : [...parts.flatMap((p) => p.data?.edges ?? []), ...(edgeSet.data?.edges ?? [])]
    const scoped = opportunityId ? edges.filter((edge) => !edge.stakeholder_role || edge.source_id === opportunityId) : edges
    return mergeView(parts, answerRecords, { edges: scoped })
  }, [parts, edgeSet.data, edgeSet.isPlaceholderData, opportunityId, answerRecords])
  const visibility = useMemo(() => {
    const allowed = isolated ? new Set(isolated.ids) : null
    if (allowed && isolated) {
      for (const id of isolated.expanded) {
        const result = expansions[expanded.indexOf(id)]?.data
        for (const node of result?.nodes ?? []) allowed.add(node.id)
      }
    }
    return { hidden, allowed }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dataKey tracks the expansion results
  }, [isolated, hidden, dataKey])
  const isTeam = useIsTeamMember(workspaceId)
  // The team's own people never carry a power / interest badge or lane (display only).
  // Records kept even without a link: the focus and the records an Octopilot answer cites.
  const keep = useMemo(() => new Set([focus, ...(answerRecords?.nodes ?? []).map((node) => node.id)]), [focus, answerRecords])
  const view = useMemo(() => withoutTeamPowerInterest(filterView(fullView, filters, visibility, keep), isTeam), [fullView, filters, visibility, keep, isTeam])
  const teamIds = useMemo(() => new Set([...view.nodes.values()].filter((node) => isTeam(node)).map((node) => node.id)), [view, isTeam])
  const menuNode = menuAction ? fullView.nodes.get(menuAction.ids[0]!) : undefined
  const menuOther = menuAction?.kind === "link" ? fullView.nodes.get(menuAction.ids[1]!) : undefined
  const setArchived = useSetNodeArchived(workspaceId)
  const workspace = useWorkspace(workspaceId)
  // Time travel is read-only: every edit control keys off canEdit.
  const canEdit = !asOf && (workspace.data?.role === "admin" || workspace.data?.role === "editor")
  const move = useMoveNode(workspaceId)
  // Dragging a card to another column edits the record: editors only, and MEDPICC tags belong
  // to one opportunity, so that layout needs one selected.
  const canMove = canEdit && (columnLayout === "group" || columnLayout === "power_interest" || (columnLayout === "medpicc" && Boolean(opportunityId)))
  const moveNode = (nodeId: string, from: LaneRef, to: LaneRef) => {
    const name = view.nodes.get(nodeId)?.display_name ?? "Record"
    const request: NodeMove =
      columnLayout === "group" ? { kind: "group", nodeId, category: shownCategory?.values.map((value) => value.name) ?? [], to: to.key ? to.label : "" } :
      columnLayout === "power_interest" ? { kind: "power_interest", nodeId, to: to.key as PowerInterest | "" } :
      { kind: "medpicc", nodeId, opportunityId: opportunityId!, from: from.key as MedpiccTag | "", to: to.key as MedpiccTag | "" }
    move.mutate(request, {
      onSuccess: () => toast.success(`${name} moved to ${to.label}`),
      onError: (error) => toast.error(`Couldn't move ${name}: ${errorMessage(error)}`),
    })
  }
  const answerHighlights = useMemo(() => {
    const highlighted = new Set<string>()
    if (!answerRecords) return highlighted
    for (const citation of answerEvidence?.citations ?? []) {
      if (citation.kind === "node" && view.nodes.has(citation.id)) highlighted.add(citation.id)
      if (citation.kind === "relationship") {
        const edge = view.edges.get(citation.id)
        if (edge) {
          highlighted.add(edge.id)
          highlighted.add(edge.source_id)
          highlighted.add(edge.target_id)
        }
      }
    }
    return highlighted
  }, [answerEvidence, answerRecords, view])
  const iconByTypeId = useMemo(() => new Map((nodeTypes.data ?? []).map((t) => [t.id, t.icon])), [nodeTypes.data])
  // Each type's configured look; the canvas reads it, so a change applies to every record at once.
  const appearanceByTypeId = useMemo(
    () => new Map((nodeTypes.data ?? []).map((t) => [t.id, withDefaults(t.appearance)])),
    [nodeTypes.data],
  )
  const secondaryProperties = useMemo(() => new Map((nodeTypes.data ?? []).flatMap((type) => {
    const property = type.secondary_display_property_id &&
      type.properties.find((prop) => prop.id === type.secondary_display_property_id)
    return property ? [[property.id, property] as const] : []
  })), [nodeTypes.data])
  // Associations draw as one edge by default (UI_DESIGN §3b); the toolbar toggle expands them.
  const [collapseAssociations, setCollapseAssociations] = useState(!citation)
  // View preference only (this browser, per workspace): never written to the graph or the audit log.
  const [powerInterestShown, setPowerInterestShown] = usePowerInterestShown(workspaceId)
  const [edgeLabelsShown, setEdgeLabelsShown] = useEdgeLabelsShown(workspaceId)
  const [mergeEvents, setMergeEvents] = useMergeEvents(workspaceId)
  const powerInterestEnabled = (nodeTypes.data ?? []).some((t) => t.has_power_interest && !t.archived_at)
  const layoutLabel = columnLayout === "group" && shownCategory ? `By ${shownCategory.name}` : layoutLabels[columnLayout ?? "free"]
  const elements = useMemo(
    () => toCanvasElements(view, iconByTypeId, { teamIds, collapseAssociations: collapseAssociations && !isolated, focusId: focus, relationshipColor, secondaryProperties, keepVisible: answerHighlights, powerInterest: powerInterestShown, channels, mergeEvents, appearance: appearanceByTypeId, layoutGroups }),
    [view, iconByTypeId, collapseAssociations, isolated, focus, relationshipColor, secondaryProperties, answerHighlights, powerInterestShown, channels, mergeEvents, appearanceByTypeId, teamIds, layoutGroups],
  )
  // Offered only when the client would actually collapse something (both ends in view, not the focus).
  const columnElements = useMemo(() => columnLayout ? toCanvasElements(view, iconByTypeId, { teamIds, collapseAssociations: false, relationshipColor, secondaryProperties, powerInterest: powerInterestShown, channels }) : elements,
    [columnLayout, view, iconByTypeId, elements, relationshipColor, secondaryProperties, powerInterestShown, channels, teamIds])
  // Events merged on the canvas (same people, same channel): the inspector steps through each group.
  const eventGroupList = useMemo(
    () => [...eventGroups(view, { focusId: focus, keepVisible: answerHighlights }).values()],
    [view, focus, answerHighlights],
  )
  const hasEventGroups = eventGroupList.length > 0
  const hasAssociations = useMemo(() => collapsible(view, focus).size > 0, [view, focus])
  // Hidden columns, per column layout: a view setting only, never written to the graph.
  const [hiddenLanesByLayout, setHiddenLanesByLayout] = useState<Partial<Record<ColumnLayout, ReadonlySet<string>>>>({})
  const hiddenLanes = columnLayout ? hiddenLanesByLayout[columnLayout] : undefined
  const laneMedpicc = opportunityId || columnLayout === "medpicc" ? base.data?.medpicc : undefined
  const laneEntries = useMemo(() => {
    if (!columnLayout) return []
    const definitions = shownCategory ? new Map(shownCategory.values.map((item) => [item.name.toLowerCase(), item])) : undefined
    const counts = new Map<string, { key: string; label: string; count: number }>()
    for (const node of columnElements.nodes) {
      const record = view.nodes.get(node.id)
      if (!record) continue
      const place = laneOf(record, columnLayout, laneMedpicc, definitions)
      const entry = counts.get(place.key) ?? { ...place, count: 0 }
      entry.count += 1
      counts.set(place.key, entry)
    }
    return [...counts.values()].sort((a, b) => a.key === "" ? 1 : b.key === "" ? -1 : a.label.localeCompare(b.label))
  }, [columnLayout, columnElements, view, laneMedpicc, shownCategory])
  // Filters for every group category on the graph (counted on the unfiltered view, so a hidden value stays listed).
  const groupSections = useMemo<GroupFilterSection[]>(() => {
    const records = [...fullView.nodes.values()]
    const sections: GroupFilterSection[] = groupCategories.map((category) => ({
      title: category.name,
      values: category.values.flatMap((value) => {
        const name = value.name.toLowerCase()
        const count = records.filter((n) => (n.groups ?? []).some((g) => g.toLowerCase() === name)).length
        return count ? [{ key: groupFilterKey("group", value.name), label: value.name, count }] : []
      }),
    }))
    const power = POWER_INTEREST.flatMap((entry) => {
      const count = records.filter((n) => n.power_interest === entry.key && !isTeam(n)).length
      return count ? [{ key: groupFilterKey("power", entry.key), label: entry.label, count }] : []
    })
    if (power.length) sections.push({ title: "Power & interest", values: power })
    return sections
  }, [fullView, groupCategories, isTeam])
  const toggleLane = (key: string) => {
    if (!columnLayout) return
    setHiddenLanesByLayout((previous) => ({ ...previous, [columnLayout]: toggleSet(previous[columnLayout] ?? new Set<string>(), key) }))
  }

  const [positions, setPositions] = useState<Positions>(() => loadPositions(workspaceId, focus))
  const [undoHistory, setUndoHistory] = useState<GraphUndoEntry[]>([])
  const [canvasRevision, setCanvasRevision] = useState(0)
  const [layout, setLayout] = useState<GraphLayout>(() =>
    Object.keys(positions).length > 0
      ? { strategy: "incremental", seed: seedFromString(focus) }
      : { strategy: "organic", runToken: 1, seed: seedFromString(focus) },
  )
  useEffect(() => {
    savePositions(workspaceId, focus, positions)
  }, [workspaceId, focus, positions])
  // Time travel moves nodes on its own copy of the positions: entering starts from the live layout (so the
  // mental map stays), nodes that come and go keep their last place, and leaving drops the copy, so the
  // live layout and saved positions are never touched by the past.
  const [travelPositions, setTravelPositions] = useState<Positions | null>(null)
  if (asOf && !travelPositions) setTravelPositions(positions)
  if (!asOf && travelPositions) setTravelPositions(null)
  const shownPositions = (asOf ? travelPositions : null) ?? positions
  const moveShown = (delta: Positions) => asOf
    ? setTravelPositions((previous) => ({ ...(previous ?? positions), ...delta }))
    : setPositions((previous) => ({ ...previous, ...delta }))

  const [selection, setSelection] = useState<string[]>([focus])
  const [activeNodeId, setActiveNodeId] = useState(focus)
  const [activeEdgeId, setActiveEdgeId] = useState<string | null>(null)
  const [inspecting, setInspecting] = useState<Inspecting>(() =>
    citation ? { kind: "relationship", id: citation, focusToken: 0 } : null,
  )
  // The page sizes Octopilot by whether the inspector is open too (graph keeps about half the space).
  const hasInspector = Boolean(inspecting)
  useEffect(() => {
    onInspectorOpenChange(hasInspector)
    return () => onInspectorOpenChange(false)
  }, [hasInspector, onInspectorOpenChange])
  const [message, setMessageState] = useState("")
  const announceTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(announceTimer.current), [])
  /** True while a re-announcement is pending: the live region is empty for a moment. */
  const [blank, setBlank] = useState(false)
  const setMessage = (text: string) => {
    window.clearTimeout(announceTimer.current)
    setBlank(false)
    setMessageState(text)
  }
  /** Clear, then set: the same sentence is announced again (e.g. Tab out and back in). */
  const announce = (text: string) => {
    setMessage(text)
    setBlank(true)
    announceTimer.current = window.setTimeout(() => setBlank(false), 50)
  }
  const [expandTargets, setExpandTargets] = useState<string[]>([])
  /** Which async result the live region announces when no explicit message is set. */
  const [liveSource, setLiveSource] = useState<"expand" | "collapse" | null>(null)
  /** Name of the entity whose expansion ⇧E removed (it may leave the view itself). */
  const [collapsedName, setCollapsedName] = useState("")
  const canvas = useRef<GraphCanvasHandle>(null)
  const canvasArea = useRef<HTMLDivElement>(null)
  // Below 30rem of canvas the Depth switch moves into the toolbar's More menu (the menu is portalled, so CSS can't tell).
  const [narrowCanvas, setNarrowCanvas] = useState(false)
  useEffect(() => {
    const area = canvasArea.current
    if (!area || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => setNarrowCanvas(entry.contentRect.width < 480))
    observer.observe(area)
    return () => observer.disconnect()
    // The canvas area mounts once the neighbourhood has loaded (earlier renders return a skeleton).
  }, [base.isPending, base.isError])
  /** Set while focus returns to the canvas from a panel, so its Tab-in announcement does not replace the outcome. */
  const quietFocus = useRef(false)

  useEffect(() => {
    if (base.isSuccess) recentFocus.push(workspaceId, focus)
  }, [base.isSuccess, workspaceId, focus])

  const nodeName = (id: string) => view.nodes.get(id)?.display_name ?? "this entity"
  const selectedNodes = selection.filter((id) => view.nodes.has(id))
  const target = selectedNodes[selectedNodes.length - 1] ??
    (view.nodes.has(activeNodeId) ? activeNodeId : view.nodes.keys().next().value)

  const actionTargets = selectedNodes.length ? selectedNodes : target ? [target] : []

  const syncVisibleSelection = (visible: typeof view) => {
    const selected = selection.filter((id) => visible.nodes.has(id) || visible.edges.has(id))
    const nextNode = selected.findLast((id) => visible.nodes.has(id)) ??
      (visible.nodes.has(activeNodeId) ? activeNodeId : visible.nodes.keys().next().value)
    setSelection(selected)
    if (activeEdgeId && !visible.edges.has(activeEdgeId)) setActiveEdgeId(null)
    if (nextNode) setActiveNodeId(nextNode)
    if (inspecting && !(inspecting.kind === "node" ? visible.nodes : visible.edges).has(inspecting.id)) setInspecting(null)
    onSelectForAi(nextNode)
    setMessage(`${visible.nodes.size} entities, ${visible.edges.size} relationships in view.`)
  }

  const remember = (entry: GraphUndoEntry) => {
    setUndoHistory((previous) => [...previous.slice(-49), entry])
  }

  const rememberView = (label: string) => {
    remember({
      kind: "view", label, expanded, isolated, hidden, filters, columnLayout, collapseAssociations,
      selection, activeNodeId, activeEdgeId,
    })
  }

  const applyFilters = (next: GraphFilters) => {
    rememberView("graph filters")
    setFilters(next)
    syncVisibleSelection(filterView(fullView, next, visibility, keep))
  }

  const fitVisibilityChange = () => {
    setFitGrouped(true)
    setVisibilityRevision((revision) => revision + 1)
  }

  const restrictNodes = (ids: string[], action: "isolate" | "hide") => {
    rememberView(action === "isolate" ? "node isolation" : "hiding nodes")
    if (action === "isolate") {
      setIsolated({ ids, expanded: [] })
      syncVisibleSelection(filterView(fullView, filters, { hidden, allowed: new Set(ids) }, keep))
    } else {
      const next = new Set([...hidden, ...ids])
      setHidden(next)
      syncVisibleSelection(filterView(fullView, filters, { ...visibility, hidden: next }, keep))
    }
    fitVisibilityChange()
  }

  const showAllNodes = () => {
    rememberView("showing all nodes")
    const next = new Set<string>()
    setIsolated(null)
    setHidden(next)
    syncVisibleSelection(filterView(fullView, filters, undefined, keep))
    fitVisibilityChange()
  }

  /** Back to the canvas when a panel closes (focus would otherwise fall to the page). */
  const returnToCanvas = () => {
    const widget = canvasArea.current?.querySelector<HTMLElement>("[role='application'], [data-grouped-graph]")
    if (!widget) return
    quietFocus.current = true
    widget.focus()
    quietFocus.current = false
  }

  // After the panel (and any dialog in it, with its focus trap) has unmounted.
  const [canvasRefocus, setCanvasRefocus] = useState(0)
  useEffect(() => {
    if (canvasRefocus) returnToCanvas()
  }, [canvasRefocus])

  const undoGraphChange = () => {
    const previous = undoHistory.at(-1)
    if (!previous) return
    setUndoHistory((history) => history.slice(0, -1))
    if (previous.kind === "positions") {
      setPositions(previous.positions)
      setLayout((current) => ({ ...current, strategy: "incremental" }))
      // Rebuild the canvas from the restored coordinates rather than starting another layout.
      setCanvasRevision((revision) => revision + 1)
    } else {
      setExpanded(previous.expanded)
      setIsolated(previous.isolated)
      setHidden(previous.hidden)
      setFilters(previous.filters)
      if (columnLayout !== previous.columnLayout) setColumnLayout(previous.columnLayout)
      setCollapseAssociations(previous.collapseAssociations)
      setSelection(previous.selection)
      setActiveNodeId(previous.activeNodeId)
      setActiveEdgeId(previous.activeEdgeId)
      setInspecting(null)
      onSelectForAi(previous.activeNodeId)
    }
    setNodeMenu(null)
    setCanvasRefocus((revision) => revision + 1)
    fitVisibilityChange()
    setMessage(`Undid ${previous.label}.`)
  }

  const handleUndoShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!undoHistory.length || event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey ||
        !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") return
    const target = event.target
    if (target instanceof HTMLElement && (
      target.isContentEditable || target.closest("input, textarea, select, [role='textbox']")
    )) return
    event.preventDefault()
    undoGraphChange()
  })

  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => handleUndoShortcut(event)
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [active])

  const closeInspector = () => {
    setInspecting(null)
    setCanvasRefocus((n) => n + 1)
  }

  const focusTokens = useRef(0)
  /** An explicit open (click, Enter, Details): the panel takes focus. */
  const openInspector = (kind: "node" | "relationship", id: string) => setInspecting({ kind, id, focusToken: ++focusTokens.current })
  // A change picked in the timeline: select and inspect it (the inspector explains if it isn't in this view).
  const [handledOpen, setHandledOpen] = useState(openRequest?.token)
  if (openRequest && openRequest.token !== handledOpen) {
    setHandledOpen(openRequest.token)
    setSelection([openRequest.id])
    setInspecting({ kind: view.nodes.has(openRequest.id) || !view.edges.has(openRequest.id) ? "node" : "relationship", id: openRequest.id, focusToken: -openRequest.token })
  }

  const edgeSentence = (id: string) => {
    const edge = view.edges.get(id)
    if (!edge) return ""
    return `${nodeName(edge.source_id)} ${edge.label} ${nodeName(edge.target_id)}, relationship`
  }

  const select = (ids: string[]) => {
    // A single relationship (clicking an edge) opens its panel; association edges carry their node's id.
    if (ids.length === 1 && view.edges.has(ids[0]) && !view.nodes.has(ids[0])) {
      setSelection(ids)
      setActiveEdgeId(ids[0])
      openInspector("relationship", ids[0])
      return
    }
    setSelection(ids)
    setActiveEdgeId(null)
    const last = [...ids].reverse().find((id) => view.nodes.has(id))
    onSelectForAi(last ?? (view.nodes.has(focus) ? focus : undefined))
    if (last) {
      setActiveNodeId(last)
      setMessage(describeNode(view, last, true, channels))
      // An open node panel follows the selection without taking focus; a relationship panel stays as it is.
      if (inspecting?.kind === "node" && inspecting.id !== last) setInspecting({ ...inspecting, id: last })
    } else if (ids.length === 0) {
      setMessage("Selection cleared")
    }
  }

  const openNodeMenu = (id: string, client: { x: number; y: number }) => {
    if (!view.nodes.has(id)) return
    const ids = selectedNodes.includes(id) ? selectedNodes : [id]
    if (ids.length === 1 && selectedNodes[0] !== id) select(ids)
    setNodeMenu({ ids, ...client })
  }

  /** After a record is deleted or archived from the graph: drop it from the panel, selection and focus. */
  const leaveRemoved = (removed: string) => {
    if (inspecting?.id === removed) closeInspector()
    setSelection((current) => current.filter((id) => id !== removed))
    void queryClient.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })
    // The focus itself is gone: move the view to another record still on screen.
    if (removed === focus) {
      const next = [...view.nodes.keys()].find((id) => id !== removed)
      go(next ? { focus: next } : {})
    }
  }

  /** Archive from the node menu: reversible, so no confirmation, with Undo in the message. */
  const archiveNode = (id: string) => {
    const name = view.nodes.get(id)?.display_name ?? "Record"
    void queryClient.fetchQuery({ ...nodeQuery(workspaceId, id), staleTime: 0 }).then((node) =>
      setArchived.mutate({ node, archive: true }, {
        onSuccess: (archived) => {
          leaveRemoved(id)
          toast.success(`${name} archived`, {
            description: "Hidden from the graph and lists. Its history is kept.",
            action: { label: "Undo", onClick: () => setArchived.mutate({ node: archived, archive: false }, {
              onSuccess: () => toast.success(`${name} restored`),
              onError: (error) => toast.error(`Couldn't restore ${name}: ${errorMessage(error)}`),
            }) },
          })
        },
        onError: (error) => toast.error(`Couldn't archive ${name}: ${errorMessage(error)}`),
      }),
      (error) => toast.error(`Couldn't archive ${name}: ${errorMessage(error)}`),
    )
  }

  const expandNodes = (ids: string[]) => {
    const pending = ids.filter((id) => isolated
      ? !isolated.expanded.includes(id)
      : !expanded.includes(id) && !(id === focus && depth === 1))
    if (!pending.length) {
      setMessage(ids.length === 1 ? `${nodeName(ids[0])}: neighbours already shown` : "Selected neighbours already shown")
      return
    }
    rememberView("expanding nodes")
    if (isolated) setIsolated({ ...isolated, expanded: [...isolated.expanded, ...pending] })
    setExpandTargets(pending)
    setMessage("")
    setLiveSource("expand")
    setExpanded((previous) => [...new Set([...previous, ...pending])])
    if (isolated) fitVisibilityChange()
    else setFitGrouped(true)
    setLayout((current) => ({ ...current, strategy: "incremental" }))
  }

  const expand = (id: string) => expandNodes([id])

  // ⇧E: drop this entity's expansion. Nodes only it brought leave; every other node keeps its position.
  const collapse = (id: string) => {
    if (!expanded.includes(id)) {
      setMessage(`${nodeName(id)} has no expansion to collapse`)
      return
    }
    rememberView("collapsing nodes")
    setCollapsedName(nodeName(id))
    setMessage("")
    setLiveSource("collapse")
    setExpanded((prev) => prev.filter((x) => x !== id))
    if (isolated) setIsolated({ ...isolated, expanded: isolated.expanded.filter((x) => x !== id) })
    setLayout((l) => ({ ...l, strategy: "incremental" }))
  }

  const refocus = (id: string) => {
    if (id === focus) {
      canvas.current?.center(id)
      return
    }
    go({ focus: id, depth })
  }

  const onKeyCommand = (command: KeyCommand) => {
    switch (command) {
      case "expand":
        return actionTargets.length && expandNodes(actionTargets)
      case "focus":
        return target && refocus(target)
      case "collapse":
        return target && collapse(target)
      case "openRelationship":
        if (activeEdgeId && view.edges.has(activeEdgeId)) select([activeEdgeId])
        return
      case "open": {
        if (activeEdgeId) {
          const edge = view.edges.get(activeEdgeId)
          if (edge) select([edge.source_id === activeNodeId ? edge.target_id : edge.source_id])
          return
        }
        if (view.nodes.has(activeNodeId)) openInspector("node", activeNodeId)
        return
      }
      case "nextEdge":
      case "prevEdge": {
        const incidents = incidentEdges(view, activeNodeId)
        if (incidents.length === 0) {
          setMessage(`${nodeName(activeNodeId)} has no relationships in view`)
          return
        }
        const current = incidents.findIndex((i) => i.edge.id === activeEdgeId)
        const step = command === "nextEdge" ? 1 : -1
        const next = current === -1 ? (step === 1 ? 0 : incidents.length - 1) : (current + step + incidents.length) % incidents.length
        const item = incidents[next]
        setActiveEdgeId(item.edge.id)
        setMessage(`${item.label} ${item.other.display_name}, ${next + 1} of ${incidents.length}`)
        return
      }
      case "toggleSelect": {
        if (!view.nodes.has(activeNodeId)) return
        const next = selection.includes(activeNodeId) ? selection.filter((id) => id !== activeNodeId) : [...selection, activeNodeId]
        setSelection(next)
        onSelectForAi(next.at(-1) ?? (view.nodes.has(focus) ? focus : undefined))
        setMessage(describeNode(view, activeNodeId, next.includes(activeNodeId), channels))
        return
      }
      case "clear":
        select([])
        return
    }
  }

  // A cited relationship is drawn as a highlighted run (source, edge, target); Octopilot's evidence is highlighted.
  const overlays = useMemo(() => {
    const highlight = answerHighlights.size ? [...answerHighlights] : undefined
    const edge = citation && inspecting?.kind === "relationship" && inspecting.id === citation
      ? view.edges.get(citation) : undefined
    if (edge) return { paths: [[edge.source_id, edge.id, edge.target_id]], highlight }
    return highlight ? { highlight } : undefined
  }, [citation, inspecting, view.edges, answerHighlights])
  // Time travel: a brief halo on what appeared or changed since the previous moment (in the direction travelled).
  const [haloFadedAt, setHaloFadedAt] = useState<string>()
  useEffect(() => {
    if (!asOf) return
    const timer = window.setTimeout(() => setHaloFadedAt(asOf), 2400)
    return () => window.clearTimeout(timer)
  }, [asOf])
  const travelHalos = useMemo(() => {
    if (!asOf || !asOfFrom || haloFadedAt === asOf || !snapshot.data || snapshot.isPlaceholderData || !fromSnapshot.data || fromSnapshot.isPlaceholderData) return undefined
    const ids = compareSnapshots(fromSnapshot.data, snapshot.data).filter((change) => change.action !== "Removed").map((change) => change.id)
    return ids.length ? ids : undefined
  }, [asOf, asOfFrom, haloFadedAt, snapshot.data, snapshot.isPlaceholderData, fromSnapshot.data, fromSnapshot.isPlaceholderData])
  const canvasOverlays = useMemo(() => {
    const withHalos = travelHalos ? { ...(overlays ?? {}), halos: travelHalos } : overlays
    return aiContextId ? { ...(withHalos ?? {}), aiContext: aiContextId } : withHalos
  }, [overlays, aiContextId, travelHalos])

  if (base.isPending) return <PageSkeleton />
  if (base.isError) return (
    <>
      <div className="border-b bg-card px-4 py-2">{opportunityPicker()}</div>
      <GraphLoadError workspaceId={workspaceId} focus={focus} depth={depth} error={base.error} retry={() => void base.refetch()} />
    </>
  )

  const focusNode = fullView.nodes.get(focus)
  const focusName = focusNode?.display_name ?? "Entity"
  const legend = [...new Map([...fullView.nodes.values()].map((node) => [node.type.id, node.type])).values()]
    .sort((a, b) => a.label.localeCompare(b.label))
  const relLegend = [...new Map([...fullView.edges.values()].map((edge) => [edge.type_key, {
    key: edge.type_key, label: edge.label, symmetric: edge.is_symmetric, color: relationshipColor(edge.type_key),
  }])).values()].sort((a, b) => a.label.localeCompare(b.label))
  const anyCollapsed = elements.nodes.some((n) => n.association)
  const inspectedEdge = inspecting?.kind === "relationship" ? view.edges.get(inspecting.id) : undefined
  const stakeholder = inspectedEdge?.stakeholder_role ? {
    role: inspectedEdge.stakeholder_role,
    label: inspectedEdge.label,
    opportunity: { id: inspectedEdge.source_id, name: nodeName(inspectedEdge.source_id) },
    person: { id: inspectedEdge.target_id, name: nodeName(inspectedEdge.target_id) },
  } : undefined

  // Derived live-region text for expansions (no state sync needed).
  let live = message
  if (!message && liveSource === "expand" && expandTargets.length) {
    const queries = expandTargets.map((id) => expansions[expanded.indexOf(id)])
    const name = expandTargets.length === 1 ? nodeName(expandTargets[0]) : `${expandTargets.length} selected entities`
    live = queries.some((query) => query?.isPending)
      ? `Loading neighbours of ${name}…`
      : queries.some((query) => query?.isError)
        ? `Couldn't expand ${name}`
        : `Expanded ${name}. ${view.nodes.size} entities in view.`
  }
  if (!message && liveSource === "collapse" && collapsedName) live = `Collapsed ${collapsedName}. ${view.nodes.size} entities in view.`
  if (!live) live = `Graph of ${focusName}: ${view.nodes.size} entities, ${view.edges.size} relationships.`

  const failed = expanded.flatMap((id, i) => (expansions[i]?.isError ? [{ id, error: expansions[i].error }] : []))
  const truncatedExpansions = expanded.flatMap((id, i) => {
    const d = expansions[i]?.data
    return d?.truncated ? [{ id, shown: d.nodes.length, total: d.total_nodes }] : []
  })
  // One truncation notice at most: the focus neighbourhood, else the merged-view cap, else an expansion.
  const truncation = base.data.truncated
    ? { shown: base.data.nodes.length, total: formatTotal(base.data.total_nodes), around: null }
    : fullView.capped
      ? { shown: fullView.nodes.size, total: formatTotal(fullView.total), around: null }
      : truncatedExpansions[0]
        ? { shown: truncatedExpansions[0].shown, total: formatTotal(truncatedExpansions[0].total), around: nodeName(truncatedExpansions[0].id) }
        : null

  // Quiet toolbar: borderless buttons, a soft fill when pressed; colour stays on the graph itself.
  const toolbarButton = "h-8 px-2 text-[13px] font-medium text-muted-foreground hover:text-foreground aria-expanded:text-foreground"
  const toolbarDivider = <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />
  const viewRevision = visibilityRevision ? `${expandedView}:${visibilityRevision}` : expandedView
  const fitRevision = answerHighlights.size ? `${viewRevision}:${answerEvidence?.id}` : viewRevision
  const filterProps = {
    nodes: legend, relationships: relLegend, icons: iconByTypeId, filters, onChange: applyFilters, eventTypeIds: eventTypeIdSet,
    lanes: laneEntries, hiddenLanes, onToggleLane: toggleLane, groupSections,
    onShowAllLanes: () => columnLayout && setHiddenLanesByLayout((previous) => ({ ...previous, [columnLayout]: new Set<string>() })),
  }
  const legendNotes = <>
    {!columnLayout && anyCollapsed ? <span>⬡ association drawn as an edge</span> : null}
    {powerInterestShown && [...view.nodes.values()].some((n) => n.power_interest) ? (
      <span role="group" aria-label="Power / interest badges" className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
        {POWER_INTEREST.map((entry) => (
          <PowerInterestBadge key={entry.key} value={entry.key} className="inline-flex items-center gap-1" />
        ))}
      </span>
    ) : null}
    {teamIds.size ? (
      <span className="inline-flex items-center gap-1">
        <img src={TEAM_BADGE_URL} alt="" aria-hidden className="size-3.5" />
        {workspace.data?.team_group ? `${workspace.data.team_group} team` : "Your team"}
      </span>
    ) : null}
  </>
  const hasNotes = (!columnLayout && anyCollapsed) || (powerInterestShown && [...view.nodes.values()].some((n) => n.power_interest)) || teamIds.size > 0
  const toggleWholeGraph = () => {
    rememberView(showAll !== null ? "showing the neighbourhood" : "showing the whole graph")
    setShowAll(showAll === null)
  }
  const maxNodesItems = (
    <DropdownMenuRadioGroup value={String(showAll ?? "")} onValueChange={(value) => {
      rememberView("changing how many nodes to show")
      setShowAllLimit(Number(value) as ShowAllLimit)
    }}>
      {SHOW_ALL_LIMITS.map((limit) => <DropdownMenuRadioItem key={limit} value={String(limit)} className="tabular-nums">Max {limit}</DropdownMenuRadioItem>)}
    </DropdownMenuRadioGroup>
  )
  const toolbar = (
    <div role="group" aria-label="Graph tools"
      className="float-surface pointer-events-auto flex max-w-full flex-nowrap items-center gap-px p-1">
      <SpotlightSearch workspaceId={workspaceId} onPick={(id) => go({ focus: id, depth })} triggerClassName={toolbarIconClass} />
      <FiltersButton {...filterProps} />
      {asOf ? <AsOfChip asOf={asOf} onExit={onExitTimeTravel} /> : (
        <ToolButton label="Time travel" tip="Time travel: see the graph as it was on an earlier date" icon={History} onClick={onTimeTravel} />
      )}
      {toolbarDivider}
      <ToolButton label="Undo" tip="Undo" keys="⌘Z" shortcut="Meta+Z Control+Z" icon={Undo2} disabled={!undoHistory.length} onClick={undoGraphChange} />
      {columnLayout ? (
        <ToolButton label={fitGrouped ? "Actual size" : "Fit"} icon={Maximize2} onClick={() => setFitGrouped(!fitGrouped)} />
      ) : (
        <ToolButton label="Re-layout" tip="Re-layout the graph" icon={Sparkles} onClick={() => {
          if (!asOf && view.nodes.size && Object.keys(positions).length) remember({ kind: "positions", label: "re-layout", positions })
          setLayout((l) => ({ strategy: "organic", runToken: (l.runToken ?? 0) + 1, seed: l.seed }))
        }} />
      )}
      {toolbarDivider}
      <div role="group" aria-label="Depth" className="hidden h-8 items-center gap-0.5 rounded-[7px] bg-muted/70 p-0.5 @min-[30rem]:flex">
        <span aria-hidden className="hidden px-1 text-[11px] font-medium text-muted-foreground @min-[56rem]:inline">Depth</span>
        {([1, 2] as const).map((d) => (
          <Tooltip key={d}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-pressed={depth === d}
                aria-label={`Depth ${d}`}
                onClick={() => d !== depth && go({ focus, depth: d })}
                className={cn(
                  "h-7 min-w-7 rounded-[5px] px-1.5 text-xs font-semibold tabular-nums transition-colors duration-120 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                  depth === d ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {d}
              </button>
            </TooltipTrigger>
            <TooltipContent>{d === 1 ? "Depth 1: direct neighbours" : "Depth 2: neighbours of neighbours"}</TooltipContent>
          </Tooltip>
        ))}
      </div>
      <div role="group" aria-label="Explore" className="hidden items-center gap-0.5 @min-[40rem]:flex">
        <ToolButton label="Whole graph" tip={showAll !== null ? "Show the focus's neighbours" : "Show the whole graph"} icon={Network}
          pressed={showAll !== null} onClick={toggleWholeGraph} />
        {showAll !== null ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="ghost" className={cn(toolbarButton, "gap-1 px-1.5 tabular-nums")} aria-label={`Most nodes to show: ${showAll}`}>
                Max {showAll}<ChevronDown aria-hidden className="size-3.5 opacity-60" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Most nodes to show</DropdownMenuLabel>
              {maxNodesItems}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <ToolButton label="Expand" tip="Expand: show neighbours" keys="E" shortcut="E" icon={Expand} disabled={!actionTargets.length} onClick={() => expandNodes(actionTargets)} />
        <ToolButton label="Isolate" tip="Isolate the selection" icon={Scan} disabled={!actionTargets.length} onClick={() => restrictNodes(actionTargets, "isolate")} />
        {isolated || hidden.size ? (
          <Button size="sm" variant="ghost" className={toolbarButton} onClick={showAllNodes}><Eye aria-hidden /> Show all nodes</Button>
        ) : null}
        <ToolButton label="Focus" tip="Focus on the selection" keys="F" shortcut="F" icon={Crosshair} disabled={!target} onClick={() => target && refocus(target)} />
      </div>
      {/* Narrow canvas (inspector and Octopilot open): the same actions in one overflow menu. */}
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="icon-sm" variant="ghost" className={cn(toolbarButton, "size-8 px-0 @min-[40rem]:hidden")} aria-label="More graph tools">
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>More graph tools</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="start" className="w-72">
          {narrowCanvas ? <>
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Depth</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={String(depth)} onValueChange={(value) => Number(value) !== depth && go({ focus, depth: Number(value) as GraphDepth })}>
              <DropdownMenuRadioItem value="1">Depth 1: direct neighbours</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="2">Depth 2: neighbours of neighbours</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
          </> : null}
          <DropdownMenuCheckboxItem checked={showAll !== null} onSelect={(event) => event.preventDefault()} onCheckedChange={toggleWholeGraph}>
            <Network aria-hidden /> Whole graph
          </DropdownMenuCheckboxItem>
          {showAll !== null ? <>
            <DropdownMenuLabel className="pl-8 text-xs font-normal text-muted-foreground">Most nodes to show</DropdownMenuLabel>
            {maxNodesItems}
          </> : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!actionTargets.length} onSelect={() => expandNodes(actionTargets)}>
            <Expand aria-hidden /> Expand <DropdownMenuShortcut>E</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!actionTargets.length} onSelect={() => restrictNodes(actionTargets, "isolate")}>
            <Scan aria-hidden /> Isolate
          </DropdownMenuItem>
          {isolated || hidden.size ? <DropdownMenuItem onSelect={showAllNodes}><Eye aria-hidden /> Show all nodes</DropdownMenuItem> : null}
          <DropdownMenuItem disabled={!target} onSelect={() => target && refocus(target)}>
            <Crosshair aria-hidden /> Focus <DropdownMenuShortcut>F</DropdownMenuShortcut>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {toolbarDivider}
      <div role="group" aria-label="Graph layout and opportunity view" className="flex min-w-0 items-center gap-0.5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="sm" variant="ghost" className={toolbarButton}
              aria-label={`Graph layout: ${layoutLabel}`}>
              <LayoutGrid aria-hidden />
              <span className="hidden @min-[52rem]:inline">{layoutLabel}</span>
              <ChevronDown aria-hidden className="size-3.5 opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup value={columnLayout === "group" && shownCategory?.id ? `group:${shownCategory.id}` : columnLayout ?? "free"} onValueChange={(value) => {
              const category = value.startsWith("group:") ? value.slice("group:".length) : undefined
              const next = category ? "group" : value === "type" || value === "medpicc" || value === "power_interest" ? value : undefined
              if (next === columnLayout && (!category || category === shownCategory?.id)) return
              if (category) setGroupCategoryId(category)
              rememberView("changing the layout")
              if (next) setLayout((previous) => ({ ...previous, strategy: "incremental" }))
              setFitGrouped(true)
              setColumnLayout(next)
            }}>
              <DropdownMenuRadioItem value="free">Free layout</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="type">By node type</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="medpicc">By MEDPICC</DropdownMenuRadioItem>
              {groupCategories.length || powerInterestEnabled ? <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">By group</DropdownMenuLabel>
                {groupCategories.map((category) => (
                  <DropdownMenuRadioItem key={category.id} value={`group:${category.id}`}>By {category.name}</DropdownMenuRadioItem>
                ))}
                {/* The built-in Power & interest category keeps its own column layout. */}
                {powerInterestEnabled ? <DropdownMenuRadioItem value="power_interest">By power / interest</DropdownMenuRadioItem> : null}
              </> : null}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {opportunityPicker(true)}
      </div>
      {!columnLayout || powerInterestEnabled ? <>
        {toolbarDivider}
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button type="button" size="sm" variant="ghost" className={cn(toolbarButton, "gap-1 px-1.5")} aria-label="Display options">
                  <SlidersHorizontal aria-hidden />
                  <ChevronDown aria-hidden className="size-3.5 opacity-60" />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>Display options</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Display</DropdownMenuLabel>
            {!columnLayout && hasAssociations ? (
              <DropdownMenuCheckboxItem checked={collapseAssociations} onSelect={(event) => event.preventDefault()}
                onCheckedChange={() => {
                  rememberView("changing association display")
                  setCollapseAssociations((on) => !on)
                }}>
                <Hexagon aria-hidden /> Collapse associations
              </DropdownMenuCheckboxItem>
            ) : null}
            {!columnLayout && hasEventGroups ? (
              <DropdownMenuCheckboxItem checked={mergeEvents} onSelect={(event) => event.preventDefault()}
                onCheckedChange={() => setMergeEvents(!mergeEvents)}>
                <Layers aria-hidden /> Merge events
              </DropdownMenuCheckboxItem>
            ) : null}
            {!columnLayout ? (
              <DropdownMenuCheckboxItem checked={edgeLabelsShown} onSelect={(event) => event.preventDefault()}
                onCheckedChange={() => setEdgeLabelsShown(!edgeLabelsShown)}>
                <Tag aria-hidden /> Edge labels
              </DropdownMenuCheckboxItem>
            ) : null}
            {powerInterestEnabled ? (
              <DropdownMenuCheckboxItem checked={powerInterestShown} onSelect={(event) => event.preventDefault()}
                onCheckedChange={() => setPowerInterestShown(!powerInterestShown)}>
                <Grid2x2 aria-hidden /> Power / interest
              </DropdownMenuCheckboxItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </> : null}
    </div>
  )
  return (
    <div className="flex h-full min-h-0 flex-col">
      {truncation ? (
        <Notice>
          Showing {truncation.shown} of {truncation.total}
          {truncation.around ? ` around ${truncation.around}` : ""} — narrow the depth or{" "}
          <Link to="/w/$workspaceId/entities" params={{ workspaceId }} className="underline underline-offset-2">
            open the entity table
          </Link>
          .
        </Notice>
      ) : null}
      {failed.length > 0 ? (
        <Alert variant="destructive" role="alert" className="rounded-none border-x-0 border-t-0">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            {failed.map((f) => (
              <span key={f.id}>
                Couldn't expand {nodeName(f.id)}: {graphErrorCopy(f.error)}
              </span>
            ))}
            <Button size="sm" variant="outline" onClick={() => {
              rememberView("clearing failed expansions")
              const keep = (id: string) => !failed.some((entry) => entry.id === id)
              setExpanded((previous) => previous.filter(keep))
              if (isolated) setIsolated({ ...isolated, expanded: isolated.expanded.filter(keep) })
            }}>
              Dismiss
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}


      {opportunityId && base.data && Object.keys(base.data.medpicc ?? {}).length === 0 ? (
        <p className="border-b px-3 py-2 text-xs text-muted-foreground">
          Find an entity with Search entities, then open its card to add MEDPICC tags for this opportunity.
        </p>
      ) : null}

      <div className="relative flex min-h-0 flex-1">
        <div ref={canvasArea} className="@container relative flex min-w-0 flex-1 flex-col">
          {columnLayout === "group" && categories.isPending ? <PageSkeleton /> :
          columnLayout === "group" && categories.isError ? <ErrorState error={categories.error} onRetry={() => void categories.refetch()} /> :
          columnLayout ? (
            <GroupedGraph groups={shownCategory?.values ?? (columnLayout === "group" ? [] : undefined)} layout={columnLayout} view={view} elements={columnElements}
              medpicc={laneMedpicc}
              hiddenLanes={hiddenLanes}
              expandedView={fitRevision}
              fit={fitGrouped}
              selection={selection} overlays={overlays}
              onNode={(id, extend) => {
                select(extend ? selection.includes(id) ? selection.filter((selected) => selected !== id) : [...selection, id] : [id])
                if (!extend) openInspector("node", id)
              }}
              onNodeMenu={openNodeMenu}
              onEdge={(id) => select([id])}
              {...(canMove ? { onMove: moveNode } : {})} />
          ) : <GraphCanvas
            key={canvasRevision}
            ref={canvas}
            label={`Graph of ${focusName}. Arrow keys move between entities; press Enter for details.`}
            className="graph-canvas"
            elements={elements}
            positions={shownPositions}
            layout={{ ...layout, fitRevision }}
            selection={selection}
            activeId={activeEdgeId ?? activeNodeId}
            overlays={canvasOverlays}
            interaction={{ connect: false, dragPin: true, openOnTap: true }}
            edgeLabels={edgeLabelsShown}
            on={{
              select,
              nodeMenu: openNodeMenu,
              activate: (id) => openInspector(view.nodes.has(id) ? "node" : "relationship", id),
              connectRequest: () => {},
              positionsChanged: moveShown,
              nodesMoved: (delta) => {
                if (!Object.entries(delta).some(([id, current]) => {
                  const previous = positions[id]
                  return !previous || previous.x !== current.x || previous.y !== current.y || previous.pinned !== current.pinned
                })) return
                if (!asOf) remember({ kind: "positions", label: "moving nodes", positions })
                moveShown(delta)
              },
              expandRequest: expand,
              keyCommand: onKeyCommand,
              // Tab into the canvas: say where the user is (one live region, so nothing is announced twice).
              focusIn: () => {
                if (quietFocus.current) return
                if (activeEdgeId && view.edges.has(activeEdgeId)) announce(edgeSentence(activeEdgeId))
                else if (view.nodes.has(activeNodeId)) announce(describeNode(view, activeNodeId, selection.includes(activeNodeId), channels))
              },
            }}
          />}
          {view.nodes.size === 0 ? (
            <p className="pointer-events-none absolute inset-x-0 top-20 z-[4] mx-auto w-fit rounded-full border bg-card px-4 py-1.5 text-sm text-muted-foreground shadow-float">
              {hidden.size || isolated ? "No nodes are visible." : asOf && !fullView.nodes.size
                ? `${focusNode ? focusName : "The focused record"} wasn’t in the graph on ${asOfDay.format(new Date(asOf))}.` : "No entities match the current filters."}
            </p>
          ) : view.edges.size === 0 && !isolated && !columnLayout ? (
            <p className="pointer-events-none absolute inset-x-0 top-20 z-[4] mx-auto w-fit rounded-full border bg-card px-4 py-1.5 text-sm text-muted-foreground shadow-float">
              {fullView.edges.size ? "No relationships match the current filters." : `No relationships recorded for ${focusName} yet.`}
            </p>
          ) : null}
          {answerEvidence && answerHighlights.size ? (
            <div key={answerEvidence.id} aria-hidden="true" data-ai-graph-frame
              className="ai-graph-frame pointer-events-none absolute inset-0 z-[1]" />
          ) : null}
          <div className="pointer-events-none absolute inset-x-3 top-3 z-[5] flex">{toolbar}</div>
          <div className="pointer-events-none absolute bottom-3 left-3 z-[5] flex max-w-[calc(100%-9rem)]">
            <GraphKey nodes={legend} relationships={relLegend} icons={iconByTypeId}
              notes={hasNotes ? legendNotes : undefined}
              footer={!columnLayout ? <KeyboardShortcuts /> : undefined} />
          </div>
          {!columnLayout ? (
            <div role="group" aria-label="Zoom" className="float-surface absolute right-3 bottom-3 z-[5] flex items-center gap-0.5 p-1">
              <ToolButton label="Zoom out" keys="−" icon={Minus} onClick={() => canvas.current?.zoomBy(1 / 1.25)} />
              <ToolButton label="Zoom in" keys="+" icon={Plus} onClick={() => canvas.current?.zoomBy(1.25)} />
              <span aria-hidden className="mx-0.5 h-5 w-px bg-border" />
              <ToolButton label="Fit" tip="Fit to screen" keys="0" shortcut="0" icon={Maximize2} onClick={() => canvas.current?.fit()} />
            </div>
          ) : null}
          {timeline ? (
            // Centred over the canvas, clear of the legend (left) and zoom controls (right); higher on narrow canvases.
            <div className="pointer-events-none absolute bottom-3 left-1/2 z-[6] w-[min(56rem,calc(100%-17rem))] -translate-x-1/2 @max-[44rem]:bottom-14 @max-[44rem]:w-[calc(100%-1.5rem)]">
              {timeline}
            </div>
          ) : null}
          {asOf && base.isPlaceholderData ? (
            <p role="status" className="pointer-events-none absolute top-16 left-1/2 z-[5] -translate-x-1/2 rounded-full border bg-card px-3 py-1 text-xs text-muted-foreground shadow-float">
              Loading the graph as of {asOfDay.format(new Date(asOf))}…
            </p>
          ) : null}
        </div>

        {inspecting ? (
          <div style={{ "--inspector-width": `${inspectorSize.width}px` } as CSSProperties}
            className="absolute inset-y-0 right-0 z-10 flex w-full max-w-(--inspector-width) flex-col border-l bg-card shadow-md @min-[44rem]:static @min-[44rem]:w-(--inspector-width) @min-[44rem]:shrink-0 @min-[44rem]:shadow-none [&>*]:min-h-0 [&>*]:flex-1">
            <PanelResizeHandle label="Resize inspector" size={inspectorSize} />
            {inspecting?.kind === "relationship" && !asOf ? (
              <RelationshipInspector
                key={inspecting.id}
                workspaceId={workspaceId}
                relationshipId={inspecting.id}
                stakeholder={stakeholder}
                focusToken={inspecting.focusToken}
                onClose={closeInspector}
                onSelectNode={(id) => {
                  if (!view.nodes.has(id)) return
                  select([id])
                  openInspector("node", id)
                }}
              />
            ) : null}
            {inspecting?.kind === "node" && (asOf || view.nodes.has(inspecting.id)) ? (
              <GraphInspector
                workspaceId={workspaceId}
                view={view}
                nodeId={inspecting.id}
                eventGroup={mergeEvents ? eventGroupList.find((ids) => ids.includes(inspecting.id)) : undefined}
                onStep={(id) => openInspector("node", id)}
                opportunityId={opportunityId !== inspecting.id ? opportunityId : undefined}
                focusToken={inspecting.focusToken}
                asOf={asOf}
                pastValues={asOf ? snapshot.data?.attributes[inspecting.id] : undefined}
                onClose={closeInspector}
                onSelect={(id) => {
                  select([id])
                  openInspector("node", id)
                }}
              />
            ) : null}
          </div>
        ) : null}
      </div>

      <div aria-live="polite" aria-atomic="true" className="sr-only" data-testid="graph-live">
        {blank ? "" : live}
      </div>

      {nodeMenu && active ? (
        <NodeMenu
          x={nodeMenu.x} y={nodeMenu.y} count={nodeMenu.ids.length}
          onExpand={() => expandNodes(nodeMenu.ids)}
          onIsolate={() => restrictNodes(nodeMenu.ids, "isolate")}
          onHide={() => restrictNodes(nodeMenu.ids, "hide")}
          {...(canEdit && nodeMenu.ids.length > 0 && nodeMenu.ids.every((id) => view.nodes.has(id)) ? {
            ...(nodeMenu.ids.length === 1 ? { onConnect: () => setMenuAction({ kind: "connect", ids: nodeMenu.ids }) } : {}),
            ...(nodeMenu.ids.length === 2 ? { onLinkTogether: () => setMenuAction({ kind: "link", ids: nodeMenu.ids }) } : {}),
            ...(nodeMenu.ids.every((id) => !view.nodes.get(id)?.event_status) ? { onAddEvent: () => setMenuAction({ kind: "event", ids: nodeMenu.ids }) } : {}),
            onArchive: () => nodeMenu.ids.forEach((id) => archiveNode(id)),
            onDelete: () => setMenuAction({ kind: "delete", ids: nodeMenu.ids }),
          } : {})}
          onClose={() => setNodeMenu(null)}
          onRestoreFocus={() => setCanvasRefocus((n) => n + 1)}
        />
      ) : null}

      {menuAction?.kind === "event" ? (
        <Dialog open onOpenChange={(open) => { if (!open) setMenuAction(null) }}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>Add event</DialogTitle>
              <DialogDescription>
                Linked to {menuAction.ids.map((id) => fullView.nodes.get(id)?.display_name).filter(Boolean).join(", ")}.
              </DialogDescription>
            </DialogHeader>
            <EventCreateForm
              workspaceId={workspaceId}
              targets={menuAction.ids.flatMap((id) => {
                const n = fullView.nodes.get(id)
                return n ? [{ id, nodeTypeId: n.type.id, name: n.display_name }] : []
              })}
              onDone={() => {
                setMenuAction(null)
                void queryClient.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })
              }}
            />
          </DialogContent>
        </Dialog>
      ) : null}
      {menuNode && menuAction?.kind === "connect" ? (
        <ConnectDialog workspaceId={workspaceId} open
          from={{ id: menuNode.id, display_name: menuNode.display_name, type: { id: menuNode.type.id, label: menuNode.type.label }, starts_on: menuNode.starts_on }}
          onOpenChange={(open) => { if (!open) setMenuAction(null) }}
          onCreated={() => void queryClient.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })} />
      ) : null}
      {menuNode && menuOther && menuAction?.kind === "link" ? (
        <ConnectDialog workspaceId={workspaceId} open
          from={{ id: menuNode.id, display_name: menuNode.display_name, type: { id: menuNode.type.id, label: menuNode.type.label }, starts_on: menuNode.starts_on }}
          to={{ id: menuOther.id, display_name: menuOther.display_name, type: { id: menuOther.type.id, label: menuOther.type.label }, starts_on: menuOther.starts_on }}
          onOpenChange={(open) => { if (!open) setMenuAction(null) }}
          onCreated={() => void queryClient.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })} />
      ) : null}
      {menuNode && menuAction?.kind === "delete" ? (
        <DeleteEntityDialog key={menuNode.id} workspaceId={workspaceId} node={menuNode} open
          onOpenChange={(open) => { if (!open) setMenuAction(null) }}
          onDeleted={() => {
            leaveRemoved(menuNode.id)
            const rest = menuAction.ids.slice(1).filter((id) => fullView.nodes.has(id))
            setMenuAction(rest.length ? { kind: "delete", ids: rest } : null)
          }} />
      ) : null}


    </div>
  )
}

const asOfDay = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" })

/** Time travel's toolbar state: an amber "As of <date>" (opens the date picker) and × back to live. */
function AsOfChip({ asOf, onExit }: { asOf: string; onExit: () => void }) {
  return (
    <div className="mx-0.5 flex h-[30px] shrink-0 items-center rounded-[7px] border border-[#FDE68A] bg-[#FFFBEB] text-[13px] font-medium text-[#92400E] dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300">
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" aria-label={`Time travel: as of ${asOfDay.format(new Date(asOf))}. Pick a date`}
            className="flex h-full items-center gap-1.5 rounded-l-[7px] pr-1.5 pl-2 hover:bg-amber-500/10"
            onClick={() => document.querySelector<HTMLInputElement>("input[data-time-travel-date]")?.showPicker?.()}>
            <History aria-hidden className="size-4" />
            <span className="hidden whitespace-nowrap @min-[36rem]:inline">As of {asOfDay.format(new Date(asOf))}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent>As of {asOfDay.format(new Date(asOf))} (UTC). Pick a date</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" aria-label="Back to live graph" onClick={onExit}
            className="grid h-full w-7 place-items-center rounded-r-[7px] hover:bg-amber-500/15">
            <X aria-hidden className="size-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent>Back to the live graph</TooltipContent>
      </Tooltip>
    </div>
  )
}

/** Matches ToolButton, for icon triggers rendered by other components (the search). */
const toolbarIconClass = cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "size-[30px] text-muted-foreground hover:text-foreground")

/** An icon-only canvas control: square, ghost, with a tooltip naming it and its key. */
function ToolButton({ label, tip, keys, shortcut, icon: Icon, pressed, disabled, onClick }: {
  label: string
  tip?: string
  /** Key shown in the tooltip. */
  keys?: string
  /** aria-keyshortcuts value. */
  shortcut?: string
  icon: LucideIcon
  pressed?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={label} aria-pressed={pressed} disabled={disabled}
          aria-keyshortcuts={shortcut} onClick={onClick}
          className="size-[30px] text-muted-foreground hover:text-foreground disabled:opacity-35">
          <Icon aria-hidden />
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {tip ?? label}
        {keys ? <kbd className="ml-1 rounded-[4px] bg-background/15 px-1 font-sans text-[11px] leading-4">{keys}</kbd> : null}
      </TooltipContent>
    </Tooltip>
  )
}

/** The server stops counting at TOTAL_NODES_BOUND (2000): show that as "2000+". */
const TOTAL_BOUND = 2000
function formatTotal(total: number) {
  return total >= TOTAL_BOUND ? `${TOTAL_BOUND}+` : String(total)
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="border-b bg-ink-soft px-4 py-1.5 text-sm">
      {children}
    </p>
  )
}

const TIMEOUT_COPY = "This neighbourhood is too large to load in time — narrow the depth or filters."

function graphErrorCopy(error: unknown) {
  switch (classifyGraphError(error)) {
    case "traversal_timeout":
      return TIMEOUT_COPY
    case "node_archived":
      return "This entity is archived."
    case "not_found":
      return "This entity doesn't exist, or it isn't available to you."
    case "unknown_relationship_type":
      return "A relationship type in the filters no longer exists."
    default:
      return errorMessage(error)
  }
}

function GraphLoadError({
  workspaceId,
  focus,
  depth,
  error,
  retry,
}: {
  workspaceId: string
  focus: string
  depth: GraphDepth
  error: unknown
  retry: () => void
}) {
  const go = useGraphNavigate(workspaceId)
  if (isApiError(error, "unauthenticated")) return <RedirectingState />
  const kind = classifyGraphError(error)
  if (kind === "other") return <ErrorState error={error} onRetry={retry} />
  const title =
    kind === "traversal_timeout"
      ? "Too large to load"
      : kind === "node_archived"
        ? "This entity is archived"
        : kind === "not_found"
          ? "Not found"
          : "Filters need updating"
  return (
    <section role="alert" aria-labelledby="graph-error-title" className="mx-auto flex max-w-md flex-col items-start gap-3 px-6 py-16">
      <h1 id="graph-error-title" className="text-xl font-bold tracking-tight">
        {title}
      </h1>
      <p className="text-sm text-muted-foreground">
        {kind === "node_archived" ? "Archived entities aren't shown in the graph. Restore it from its entity page to explore its relationships." : graphErrorCopy(error)}
      </p>
      <div className="flex flex-wrap gap-2">
        {kind === "node_archived" ? (
          <Button asChild size="sm">
            <Link to="/w/$workspaceId/entities/$nodeId" params={{ workspaceId, nodeId: focus }}>
              Open entity page
            </Link>
          </Button>
        ) : null}
        {kind === "traversal_timeout" && depth === 2 ? (
          <Button size="sm" onClick={() => go({ focus, depth: 1 })}>
            Show depth 1
          </Button>
        ) : null}
        {kind === "traversal_timeout" ? (
          <Button size="sm" variant="outline" onClick={retry}>
            Try again
          </Button>
        ) : null}
      </div>
    </section>
  )
}

const noSubscription = () => () => {}
const findHeaderSlot = () => document.getElementById("topbar-tools")

const INSPECTOR_MIN = 280
const inspectorWidthKey = (withOctopilot: boolean) => `octopus.graph.inspector-width${withOctopilot ? ":with-octopilot" : ""}`
type InspectorSize = { width: number; max: number; resize: (width: number) => void }

/**
 * The inspector's width: about 25% of the workspace by default (300–440 px), or the width the user dragged
 * it to, remembered per layout (with or without Octopilot open). A view preference only, in this browser.
 */
function useInspectorWidth(rowWidth: number, withOctopilot: boolean): InspectorSize {
  const [saved, setSaved] = useState<Record<string, number>>(() => {
    const widths: Record<string, number> = {}
    try {
      for (const key of [inspectorWidthKey(false), inspectorWidthKey(true)]) {
        const value = Number(localStorage.getItem(key))
        if (value >= INSPECTOR_MIN) widths[key] = value
      }
    } catch {
      // No storage: the default share applies.
    }
    return widths
  })
  const key = inspectorWidthKey(withOctopilot)
  const max = rowWidth > 0 ? Math.max(INSPECTOR_MIN + 20, Math.floor(rowWidth * 0.6)) : 720
  const fallback = rowWidth > 0 ? Math.max(300, Math.min(440, Math.round(rowWidth * 0.25))) : 352
  const width = Math.min(saved[key] ?? fallback, max)
  const resize = (next: number) => {
    const chosen = Math.max(INSPECTOR_MIN, Math.min(max, Math.round(next)))
    setSaved((previous) => ({ ...previous, [key]: chosen }))
    try {
      localStorage.setItem(key, String(chosen))
    } catch {
      // The width still applies for this session.
    }
  }
  return { width, max, resize }
}

/** A drag and keyboard handle on a side panel's left edge (← wider, → narrower, Home / End). */
function PanelResizeHandle({ label, size }: { label: string; size: InspectorSize }) {
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null)
  return (
    <div role="separator" tabIndex={0} aria-label={label} title={`${label}: drag to make it wider or narrower`} aria-orientation="vertical"
      aria-valuemin={INSPECTOR_MIN} aria-valuemax={size.max} aria-valuenow={size.width}
      className="group absolute inset-y-0 left-0 z-10 hidden w-3 flex-none! -translate-x-1/2 cursor-col-resize touch-none items-center justify-center focus-visible:outline-none @min-[44rem]:flex"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: size.width }
      }}
      onPointerMove={(event) => {
        const start = drag.current
        if (start?.pointerId === event.pointerId) size.resize(start.startWidth + start.startX - event.clientX)
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointerId === event.pointerId) drag.current = null
      }}
      onKeyDown={(event) => {
        const step = 24
        if (event.key === "ArrowLeft") size.resize(size.width + step)
        else if (event.key === "ArrowRight") size.resize(size.width - step)
        else if (event.key === "Home") size.resize(INSPECTOR_MIN)
        else if (event.key === "End") size.resize(size.max)
        else return
        event.preventDefault()
        event.stopPropagation()
      }}>
      <span aria-hidden className="h-10 w-1 rounded-full bg-border transition-colors group-hover:bg-primary group-focus-visible:bg-primary group-active:bg-primary" />
    </div>
  )
}
