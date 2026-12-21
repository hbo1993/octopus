import { useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import { ChevronDown, Crosshair, Expand, Grid2x2, Hexagon, History, Info, LayoutGrid, Maximize2, Network, Layers, Route, Scan, Tag, Undo2 } from "lucide-react"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { type ReactNode, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react"

import { errorMessage, isApiError } from "@/api/problem"
import { toast } from "sonner"
import { useWorkspace } from "@/features/workspaces/api"
import type { MedpiccTag } from "@/features/opportunities/medpicc"
import { ErrorState, PageSkeleton, RedirectingState } from "@/components/states/States"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { useChannelMap } from "@/features/channels/api"
import { useGroupCategories } from "@/features/groups/api"
import { AiPanel } from "@/features/ai/AiPanel"
import { useAnswerEvidence, type AnswerEvidence } from "@/features/ai/answerEvidence"
import { OctopusAiIcon } from "@/features/ai/OctopusAiIcon"
import { useNodeTypes, useRelationshipTypes } from "@/features/ontology/api"
import { nodeQuery, useNodesById, useSetNodeArchived } from "@/features/entities/api"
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
  usePaths,
} from "./api"
import { FocusPicker } from "./FocusPicker"
import { GraphLegend } from "./GraphLegend"
import { EventCreateForm } from "./EventsSection"
import { GraphInspector } from "./GraphInspector"
import { KeyboardShortcuts } from "./KeyboardShortcuts"
import { GroupedGraph, type ColumnLayout, type LaneRef } from "./GroupedGraph"
import { laneOf } from "./lanes"
import { useMoveNode, type NodeMove } from "./moveNode"
import { GraphReplay } from "./GraphReplay"
import { GraphStart } from "./GraphStart"
import { NodeMenu } from "./NodeMenu"
import { PathDialog } from "./PathDialog"
import { PathPanel } from "./PathPanel"
import { RelationshipInspector } from "./RelationshipInspector"
import { NOT_FOUND_COPY, pathElementIds, pathPart, pathsAnnouncement } from "./paths"
import { collapsible, describeNode, eventGroups, filterView, incidentEdges, mergeView, relationshipColorFor, toCanvasElements, type GraphFilters, toggleSet, withEventDefault } from "./view"
import { pathParam, type GraphSearch } from "./viewState"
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
        search: { opportunity: opportunityId, ...search, ...(search.depth === 2 ? {} : { depth: undefined }), ...(search.path ? {} : { path: undefined }) },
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
  path,
  asOf,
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
  /** `[from, to]` from the URL `path` (parsed by viewState.ts). */
  path?: [string, string]
  asOf?: string
  citation?: string
  assistant?: true
  replayAt?: string
  replayItem?: string
  active?: boolean
}) {
  const go = useGraphNavigate(workspaceId, opportunityId)
  const [replayWorkspace, setReplayWorkspace] = useState<string>()
  const replay = !!replayAt || replayWorkspace === workspaceId
  const docked = useSyncExternalStore(subscribeToPanelLayout, panelIsDocked)
  const [filters, setFilters] = useState<GraphFilters>(() => ({ nodeTypes: new Set(), relationshipTypes: new Set() }))
  const [layoutChoice, setLayoutChoice] = useState<{ opportunityId?: string; layout?: ColumnLayout }>()
  // The group category "By group" shows (a view setting only); unset = the first category.
  const [groupCategoryId, setGroupCategoryId] = useState<string>()
  const columnLayout = layoutChoice && layoutChoice.opportunityId === opportunityId
    ? layoutChoice.layout : opportunityId ? "medpicc" : undefined
  const previousFocus = useRef<string | undefined>(undefined)
  const [panelPreference, setPanelPreference] = useState<boolean | null>(() => assistant ?? null)
  const showAi = panelPreference ?? docked
  const aiToggle = useRef<HTMLButtonElement>(null)
  const graphFocus = focus ?? opportunityId
  const viewKey = `${graphFocus ?? ""}:${depth}:${citation ?? ""}:${opportunityId ?? ""}`
  const evidenceContext = JSON.stringify([workspaceId, viewKey, path, asOf])
  const [evidenceView, setEvidenceView] = useState<{ context: string; answer: AnswerEvidence }>()
  const evidence = evidenceView?.context === evidenceContext ? evidenceView : undefined
  const [selection, setSelection] = useState<{ view: string; id?: string }>()
  const aiFocus = selection?.view === viewKey ? selection.id : graphFocus
  const start = useCallback((id: string, demo?: true) => {
    if (active) go({ focus: id, depth: demo ? 2 : 1 }, !demo)
  }, [active, go])

  function closeAi() {
    setPanelPreference(false)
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
    <div className="flex h-full min-h-0 flex-col">
      <header className="relative z-30 flex shrink-0 items-center gap-2 border-b bg-card px-3 py-2 sm:gap-4">
        <h1 className="sr-only text-base font-semibold sm:not-sr-only">Graph</h1>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" aria-label="About the graph" className="hidden shrink-0 rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:inline-flex">
              <Info className="size-4" aria-hidden />
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-xs">
            Each dot is a record (a person, company, project…) and each line a relationship between two of them. Pick a record to focus on it and its neighbours, or use Time travel to see the graph as it was on an earlier date.
          </TooltipContent>
        </Tooltip>
        {!replay ? <FocusPicker workspaceId={workspaceId} onPick={(id) => go({ focus: id, depth })} /> : null}
        {!replay && !graphFocus ? opportunityPicker() : null}
        {!replay ? <Button type="button" size="sm" variant="outline" className="shrink-0"
          onClick={() => setReplayWorkspace(workspaceId)}><History aria-hidden /> Time travel</Button> : null}
        <Button ref={aiToggle} type="button" size="sm" variant="outline" className="ml-auto shrink-0 gap-1.5 pl-1.5"
          aria-label="Ask Octopilot" aria-controls="octopus-ai" aria-expanded={showAi}
          onClick={() => {
            if (showAi) closeAi()
            else {
              setPanelPreference(true)
              window.requestAnimationFrame(() => document.getElementById("octopus-ai-title")?.focus())
            }
          }}>
          <OctopusAiIcon className="size-[1.375rem]" />
          <span>Ask Octopilot</span>
        </Button>
      </header>
      <div className="relative flex min-h-0 flex-1">
        {replay ? <div className="min-w-0 flex-1">
          <GraphReplay initialFilters={filters} initialLayout={columnLayout === "medpicc" || columnLayout === "power_interest" ? undefined : columnLayout} key={`${replayAt ?? ""}:${replayItem ?? ""}`} workspaceId={workspaceId}
            initialAt={replayAt} initialItem={replayItem} onExit={() => {
              setReplayWorkspace(undefined)
              if (replayAt) go({ focus, depth, path: path && pathParam(...path), asOf, citation, assistant }, true)
            }} />
        </div> : null}
        <div className={cn("@container min-w-0 flex-1 flex-col", replay ? "hidden" : "flex")}>
          {graphFocus ? (
            <GraphWorkspace key={viewKey} workspaceId={workspaceId} focus={graphFocus} depth={depth} path={path} asOf={asOf} opportunityId={opportunityId}
              citation={citation} answerEvidence={evidence?.answer} active={active && !replay} filters={filters} setFilters={setFilters} columnLayout={columnLayout}
              opportunityPicker={opportunityPicker} groupCategoryId={groupCategoryId} setGroupCategoryId={setGroupCategoryId}
              setColumnLayout={(layout) => setLayoutChoice({ opportunityId, layout })} onSelectForAi={(id) => setSelection({ view: viewKey, id })} />
          ) : (
            <GraphStart workspaceId={workspaceId} onStart={start} />
          )}
        </div>
        <AiPanel key={workspaceId} workspaceId={workspaceId} selection={aiFocus} open={showAi} onClose={closeAi}
          historical={replay} onAnswerEvidence={(answer) => { if (!replay) setEvidenceView({ context: evidenceContext, answer }) }} />
      </div>
    </div>
  )
}

