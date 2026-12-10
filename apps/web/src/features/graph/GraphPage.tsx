import { useQueryClient } from "@tanstack/react-query"
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router"
import { Crosshair, Expand, Hexagon, LayoutGrid, List, Maximize2, MessageSquare, Plus, Route, Spline } from "lucide-react"
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react"

import { errorMessage, isApiError } from "@/api/problem"
import { ErrorState, PageSkeleton, RedirectingState } from "@/components/states/States"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { useNodeTypes, useRelationshipTypes } from "@/features/ontology/api"
import { ConnectDialog, type ConnectEndpoint } from "@/features/relationships/ConnectDialog"
import { relationshipChoices } from "@/features/relationships/relationshipChoices"
import type { Relationship } from "@/features/relationships/api"
import { periodEnd, todayIso } from "@/features/relationships/validity"
import { useNodesById } from "@/features/entities/api"
import { formatDateValue } from "@/features/entities/dates"
import { TypeChip } from "@/features/relationships/TypeChip"
import { useWorkspace } from "@/features/workspaces/api"
import { GraphCanvas, type GraphCanvasHandle, type KeyCommand } from "@/graph/GraphCanvas"
import { clearOtherWorkspacePositions, loadPositions, savePositions, type Positions } from "@/graph/positions"
import { seedFromString } from "@/graph/seed"
import type { GraphLayout } from "@/graph/types"
import { cn } from "@/lib/utils"

import { AccessibleList } from "./AccessibleList"
import {
  classifyGraphError,
  graphKeys,
  recentFocus,
  useExpansions,
  useGraphEdges,
  useNeighbourhood,
  usePaths,
  type NeighbourhoodEdge,
  type NeighbourhoodNode,
} from "./api"
import { FocusPicker } from "./FocusPicker"
import { GraphInspector } from "./GraphInspector"
import { PathDialog } from "./PathDialog"
import { PathPanel } from "./PathPanel"
import { RelationshipInspector } from "./RelationshipInspector"
import { NOT_FOUND_COPY, pathElementIds, pathPart, pathsAnnouncement } from "./paths"
import { collapsible, describeNode, incidentEdges, mergeView, toCanvasElements, type ViewExtras } from "./view"
import { parsePath, pathParam, type GraphSearch } from "./viewState"

export type GraphDepth = 1 | 2

const graphRouteApi = getRouteApi("/w/$workspaceId/graph")

/** Route entry (lazy chunk): reads typed params/search and renders the page. */
export function GraphRouteComponent() {
  const { workspaceId } = graphRouteApi.useParams()
  const { focus, depth, path, asOf, citation } = graphRouteApi.useSearch()
  return <GraphPage workspaceId={workspaceId} focus={focus} depth={depth ?? 1} path={parsePath(path)} asOf={asOf} citation={citation} />
}

/** Every view change navigates with the route's search object (viewState.ts), like a later AI action would. */
function useGraphNavigate(workspaceId: string) {
  const navigate = useNavigate()
  return useCallback(
    (search: GraphSearch) =>
      void navigate({
        to: "/w/$workspaceId/graph",
        params: { workspaceId },
        search: { ...search, ...(search.depth === 2 ? {} : { depth: undefined }), ...(search.path ? {} : { path: undefined }) },
      }),
    [navigate, workspaceId],
  )
}

export function GraphPage({
  workspaceId,
  focus,
  depth,
  path,
  asOf,
  citation,
}: {
  workspaceId: string
  focus?: string
  depth: GraphDepth
  /** `[from, to]` from the URL `path` (parsed by viewState.ts). */
  path?: [string, string]
  asOf?: string
  citation?: string
}) {
  const go = useGraphNavigate(workspaceId)
  // Layout and recents belong to one workspace: drop other workspaces' session entries on entry/switch.
  useEffect(() => {
    clearOtherWorkspacePositions(workspaceId)
    recentFocus.clearOthers(workspaceId)
  }, [workspaceId])

  if (!focus) return <FocusPicker workspaceId={workspaceId} onPick={(id) => go({ focus: id })} />
  return <GraphWorkspace key={`${focus}:${depth}:${citation ?? ""}`} workspaceId={workspaceId}
    focus={focus} depth={depth} path={path} asOf={asOf} citation={citation} />
}

function toEndpoint(n: NeighbourhoodNode): ConnectEndpoint {
  return { id: n.id, display_name: n.display_name, type: { id: n.type.id, label: n.type.label } }
}