/**
 * What the side panel shows: an entity or a relationship (one at a time). `focusToken` changes only when the user
 * explicitly opens a panel; the panel moves focus to its heading then, never when it merely follows the selection.
 */
type Inspecting = { kind: "node" | "relationship"; id: string; focusToken: number } | null

function GraphWorkspace({ workspaceId, focus, depth, path, asOf, citation, answerEvidence, active, filters, setFilters, columnLayout, setColumnLayout, onSelectForAi, opportunityId, opportunityPicker, groupCategoryId, setGroupCategoryId }: {
  workspaceId: string; focus: string; depth: GraphDepth; path?: [string, string]; asOf?: string; citation?: string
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
  const shownCategory = columnLayout === "group"
    ? groupCategories.find((category) => category.id === groupCategoryId) ?? groupCategories[0]
    : undefined
  const relationshipTypes = useRelationshipTypes(workspaceId, { includeArchived: true })
  const relationshipColor = useMemo(() => relationshipColorFor(relationshipTypes.data ?? []), [relationshipTypes.data])
  const medpiccOverview = !opportunityId && columnLayout === "medpicc"
  const [showAll, setShowAll, setShowAllLimit] = useShowAll(workspaceId)
  const base = useNeighbourhood(workspaceId, focus, depth, opportunityId, medpiccOverview || undefined, showAll ?? undefined)
  const pathKey = path ? `${pathParam(...path)}${asOf ? `:${asOf}` : ""}` : ""
  const paths = usePaths(workspaceId, path, asOf)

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
  const expansions = useExpansions(workspaceId, expanded)
  const expandedView = expanded.filter((_, index) => expansions[index]?.isSuccess).join(",")
  const neighbourhoods = [base, ...expansions]
  const dataKey = [pathKey, paths.dataUpdatedAt, ...neighbourhoods.map((q) => q.dataUpdatedAt)].join(",")
  const parts = useMemo(
    () => [
      // Path elements are offered first, so the visible-node cap never hides a path node (decision 7).
      ...(path ? [pathPart(paths.data)] : []),
      { data: base.data, mode: "all" as const },
      ...expansions.map((q) => ({ data: q.data, mode: "all" as const })),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dataKey tracks every query's data identity
    [dataKey],
  )
  // Include server relationships among nodes loaded from different neighbourhoods.
  const nodeIds = useMemo(() => [...mergeView(parts).nodes.keys()].sort(), [parts])
  const edgeSet = useGraphEdges(workspaceId, nodeIds)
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
  const view = useMemo(() => withoutTeamPowerInterest(filterView(fullView, filters, visibility), isTeam), [fullView, filters, visibility, isTeam])
  const menuNode = menuAction ? fullView.nodes.get(menuAction.ids[0]!) : undefined
  const menuOther = menuAction?.kind === "link" ? fullView.nodes.get(menuAction.ids[1]!) : undefined
  const setArchived = useSetNodeArchived(workspaceId)
  const workspace = useWorkspace(workspaceId)
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const move = useMoveNode(workspaceId)
  // Dragging a card to another column edits the record: editors only, and MEDPICC tags belong
  // to one opportunity, so that layout needs one selected.
  const canMove = canEdit && !asOf && (columnLayout === "group" || columnLayout === "power_interest" || (columnLayout === "medpicc" && Boolean(opportunityId)))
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
  // Path ends neither in view nor on a found path (nothing found, or an error): read their summaries so
  // the path panel and the live region still name them.
  const unnamedEnds = path && !base.isPending && !paths.isPending ? path.filter((id) => !view.nodes.has(id) && !paths.data?.nodes.some((n) => n.id === id)) : []
  const endSummaries = useNodesById(workspaceId, unnamedEnds, { enabled: unnamedEnds.length > 0 })
  const endNames = useMemo(() => new Map((endSummaries.data ?? []).map((n) => [n.id, n.display_name])), [endSummaries.data])
  const iconByTypeId = useMemo(() => new Map((nodeTypes.data ?? []).map((t) => [t.id, t.icon])), [nodeTypes.data])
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
    () => toCanvasElements(view, iconByTypeId, { collapseAssociations: collapseAssociations && !isolated, focusId: focus, relationshipColor, secondaryProperties, keepVisible: answerHighlights, powerInterest: powerInterestShown, channels, mergeEvents }),
    [view, iconByTypeId, collapseAssociations, isolated, focus, relationshipColor, secondaryProperties, answerHighlights, powerInterestShown, channels, mergeEvents],
  )
  // Offered only when the client would actually collapse something (both ends in view, not the focus).
  const columnElements = useMemo(() => columnLayout ? toCanvasElements(view, iconByTypeId, { collapseAssociations: false, relationshipColor, secondaryProperties, powerInterest: powerInterestShown, channels }) : elements,
    [columnLayout, view, iconByTypeId, elements, relationshipColor, secondaryProperties, powerInterestShown, channels])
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

  const [selection, setSelection] = useState<string[]>([focus])
  const [activeNodeId, setActiveNodeId] = useState(focus)
  const [activeEdgeId, setActiveEdgeId] = useState<string | null>(null)
  const [inspecting, setInspecting] = useState<Inspecting>(() =>
    citation ? { kind: "relationship", id: citation, focusToken: 0 } : null,
  )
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
  const [liveSource, setLiveSource] = useState<"expand" | "collapse" | "path" | null>(path ? "path" : null)
  /** Name of the entity whose expansion ⇧E removed (it may leave the view itself). */
  const [collapsedName, setCollapsedName] = useState("")
  const [pathFrom, setPathFrom] = useState<string | null>(null)
  /** "Show only this path": the index within the current path's result. */
  const [onlyPath, setOnlyPath] = useState<{ key: string; index: number | null }>({ key: "", index: null })
  const only = onlyPath.key === pathKey ? onlyPath.index : null
  const canvas = useRef<GraphCanvasHandle>(null)
  const canvasArea = useRef<HTMLDivElement>(null)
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
    syncVisibleSelection(filterView(fullView, next, visibility))
  }

  const fitVisibilityChange = () => {
    setFitGrouped(true)
    setVisibilityRevision((revision) => revision + 1)
  }

  const restrictNodes = (ids: string[], action: "isolate" | "hide") => {
    rememberView(action === "isolate" ? "node isolation" : "hiding nodes")
    if (action === "isolate") {
      setIsolated({ ids, expanded: [] })
      syncVisibleSelection(filterView(fullView, filters, { hidden, allowed: new Set(ids) }))
    } else {
      const next = new Set([...hidden, ...ids])
      setHidden(next)
      syncVisibleSelection(filterView(fullView, filters, { ...visibility, hidden: next }))
    }
    fitVisibilityChange()
  }

  const showAllNodes = () => {
    rememberView("showing all nodes")
    const next = new Set<string>()
    setIsolated(null)
    setHidden(next)
    syncVisibleSelection(filterView(fullView, filters))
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

  const showPath = (fromId: string, toId: string) => {
    setMessage("")
    setLiveSource("path")
    setPathFrom(null)
    // Path elements not in view are placed incrementally: existing nodes never move.
    setLayout((l) => ({ ...l, strategy: "incremental" }))
    go({ focus, depth, path: pathParam(fromId, toId) })
  }

  const clearPath = () => {
    setMessage("Path cleared")
    go({ focus, depth })
  }

  /** Clear path or Esc inside the path panel: the panel closes, so focus returns to the canvas (as for the inspectors). */
  const closePath = () => {
    clearPath()
    setCanvasRefocus((n) => n + 1)
  }

  // Two selected entities: search between them (first selected = from). Otherwise ask for the other end.
  const openPath = () => {
    if (selectedNodes.length >= 2) showPath(selectedNodes[0], selectedNodes[1])
    else if (target) setPathFrom(target)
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
      case "path":
        return openPath()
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
        // Esc with an empty selection removes the path (the canvas forwards it while a path is shown).
        if (selection.length === 0 && path) clearPath()
        else select([])
        return
    }
  }

  // Keyed by the path string: the parsed tuple is a new array on every render.
  const overlays = useMemo(() => {
    const highlight = answerHighlights.size ? [...answerHighlights] : undefined
    if (!pathKey) {
      const edge = citation && inspecting?.kind === "relationship" && inspecting.id === citation
        ? view.edges.get(citation) : undefined
      if (edge) return { paths: [[edge.source_id, edge.id, edge.target_id]], highlight }
      return highlight ? { highlight } : undefined
    }
    const found = paths.data?.paths ?? []
    if (found.length === 0) return { paths: [], highlight }
    const shown = only !== null && found[only] ? [found[only]] : found
    return { paths: shown.map(pathElementIds), dimOthers: true, highlight }
  }, [pathKey, paths.data, only, citation, inspecting, view.edges, answerHighlights])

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
  const pathFiltered = path && view !== fullView && overlays?.paths?.some((ids) =>
    ids.some((id) => (fullView.nodes.has(id) || fullView.edges.has(id)) && !view.nodes.has(id) && !view.edges.has(id)),
  )

  // Derived live-region text for expansions and paths (no state sync needed).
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
  if (!message && liveSource === "path" && path) {
    const name = (id: string) => paths.data?.nodes.find((n) => n.id === id)?.display_name ?? view.nodes.get(id)?.display_name ?? endNames.get(id) ?? "this entity"
    live = paths.isPending
      ? `Finding connections between ${name(path[0])} and ${name(path[1])}…`
      : paths.isError
        ? classifyGraphError(paths.error) === "not_found"
          ? NOT_FOUND_COPY
          : `Couldn't find connections between ${name(path[0])} and ${name(path[1])}`
        : pathsAnnouncement(paths.data, name(path[0]), name(path[1]))
  }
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
  const toolbarButton = "h-8 px-2 text-[13px] font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground aria-expanded:text-foreground"
  const toolbarDivider = <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />
  const viewRevision = visibilityRevision ? `${expandedView}:${visibilityRevision}` : expandedView
  const fitRevision = answerHighlights.size ? `${viewRevision}:${answerEvidence?.id}` : viewRevision
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-0.5 border-b bg-card px-3 py-1.5">
        <Button size="sm" variant="ghost" className={toolbarButton} disabled={!undoHistory.length}
          onClick={undoGraphChange} aria-keyshortcuts="Meta+Z Control+Z" title="Undo (⌘Z / Ctrl+Z)">
          <Undo2 aria-hidden /> Undo
        </Button>
        {toolbarDivider}
        <div role="group" aria-label="Depth" className="mx-1 flex rounded-full bg-muted/60 p-0.5">
          {([1, 2] as const).map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={depth === d}
              onClick={() => d !== depth && go({ focus, depth: d, path: path && pathParam(...path), asOf })}
              className={cn(
                "h-7 rounded-full px-3 text-xs font-semibold focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                depth === d ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
            >
              Depth {d}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Whole graph" className="flex items-center gap-0.5">
          <Button size="sm" variant="ghost" aria-pressed={showAll !== null}
            className={cn(toolbarButton, showAll !== null && "bg-muted text-foreground")}
            title="Show the whole graph instead of the focus's neighbours"
            onClick={() => {
              rememberView(showAll !== null ? "showing the neighbourhood" : "showing the whole graph")
              setShowAll(showAll === null)
            }}>
            <Network aria-hidden /> Whole graph
          </Button>
          {showAll !== null ? (
            <select aria-label="Most nodes to show" value={showAll}
              className="h-7 rounded-md border border-input bg-transparent px-1 text-xs text-muted-foreground"
              onChange={(event) => {
                rememberView("changing how many nodes to show")
                setShowAllLimit(Number(event.target.value) as ShowAllLimit)
              }}>
              {SHOW_ALL_LIMITS.map((limit) => <option key={limit} value={limit}>Max {limit}</option>)}
            </select>
          ) : null}
        </div>
        <Button size="sm" variant="ghost" className={toolbarButton} disabled={!actionTargets.length} onClick={() => expandNodes(actionTargets)} aria-keyshortcuts="E">
          <Expand aria-hidden /> Expand
        </Button>
        <Button size="sm" variant="ghost" className={toolbarButton} disabled={!actionTargets.length} onClick={() => restrictNodes(actionTargets, "isolate")}>
          <Scan aria-hidden /> Isolate
        </Button>
        {isolated || hidden.size ? (
          <Button size="sm" variant="ghost" className={toolbarButton} onClick={showAllNodes}>Show all nodes</Button>
        ) : null}
        <Button size="sm" variant="ghost" className={toolbarButton} disabled={!target} onClick={() => target && refocus(target)} aria-keyshortcuts="F">
          <Crosshair aria-hidden /> Focus
        </Button>
        <Button size="sm" variant="ghost" className={toolbarButton} disabled={!target} onClick={openPath} aria-keyshortcuts="P">
          <Route aria-hidden /> Path
        </Button>
        {toolbarDivider}
        <div role="group" aria-label="Graph layout and opportunity view" className="flex min-w-0 items-center gap-0.5">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="ghost" className={toolbarButton}
                aria-label={`Graph layout: ${layoutLabel}`}>
                <LayoutGrid aria-hidden />
                {layoutLabel}
                <ChevronDown aria-hidden className="size-3" />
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
        {toolbarDivider}
        {columnLayout ? (
          <Button size="sm" variant="ghost" className={toolbarButton} onClick={() => setFitGrouped(!fitGrouped)}>
            <Maximize2 aria-hidden /> {fitGrouped ? "Actual size" : "Fit"}
          </Button>
        ) : <>
        <Button size="sm" variant="ghost" className={toolbarButton} onClick={() => canvas.current?.fit()} aria-keyshortcuts="0">
          <Maximize2 aria-hidden /> Fit
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className={toolbarButton}
          onClick={() => {
            if (view.nodes.size && Object.keys(positions).length) remember({ kind: "positions", label: "re-layout", positions })
            setLayout((l) => ({ strategy: "organic", runToken: (l.runToken ?? 0) + 1, seed: l.seed }))
          }}
        >
          <LayoutGrid aria-hidden /> Re-layout
        </Button>
        </>}
        {!columnLayout && hasAssociations ? (
          <Button
            size="sm"
            variant="ghost"
            className={toolbarButton}
            aria-pressed={collapseAssociations}
            onClick={() => {
              rememberView("changing association display")
              setCollapseAssociations((on) => !on)
            }}
          >
            <Hexagon aria-hidden /> Collapse associations
          </Button>
        ) : null}
        {!columnLayout && hasEventGroups ? (
          <Button
            size="sm"
            variant="ghost"
            className={toolbarButton}
            aria-pressed={mergeEvents}
            title={mergeEvents ? "Show each event on its own" : "Merge events between the same people with the same channel"}
            onClick={() => setMergeEvents(!mergeEvents)}
          >
            <Layers aria-hidden /> Merge events
          </Button>
        ) : null}
        {!columnLayout ? (
          <Button
            size="sm"
            variant="ghost"
            className={toolbarButton}
            aria-pressed={edgeLabelsShown}
            title={edgeLabelsShown ? "Show relationship names only on hover" : "Show every relationship's name"}
            onClick={() => setEdgeLabelsShown(!edgeLabelsShown)}
          >
            <Tag aria-hidden /> Edge labels
          </Button>
        ) : null}
        {powerInterestEnabled ? (
          <Button
            size="sm"
            variant="ghost"
            className={toolbarButton}
            aria-pressed={powerInterestShown}
            title={powerInterestShown ? "Hide power / interest badges" : "Show power / interest badges"}
            onClick={() => setPowerInterestShown(!powerInterestShown)}
          >
            <Grid2x2 aria-hidden /> Power / interest
          </Button>
        ) : null}
      </div>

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

      <GraphLegend nodes={legend} relationships={relLegend} icons={iconByTypeId} filters={filters} onChange={applyFilters}
        eventTypeIds={eventTypeIdSet}
        lanes={laneEntries} hiddenLanes={hiddenLanes} onToggleLane={toggleLane}
        onShowAllLanes={() => columnLayout && setHiddenLanesByLayout((previous) => ({ ...previous, [columnLayout]: new Set<string>() }))}>
        {!columnLayout && anyCollapsed ? <span>⬡ association drawn as an edge</span> : null}
        {powerInterestShown && [...view.nodes.values()].some((n) => n.power_interest) ? (
          <span role="group" aria-label="Power / interest badges" className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            {POWER_INTEREST.map((entry) => (
              <PowerInterestBadge key={entry.key} value={entry.key} className="inline-flex items-center gap-1" />
            ))}
          </span>
        ) : null}
        {pathFiltered ? <span>Filters hide part of the highlighted path.</span> :
          path ? <span>Highlighted: path; others dimmed</span> : null}
        {!columnLayout ? (
          <span className="hidden sm:inline">
            <KeyboardShortcuts />
          </span>
        ) : null}
      </GraphLegend>

      {opportunityId && base.data && Object.keys(base.data.medpicc ?? {}).length === 0 ? (
        <p className="border-b px-3 py-2 text-xs text-muted-foreground">
          Find an entity with Search entities, then open its card to add MEDPICC tags for this opportunity.
        </p>
      ) : null}

      <div className="relative flex min-h-0 flex-1">
        <div ref={canvasArea} className="relative flex min-w-0 flex-1 flex-col">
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
            className="bg-background"
            elements={elements}
            positions={positions}
            layout={{ ...layout, fitRevision }}
            selection={selection}
            activeId={activeEdgeId ?? activeNodeId}
            overlays={overlays}
            interaction={{ connect: false, dragPin: true, openOnTap: true }}
            edgeLabels={edgeLabelsShown}
            on={{
              select,
              nodeMenu: openNodeMenu,
              activate: (id) => openInspector(view.nodes.has(id) ? "node" : "relationship", id),
              connectRequest: () => {},
              positionsChanged: (delta) => setPositions((prev) => ({ ...prev, ...delta })),
              nodesMoved: (delta) => {
                if (!Object.entries(delta).some(([id, current]) => {
                  const previous = positions[id]
                  return !previous || previous.x !== current.x || previous.y !== current.y || previous.pinned !== current.pinned
                })) return
                remember({ kind: "positions", label: "moving nodes", positions })
                setPositions((previous) => ({ ...previous, ...delta }))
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
            <p className="pointer-events-none absolute inset-x-0 top-4 mx-auto w-fit rounded-full border bg-card px-4 py-1.5 text-sm text-muted-foreground">
              {hidden.size || isolated ? "No nodes are visible." : "No entities match the current filters."}
            </p>
          ) : view.edges.size === 0 && !isolated && !columnLayout ? (
            <p className="pointer-events-none absolute inset-x-0 top-4 mx-auto w-fit rounded-full border bg-card px-4 py-1.5 text-sm text-muted-foreground">
              {fullView.edges.size ? "No relationships match the current filters." : `No relationships recorded for ${focusName} yet.`}
            </p>
          ) : null}
          {answerEvidence && answerHighlights.size ? (
            <div key={answerEvidence.id} aria-hidden="true" data-ai-graph-frame
              className="ai-graph-frame pointer-events-none absolute inset-0 z-[1]" />
          ) : null}
        </div>

        {path || inspecting ? (
          <div className="absolute inset-y-0 right-0 z-10 flex w-full max-w-[var(--octopilot-width,22rem)] flex-col border-l bg-card shadow-md @min-[54rem]:static @min-[54rem]:shrink-0 @min-[54rem]:shadow-none [&>*]:min-h-0 [&>*]:flex-1">
            {path ? (
              <PathPanel
                paths={{ from: path[0], to: path[1], data: paths.data }}
                view={view}
                endNames={endNames}
                only={only}
                onOnly={(index) => setOnlyPath({ key: pathKey, index })}
                onClear={closePath}
                error={paths.isError ? paths.error : null}
              />
            ) : null}

            {inspecting?.kind === "relationship" ? (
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
            {inspecting?.kind === "node" && view.nodes.has(inspecting.id) ? (
              <GraphInspector
                workspaceId={workspaceId}
                view={view}
                nodeId={inspecting.id}
                eventGroup={mergeEvents ? eventGroupList.find((ids) => ids.includes(inspecting.id)) : undefined}
                onStep={(id) => openInspector("node", id)}
                opportunityId={opportunityId !== inspecting.id ? opportunityId : undefined}
                focusToken={inspecting.focusToken}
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
          {...(canEdit && !asOf && nodeMenu.ids.length > 0 && nodeMenu.ids.every((id) => view.nodes.has(id)) ? {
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

      {pathFrom && view.nodes.has(pathFrom) ? (
        <PathDialog
          workspaceId={workspaceId}
          from={view.nodes.get(pathFrom)!}
          onPick={(toId) => showPath(pathFrom, toId)}
          onClose={() => setPathFrom(null)}
        />
      ) : null}

    </div>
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