function edgeFromRelationship(rel: Relationship): NeighbourhoodEdge {
  return {
    id: rel.id,
    type_key: rel.type.key,
    source_id: rel.source.id,
    target_id: rel.target.id,
    label: rel.label_from_source,
    inverse_label: rel.label_from_target,
    is_symmetric: rel.type.is_symmetric,
  }
}

function nodeFromEndpoint(
  end: Relationship["source"],
  depth: number,
  types: { id: string; key: string; label: string; color: string | null }[] | undefined,
): NeighbourhoodNode {
  const type = types?.find((t) => t.key === end.type_key)
  return {
    id: end.id,
    display_name: end.display_name,
    type: type ? { id: type.id, key: type.key, label: type.label, color: type.color } : { id: end.type_key, key: end.type_key, label: end.type_key, color: null },
    is_draft: false,
    depth,
    expandable: true,
  }
}

const VIEWER_CONNECT_REASON = "Viewers can't add relationships"
const ENDED_COPY = "Relationship ended. The graph shows current relationships only."
const DELETED_COPY = "Relationship deleted."

/** Same-day (or future) end: the server still shows it today ("ended" = a known end before today, UTC). */
function endsLaterCopy(validTo: { date: string; precision: string }) {
  return `Relationship ends on ${formatDateValue(periodEnd(validTo.date, validTo.precision), "day")}. It stays on the graph until that day has passed.`
}

/**
 * What the side panel shows: an entity or a relationship (one at a time). `focusToken` changes only when the user
 * explicitly opens a panel; the panel moves focus to its heading then, never when it merely follows the selection.
 */
type Inspecting = { kind: "node" | "relationship"; id: string; focusToken: number } | null

function GraphWorkspace({ workspaceId, focus, depth, path, asOf, citation }: {
  workspaceId: string; focus: string; depth: GraphDepth; path?: [string, string]; asOf?: string; citation?: string
}) {
  const go = useGraphNavigate(workspaceId)
  const queryClient = useQueryClient()
  const workspace = useWorkspace(workspaceId)
  const canEdit = workspace.data?.role === "editor" || workspace.data?.role === "admin"
  const viewerLoaded = workspace.data !== undefined && !canEdit
  const relTypes = useRelationshipTypes(workspaceId)
  const nodeTypes = useNodeTypes(workspaceId, { includeArchived: true })
  const base = useNeighbourhood(workspaceId, focus, depth)
  const pathKey = path ? `${pathParam(...path)}${asOf ? `:${asOf}` : ""}` : ""
  const paths = usePaths(workspaceId, path, asOf)

  const [expanded, setExpanded] = useState<string[]>([])
  const expansions = useExpansions(workspaceId, expanded)
  /** Entities connected from the graph that were outside the view: kept in view (node only). */
  const [included, setIncluded] = useState<string[]>([])
  const inclusions = useExpansions(workspaceId, included)
  /** Optimistic edges/nodes from connects; shown only until every graph query has refetched since. */
  const [optimistic, setOptimistic] = useState<(ViewExtras & { addedAt: number })[]>([])
  const neighbourhoods = [base, ...expansions, ...inclusions]
  const dataKey = [pathKey, paths.dataUpdatedAt, ...neighbourhoods.map((q) => q.dataUpdatedAt)].join(",")
  const parts = useMemo(
    () => [
      // Path elements are offered first, so the visible-node cap never hides a path node (decision 7).
      ...(path ? [pathPart(paths.data)] : []),
      { data: base.data, mode: "all" as const },
      ...expansions.map((q) => ({ data: q.data, mode: "all" as const })),
      ...inclusions.map((q) => ({ data: q.data, mode: "self" as const })),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dataKey tracks every query's data identity
    [dataKey],
  )
  // Nodes first (parts + optimistic nodes), then the server's edge set among exactly those nodes.
  const optimisticNodes = useMemo(() => optimistic.flatMap((o) => o.nodes), [optimistic])
  const nodeIds = useMemo(
    () => [...mergeView(parts, { nodes: optimisticNodes, edges: [] }).nodes.keys()].sort(),
    [parts, optimisticNodes],
  )
  const edgeSet = useGraphEdges(workspaceId, nodeIds)
  // Optimistic entries stay until every graph query (including the edge set) has refreshed since.
  const edgeSetUpdated = edgeSet.isPlaceholderData ? 0 : Math.max(edgeSet.dataUpdatedAt, edgeSet.errorUpdatedAt)
  const oldestUpdate = Math.min(...neighbourhoods.map((q) => q.dataUpdatedAt), edgeSetUpdated)
  const isPendingRefresh = (o: { addedAt: number }) => oldestUpdate < o.addedAt
  const view = useMemo(
    () => {
      const live = optimistic.filter(isPendingRefresh)
      // Until the edge set for the current nodes arrives, keep the parts' edges plus the previous set.
      const edges =
        edgeSet.data && !edgeSet.isPlaceholderData
          ? edgeSet.data.edges
          : [...parts.flatMap((p) => p.data?.edges ?? []), ...(edgeSet.data?.edges ?? [])]
      return mergeView(parts, { nodes: live.flatMap((o) => o.nodes), edges: live.flatMap((o) => o.edges) }, { edges })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- oldestUpdate drives which optimistic entries are live
    [parts, optimistic, edgeSet.data, edgeSet.isPlaceholderData, oldestUpdate],
  )
  // Path ends neither in view nor on a found path (nothing found, or an error): read their summaries so
  // the path panel and the live region still name them.
  const unnamedEnds = path && !base.isPending && !paths.isPending ? path.filter((id) => !view.nodes.has(id) && !paths.data?.nodes.some((n) => n.id === id)) : []
  const endSummaries = useNodesById(workspaceId, unnamedEnds, { enabled: unnamedEnds.length > 0 })
  const endNames = useMemo(() => new Map((endSummaries.data ?? []).map((n) => [n.id, n.display_name])), [endSummaries.data])
  const iconByTypeId = useMemo(() => new Map((nodeTypes.data ?? []).map((t) => [t.id, t.icon])), [nodeTypes.data])
  // Associations draw as one edge by default (UI_DESIGN §3b); the toolbar toggle expands them.
  const [collapseAssociations, setCollapseAssociations] = useState(!citation)
  const elements = useMemo(
    () => toCanvasElements(view, iconByTypeId, { collapseAssociations, focusId: focus }),
    [view, iconByTypeId, collapseAssociations, focus],
  )
  // Offered only when the client would actually collapse something (both ends in view, not the focus).
  const hasAssociations = useMemo(() => collapsible(view, focus).size > 0, [view, focus])

  const [positions, setPositions] = useState<Positions>(() => loadPositions(workspaceId, focus))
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
  const [listOpen, setListOpen] = useState(false)
  const [connectMode, setConnectMode] = useState(false)
  const [connecting, setConnecting] = useState<{ from: ConnectEndpoint; to?: ConnectEndpoint } | null>(null)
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
  const [expandTarget, setExpandTarget] = useState<string | null>(null)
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
  const viewerReasonId = useId()

  useEffect(() => {
    if (base.isSuccess) recentFocus.push(workspaceId, focus)
  }, [base.isSuccess, workspaceId, focus])

  // ⌥L toggles the accessible list anywhere on the page (not while typing).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.metaKey || event.ctrlKey || event.code !== "KeyL") return
      const el = event.target
      if (el instanceof Element && el.closest("input, textarea, select, [contenteditable='true']")) return
      event.preventDefault()
      setListOpen((open) => !open)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const nodeName = (id: string) => view.nodes.get(id)?.display_name ?? "this entity"
  const selectedNodes = selection.filter((id) => view.nodes.has(id))
  const target = selectedNodes[selectedNodes.length - 1] ?? (view.nodes.has(activeNodeId) ? activeNodeId : focus)

  /** Back to the canvas when a panel closes (focus would otherwise fall to the page). */
  const returnToCanvas = () => {
    const widget = canvasArea.current?.querySelector<HTMLElement>("[role='application']")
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

  const closeInspector = (outcome?: string) => {
    setInspecting(null)
    if (outcome) setMessage(outcome)
    setCanvasRefocus((n) => n + 1)
  }

  const focusTokens = useRef(0)
  /** An explicit open (click, Enter, Details): the panel takes focus. */
  const openInspector = (kind: "node" | "relationship", id: string) => setInspecting({ kind, id, focusToken: ++focusTokens.current })

  const onEnded = (validTo: { date: string; precision: string }) => {
    // Still current today: keep the panel open (it refreshes through the dialog's invalidation) and say so.
    if (periodEnd(validTo.date, validTo.precision) >= todayIso()) setMessage(endsLaterCopy(validTo))
    else closeInspector(ENDED_COPY)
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
    if (last) {
      setActiveNodeId(last)
      setMessage(describeNode(view, last, true))
      // An open node panel follows the selection without taking focus; a relationship panel stays as it is.
      if (inspecting?.kind === "node" && inspecting.id !== last) setInspecting({ ...inspecting, id: last })
    } else if (ids.length === 0) {
      setMessage("Selection cleared")
    }
  }

  const expand = (id: string) => {
    setExpandTarget(id)
    if ((id === focus && depth === 1) || expanded.includes(id)) {
      setMessage(`${nodeName(id)}: neighbours already shown`)
      return
    }
    setMessage("")
    setLiveSource("expand")
    setExpanded((prev) => [...prev, id])
    setLayout((l) => ({ ...l, strategy: "incremental" }))
  }

  // ⇧E: drop this entity's expansion. Nodes only it brought leave; every other node keeps its position.
  const collapse = (id: string) => {
    if (!expanded.includes(id)) {
      setMessage(`${nodeName(id)} has no expansion to collapse`)
      return
    }
    setCollapsedName(nodeName(id))
    setMessage("")
    setLiveSource("collapse")
    setExpanded((prev) => prev.filter((x) => x !== id))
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
    else setPathFrom(target)
  }

  const refocus = (id: string) => {
    if (id === focus) {
      canvas.current?.center(id)
      return
    }
    go({ focus: id, depth })
  }

  const openConnect = (fromId: string, toId?: string) => {
    if (!canEdit) {
      setMessage(VIEWER_CONNECT_REASON)
      return
    }
    const from = view.nodes.get(fromId)
    if (!from) return
    const to = toId ? view.nodes.get(toId) : undefined
    setConnecting({ from: toEndpoint(from), ...(to ? { to: toEndpoint(to) } : {}) })
  }

  const onCreated = (rel: Relationship) => {
    // Add in place now; refresh in the background. Positions are untouched, so no re-layout:
    // an endpoint outside the view is added and placed incrementally next to its connected node.
    const addedAt = Date.now()
    const newNodes: NeighbourhoodNode[] = []
    for (const [end, other] of [
      [rel.source, rel.target],
      [rel.target, rel.source],
    ] as const) {
      const anchor = view.nodes.get(other.id)
      if (!view.nodes.has(end.id) && anchor) newNodes.push(nodeFromEndpoint(end, anchor.depth + 1, nodeTypes.data))
    }
    setOptimistic((prev) => [...prev.filter(isPendingRefresh), { nodes: newNodes, edges: [edgeFromRelationship(rel)], addedAt }])
    if (newNodes.length) {
      setIncluded((prev) => [...new Set([...prev, ...newNodes.map((n) => n.id)])])
      setLayout((l) => ({ ...l, strategy: "incremental" }))
    }
    void queryClient.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })
    setMessage(
      `Relationship recorded: ${rel.source.display_name} ${rel.label_from_source} ${rel.target.display_name}` +
        (newNodes.length ? `. Added ${newNodes.map((n) => n.display_name).join(", ")} to the view.` : ""),
    )
  }

  const onKeyCommand = (command: KeyCommand) => {
    switch (command) {
      case "expand":
        return expand(target)
      case "focus":
        return refocus(target)
      case "path":
        return openPath()
      case "collapse":
        return collapse(target)
      case "connect":
        return openConnect(selectedNodes.length >= 2 ? selectedNodes[0] : target, selectedNodes.length >= 2 ? selectedNodes[1] : undefined)
      case "open": {
        if (activeEdgeId) {
          const edge = view.edges.get(activeEdgeId)
          if (edge) select([edge.source_id === activeNodeId ? edge.target_id : edge.source_id])
          return
        }
        openInspector("node", activeNodeId)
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
        const next = selection.includes(activeNodeId) ? selection.filter((id) => id !== activeNodeId) : [...selection, activeNodeId]
        setSelection(next)
        setMessage(describeNode(view, activeNodeId, next.includes(activeNodeId)))
        return
      }
      case "clear":
        // Esc with an empty selection removes the path (the canvas forwards it while a path is shown).
        if (selection.length === 0 && path) clearPath()
        else select([])
        return
    }
  }

  const canConnect = useCallback(
    (sourceId: string, targetId: string) => {
      const s = view.nodes.get(sourceId)
      const t = view.nodes.get(targetId)
      if (!s || !t) return false
      return relationshipChoices({ nodeTypeId: s.type.id, id: s.id }, { nodeTypeId: t.type.id, id: t.id }, relTypes.data ?? []).length > 0
    },
    [view, relTypes.data],
  )

  // Keyed by the path string: the parsed tuple is a new array on every render.
  const overlays = useMemo(() => {
    if (!pathKey) {
      const edge = citation && inspecting?.kind === "relationship" && inspecting.id === citation
        ? view.edges.get(citation) : undefined
      return edge ? { paths: [[edge.source_id, edge.id, edge.target_id]] } : undefined
    }
    const found = paths.data?.paths ?? []
    if (found.length === 0) return { paths: [] }
    const shown = only !== null && found[only] ? [found[only]] : found
    return { paths: shown.map(pathElementIds), dimOthers: true }
  }, [pathKey, paths.data, only, citation, inspecting, view.edges])

  if (base.isPending) return <PageSkeleton />
  if (base.isError) return <GraphLoadError workspaceId={workspaceId} focus={focus} depth={depth} error={base.error} retry={() => void base.refetch()} />

  const focusNode = view.nodes.get(focus)
  const focusName = focusNode?.display_name ?? "Entity"
  const legend = [...new Map([...view.nodes.values()].map((n) => [n.type.id, n.type])).values()].sort((a, b) => a.label.localeCompare(b.label))
  // Relationship types drawn (participant edges of a collapsed association are drawn as the association instead).
  const drawnEdges = new Set(elements.edges.map((e) => e.id))
  const relLegend = [
    ...new Map([...view.edges.values()].filter((e) => drawnEdges.has(e.id)).map((e) => [e.type_key, { key: e.type_key, label: e.label, symmetric: e.is_symmetric }])).values(),
  ].sort((a, b) => a.label.localeCompare(b.label))
  const anyCollapsed = elements.nodes.some((n) => n.association)

  // Derived live-region text for expansions and paths (no state sync needed).
  let live = message
  const expandIndex = expandTarget ? expanded.indexOf(expandTarget) : -1
  const expandQuery = expandIndex >= 0 ? expansions[expandIndex] : undefined
  if (!message && liveSource === "expand" && expandTarget && expandQuery) {
    live = expandQuery.isPending
      ? `Loading neighbours of ${nodeName(expandTarget)}…`
      : expandQuery.isError
        ? `Couldn't expand ${nodeName(expandTarget)}`
        : `Expanded ${nodeName(expandTarget)}. ${view.nodes.size} entities in view.`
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
  const isolated = view.edges.size === 0
  // One truncation notice at most: the focus neighbourhood, else the merged-view cap, else an expansion.
  const truncation = base.data.truncated
    ? { shown: base.data.nodes.length, total: formatTotal(base.data.total_nodes), around: null }
    : view.capped
      ? { shown: view.nodes.size, total: formatTotal(view.total), around: null }
      : truncatedExpansions[0]
        ? { shown: truncatedExpansions[0].shown, total: formatTotal(truncatedExpansions[0].total), around: nodeName(truncatedExpansions[0].id) }
        : null

  const toolbarButton = "h-8"
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b bg-card px-4 py-2">
        <h1 className="mr-2 flex min-w-0 items-center gap-2 text-base font-bold">
          <span className="eyebrow text-fg-faint">Graph</span>
          <span className="truncate">{focusName}</span>
        </h1>
        {workspace.data?.data_flag === "synthetic" ? (
          <Button size="sm" variant="outline" className={toolbarButton} asChild>
            <Link to="/w/$workspaceId/ai" params={{ workspaceId }} search={{ focus: target }}>
              <MessageSquare aria-hidden /> Ask Octopus AI
            </Link>
          </Button>
        ) : null}
        <div role="group" aria-label="Depth" className="flex rounded-full border p-0.5">
          {([1, 2] as const).map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={depth === d}
              onClick={() => d !== depth && go({ focus, depth: d, ...(pathKey ? { path: pathKey } : {}) })}
              className={cn(
                "h-7 rounded-full px-3 text-xs font-semibold focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                depth === d ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted",
              )}
            >
              Depth {d}
            </button>
          ))}
        </div>
        <Button size="sm" variant="outline" className={toolbarButton} onClick={() => expand(target)} aria-keyshortcuts="E">
          <Expand aria-hidden /> Expand
        </Button>
        <Button size="sm" variant="outline" className={toolbarButton} onClick={() => refocus(target)} aria-keyshortcuts="F">
          <Crosshair aria-hidden /> Focus
        </Button>
        <Button size="sm" variant={path ? "default" : "outline"} className={toolbarButton} onClick={openPath} aria-keyshortcuts="P">
          <Route aria-hidden /> Path
        </Button>
        <Button size="sm" variant="outline" className={toolbarButton} onClick={() => canvas.current?.fit()} aria-keyshortcuts="0">
          <Maximize2 aria-hidden /> Fit
        </Button>
        <Button
          size="sm"
          variant="outline"
          className={toolbarButton}
          onClick={() => setLayout((l) => ({ strategy: "organic", runToken: (l.runToken ?? 0) + 1, seed: l.seed }))}
        >
          <LayoutGrid aria-hidden /> Re-layout
        </Button>
        {hasAssociations ? (
          <Button
            size="sm"
            variant={collapseAssociations ? "default" : "outline"}
            className={toolbarButton}
            aria-pressed={collapseAssociations}
            onClick={() => setCollapseAssociations((on) => !on)}
          >
            <Hexagon aria-hidden /> Collapse associations
          </Button>
        ) : null}
        {canEdit ? (
          <>
            <Button
              size="sm"
              variant="outline"
              className={toolbarButton}
              aria-keyshortcuts="C"
              onClick={() =>
                openConnect(selectedNodes.length >= 2 ? selectedNodes[0] : target, selectedNodes.length >= 2 ? selectedNodes[1] : undefined)
              }
            >
              <Plus aria-hidden /> Connect…
            </Button>
            <Button
              size="sm"
              variant={connectMode ? "default" : "outline"}
              className={toolbarButton}
              aria-pressed={connectMode}
              onClick={() => setConnectMode((on) => !on)}
            >
              <Spline aria-hidden /> Drag to connect
            </Button>
          </>
        ) : viewerLoaded ? (
          <>
            {/* aria-disabled keeps it focusable so the reason is discoverable (UI_DESIGN §3b viewer state). */}
            <Button
              size="sm"
              variant="outline"
              className={cn(toolbarButton, "cursor-not-allowed opacity-50")}
              aria-disabled="true"
              aria-describedby={viewerReasonId}
              title={VIEWER_CONNECT_REASON}
              onClick={() => setMessage(VIEWER_CONNECT_REASON)}
            >
              <Plus aria-hidden /> Connect…
            </Button>
            <span id={viewerReasonId} className="sr-only">
              {VIEWER_CONNECT_REASON}
            </span>
          </>
        ) : null}
        <Button
          size="sm"
          variant={listOpen ? "default" : "outline"}
          className={cn(toolbarButton, "ml-auto")}
          aria-pressed={listOpen}
          aria-keyshortcuts="Alt+L"
          onClick={() => setListOpen((open) => !open)}
        >
          <List aria-hidden /> List
        </Button>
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
            <Button size="sm" variant="outline" onClick={() => setExpanded((prev) => prev.filter((id) => !failed.some((f) => f.id === id)))}>
              Dismiss
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="flex min-h-0 flex-1">
        {/* Focusable: the legend scrolls and has no focusable content (axe scrollable-region-focusable, WCAG 2.1.1). */}
        <aside aria-label="Legend" tabIndex={0} className="hidden w-44 shrink-0 flex-col gap-2 overflow-y-auto border-r bg-card p-3 text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset md:flex">
          <span className="eyebrow text-fg-faint">Legend</span>
          <ul className="flex flex-col gap-1.5">
            {legend.map((t) => (
              <li key={t.id} className="flex items-center gap-2">
                {/* Same fallback as the canvas (Unit8 accent) so the legend decodes uncoloured types. */}
                <TypeChip label={t.label} color={t.color ?? "var(--ink)"} />
                {t.label}
              </li>
            ))}
          </ul>
          {relLegend.length > 0 ? (
            <>
              <span className="eyebrow mt-2 text-fg-faint">Relationships</span>
              <ul className="flex flex-col gap-1">
                {relLegend.map((r) => (
                  <li key={r.key}>{r.symmetric ? `${r.label} ↔ symmetric` : `${r.label} → directed`}</li>
                ))}
              </ul>
            </>
          ) : null}
          {anyCollapsed ? <span className="mt-1">⬡ association drawn as an edge</span> : null}
          {path ? <span className="mt-1">Highlighted: path; others dimmed</span> : null}
          <span className="mt-2 text-muted-foreground">Dashed outline: incomplete. Dark ring: pinned (drag to pin).</span>
          <span className="mt-2 text-muted-foreground">
            {`Keys: arrows move · ] [ relationships · Enter details · E expand · ⇧E collapse · F focus · P path${canEdit ? " · C connect" : ""} · 0 fit · ⌥L list`}
          </span>
        </aside>

        <div ref={canvasArea} className="relative flex min-w-0 flex-1 flex-col">
          <GraphCanvas
            ref={canvas}
            label={`Graph of ${focusName}. Arrow keys move between entities; press Enter for details.`}
            className="bg-background"
            elements={elements}
            positions={positions}
            layout={layout}
            selection={selection}
            activeId={activeEdgeId ?? activeNodeId}
            overlays={overlays}
            interaction={{ connect: canEdit, dragPin: true, connectMode: canEdit && connectMode, canConnect }}
            on={{
              select,
              activate: (id) => openInspector(view.nodes.has(id) ? "node" : "relationship", id),
              connectRequest: (s, t) => openConnect(s, t),
              positionsChanged: (delta) => setPositions((prev) => ({ ...prev, ...delta })),
              expandRequest: expand,
              keyCommand: onKeyCommand,
              // Tab into the canvas: say where the user is (one live region, so nothing is announced twice).
              focusIn: () => {
                if (quietFocus.current) return
                if (activeEdgeId && view.edges.has(activeEdgeId)) announce(edgeSentence(activeEdgeId))
                else if (view.nodes.has(activeNodeId)) announce(describeNode(view, activeNodeId, selection.includes(activeNodeId)))
              },
            }}
          />
          {isolated ? (
            <p className="pointer-events-none absolute inset-x-0 top-4 mx-auto w-fit rounded-full border bg-card px-4 py-1.5 text-sm text-muted-foreground">
              No relationships recorded for {focusName} yet.{canEdit ? " Use Connect to add one." : ""}
            </p>
          ) : null}
        </div>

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
            focusToken={inspecting.focusToken}
            canEdit={canEdit}
            onClose={() => closeInspector()}
            onSelectNode={(id) => {
              if (!view.nodes.has(id)) return
              select([id])
              openInspector("node", id)
            }}
            onEnded={onEnded}
            onDeleted={() => closeInspector(DELETED_COPY)}
          />
        ) : null}
        {inspecting?.kind === "node" && view.nodes.has(inspecting.id) ? (
          <GraphInspector
            workspaceId={workspaceId}
            view={view}
            nodeId={inspecting.id}
            focusToken={inspecting.focusToken}
            isFocus={inspecting.id === focus}
            canEdit={canEdit}
            onClose={() => closeInspector()}
            onSelect={(id) => {
              select([id])
              openInspector("node", id)
            }}
            onExpand={expand}
            onFocus={refocus}
            onConnect={(id) => openConnect(id)}
          />
        ) : null}
      </div>

      {listOpen ? (
        <AccessibleList
          view={view}
          focusId={focus}
          selection={selection}
          onSelect={(id) => select([id])}
          onOpen={(id) => {
            select([id])
            openInspector("node", id)
          }}
          onOpenRelationship={(id) => select([id])}
        />
      ) : null}

      <div aria-live="polite" aria-atomic="true" className="sr-only" data-testid="graph-live">
        {blank ? "" : live}
      </div>

      {pathFrom && view.nodes.has(pathFrom) ? (
        <PathDialog
          workspaceId={workspaceId}
          from={view.nodes.get(pathFrom)!}
          onPick={(toId) => showPath(pathFrom, toId)}
          onClose={() => setPathFrom(null)}
        />
      ) : null}

      {connecting ? (
        <ConnectDialog
          workspaceId={workspaceId}
          from={connecting.from}
          to={connecting.to}
          open
          onOpenChange={(open) => {
            if (!open) setConnecting(null)
          }}
          onCreated={onCreated}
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
        <Button size="sm" variant="outline" onClick={() => go({})}>
          Choose another starting point
        </Button>
      </div>
    </section>
  )
}
