import { Minus, Plus } from "lucide-react"
import { useEffect, useId, useLayoutEffect, useRef, useState, type DragEvent, type PointerEvent } from "react"

import { Button } from "@/components/ui/button"

import { Badge } from "@/components/ui/badge"
import type { GroupValue } from "@/features/groups/api"
import { MEDPICC, MEDPICC_ORDER, type MedpiccAssignment, type MedpiccTag } from "@/features/opportunities/medpicc"
import { iconUrl } from "@/graph/cytoscape/elements"
import { typeBadgeStyle } from "@/graph/iconSet"
import { parallelIndex } from "@/graph/reactflow/elements"
import type { GraphElements, GraphOverlays } from "@/graph/types"
import { cn } from "@/lib/utils"

import type { NeighbourhoodNode } from "./api"
import { laneOf } from "./lanes"
import { TEAM_BADGE_URL, type GraphView } from "./view"
import { POWER_INTEREST, powerInterestBadgeUrl, powerInterestLabel } from "./powerInterest"

const POWER_INTEREST_ORDER: readonly string[] = POWER_INTEREST.map((entry) => entry.key)

import type { ColumnLayout } from "./lanes"
export type { ColumnLayout }
type LaneDefinition = Pick<GroupValue, "name" | "orientation">
const laneWidth = 248
const laneGap = 88
const headerHeight = 48
const inset = 12

type Point = { x: number; y: number }
type Lane = {
  key: string
  label: string
  orientation: LaneDefinition["orientation"]
  nodes: GraphElements["nodes"]
  /** Badge shown before the lane label (power / interest lanes). */
  badgeUrl?: string
}

function influence(node: NeighbourhoodNode | undefined) {
  return (node?.neighbour_count ?? 0) + (node?.cross_group_neighbour_count ?? 0)
}

const ZOOM_MIN = 0.3
const ZOOM_MAX = 2.5
const clampZoom = (value: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value))

/** One end of a drag between columns: the column's key ("" for Ungrouped, Not set or Untagged) and label. */
export type LaneRef = { key: string; label: string }

/** Room kept clear around the columns: the floating toolbar above, the legend and zoom controls below. */
const FRAME_PAD_TOP = 64
const FRAME_PAD_BOTTOM = 60
const FRAME_PAD_X = 12

export function GroupedGraph({ elements, view, layout, groups, medpicc, selection, overlays, expandedView, fit, hiddenLanes, onNode, onNodeMenu, onEdge, onMove }: {
  elements: GraphElements
  view: GraphView
  layout: ColumnLayout
  groups?: LaneDefinition[]
  medpicc?: Readonly<Record<string, MedpiccAssignment | undefined>>
  selection: string[]
  overlays?: GraphOverlays
  expandedView: string
  fit: boolean
  /** Column keys the filter hides, with their cards and links. */
  hiddenLanes?: ReadonlySet<string>
  onNode: (id: string, extend: boolean) => void
  onNodeMenu: (id: string, client: Point) => void
  onEdge: (id: string) => void
  /** When set, cards can be dragged to another column to change their group, value or tag. */
  onMove?: (nodeId: string, from: LaneRef, to: LaneRef) => void
}) {
  const [dragging, setDragging] = useState<{ nodeId: string; from: LaneRef } | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const arrow = useId()
  const cardHeight = medpicc ? 88 : 54
  const rowHeight = cardHeight + 14
  const frame = useRef<HTMLElement>(null)
  const [frameSize, setFrameSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const viewport = frame.current
    if (!viewport) return
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = viewport
      if (width && height) setFrameSize((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [])
  const byGroup = new Map<string, Lane>()
  const definitions = groups ? new Map(groups.map((item) => [item.name.toLowerCase(), item])) : undefined
  for (const node of elements.nodes) {
    const record = view.nodes.get(node.id)
    if (!record) continue
    const place = laneOf(record, layout, medpicc, definitions)
    if (hiddenLanes?.has(place.key)) continue
    const key = place.key
    const definition = layout === "group" ? definitions?.get(key) : undefined
    const powerInterest = layout === "power_interest" ? record.power_interest ?? undefined : undefined
    const lane = byGroup.get(key) ?? {
      key,
      label: place.label,
      orientation: definition?.orientation ?? "vertical",
      ...(powerInterest ? { badgeUrl: powerInterestBadgeUrl(powerInterest) } : {}),
      nodes: [],
    }
    lane.nodes.push(node)
    byGroup.set(key, lane)
  }
  // Every column a card can be dragged to, even when no card is in it yet.
  if (onMove && layout !== "type") {
    const targets: [string, string, string?][] =
      layout === "power_interest" ? POWER_INTEREST.map((entry) => [entry.key, powerInterestLabel(entry.key), powerInterestBadgeUrl(entry.key)]) :
      layout === "medpicc" ? MEDPICC_ORDER.map((tag) => [tag, MEDPICC[tag]]) :
      (groups ?? []).map((group) => [group.name.toLowerCase(), group.name])
    const blank = layout === "power_interest" ? "Not set" : layout === "medpicc" ? "Untagged" : "Ungrouped"
    for (const [key, label, badgeUrl] of [...targets, ["", blank] as [string, string]]) {
      if (byGroup.has(key) || hiddenLanes?.has(key)) continue
      const definition = layout === "group" ? definitions?.get(key) : undefined
      byGroup.set(key, { key, label, orientation: definition?.orientation ?? "vertical", nodes: [], ...(badgeUrl ? { badgeUrl } : {}) })
    }
  }
  const lanes = [...byGroup.values()].sort((first, second) => {
    if (first.key === "") return 1
    if (second.key === "") return -1
    if (layout === "medpicc") return MEDPICC_ORDER.indexOf(first.key as MedpiccTag) - MEDPICC_ORDER.indexOf(second.key as MedpiccTag)
    if (layout === "power_interest") return POWER_INTEREST_ORDER.indexOf(first.key) - POWER_INTEREST_ORDER.indexOf(second.key)
    return first.label.localeCompare(second.label)
  })
  for (const lane of lanes) {
    lane.nodes.sort((a, b) => {
      const byInfluence = layout === "group" ? influence(view.nodes.get(b.id)) - influence(view.nodes.get(a.id)) : 0
      return byInfluence || a.label.localeCompare(b.label) || a.id.localeCompare(b.id)
    })
  }
  const verticalLanes = lanes.filter((lane) => lane.orientation === "vertical")
  const opportunityLane = layout === "medpicc" ? byGroup.get("opportunities") : undefined
  const otherLanes = verticalLanes.filter((lane) => lane !== opportunityLane)
  const sideWidth = Math.ceil(otherLanes.length / 2)
  const columns = opportunityLane
    ? [...otherLanes.slice(0, sideWidth), opportunityLane, ...otherLanes.slice(sideWidth)]
    : verticalLanes
  const columnCount = opportunityLane ? 2 * sideWidth + 1 : columns.length
  const rows = lanes.filter((lane) => lane.orientation === "horizontal")
  const horizontalStep = laneWidth + 34
  const verticalHeight = columns.length ? headerHeight + Math.max(1, ...columns.map((lane) => lane.nodes.length)) * rowHeight : 0
  const rowWidth = (lane: Lane) => laneWidth + (Math.max(1, lane.nodes.length) - 1) * horizontalStep
  const width = inset * 2 + Math.max(
    laneWidth, columnCount * (laneWidth + laneGap) - laneGap, ...rows.map(rowWidth),
  )
  const rowSpace = headerHeight + rowHeight + 31
  const height = inset * 2 + verticalHeight + rows.length * rowSpace
  // Fit inside the room left by the floating toolbar (top) and the legend / zoom controls (bottom).
  const fitScale = fit && frameSize.width && frameSize.height
    ? Math.min(1, (frameSize.width - FRAME_PAD_X * 2) / width, (frameSize.height - FRAME_PAD_TOP - FRAME_PAD_BOTTOM) / height)
    : 1
  // The user's own zoom on top of the fit: pinch or Ctrl/⌘ + wheel zooms the columns, not the page.
  const [zoom, setZoom] = useState(1)
  const scale = fitScale * zoom
  useEffect(() => {
    const viewport = frame.current
    if (!viewport) return
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      setZoom((current) => clampZoom(current * Math.exp(-event.deltaY * 0.002)))
    }
    viewport.addEventListener("wheel", onWheel, { passive: false })
    return () => viewport.removeEventListener("wheel", onWheel)
  }, [])
  useLayoutEffect(() => {
    const viewport = frame.current
    if (!viewport) return
    // Auto margins center content that fits. Center the scroll position on axes that overflow.
    viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2
    viewport.scrollTop = (viewport.scrollHeight - viewport.clientHeight) / 2
  }, [width, height, layout, expandedView, fit, scale])

  const points = new Map<string, Point>()
  const panels = columns.map((lane, index) => {
    const left = inset + index * (laneWidth + laneGap)
    lane.nodes.forEach((node, row) => points.set(node.id, {
      x: left + inset, y: headerHeight + row * rowHeight + cardHeight / 2,
    }))
    return { lane, left, top: inset, width: laneWidth, height: verticalHeight - inset }
  })
  rows.forEach((lane, index) => {
    const top = inset + verticalHeight + index * rowSpace
    lane.nodes.forEach((node, column) => points.set(node.id, {
      x: inset * 2 + column * horizontalStep, y: top + 36 + cardHeight / 2,
    }))
    panels.push({ lane, left: inset, top, width: rowWidth(lane), height: 36 + rowHeight })
  })
  // Drag the empty background to move the whole graph (cards keep their own drag to change column).
  const panKey = `${layout}:${fit}:${expandedView}`
  const [pan, setPan] = useState({ key: panKey, x: 0, y: 0 })
  const offset = pan.key === panKey ? pan : { x: 0, y: 0 }
  const panStart = useRef<{ x: number; y: number; ox: number; oy: number; id: number } | null>(null)
  const [panning, setPanning] = useState(false)
  const panProps = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0 || (event.target as HTMLElement).closest("button, a, input, [draggable='true'], [role='option']")) return
      panStart.current = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y, id: event.pointerId }
      event.currentTarget.setPointerCapture(event.pointerId)
      setPanning(true)
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const start = panStart.current
      if (!start || start.id !== event.pointerId) return
      setPan({ key: panKey, x: start.ox + event.clientX - start.x, y: start.oy + event.clientY - start.y })
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => endPan(event),
    onPointerCancel: (event: PointerEvent<HTMLElement>) => endPan(event),
  }
  function endPan(event: PointerEvent<HTMLElement>) {
    if (panStart.current?.id !== event.pointerId) return
    panStart.current = null
    setPanning(false)
  }

  const highlighted = new Set([...(overlays?.paths?.flat() ?? []), ...(overlays?.highlight ?? [])])
  /** A column takes a dragged card unless it is the card's own column or the opportunities column. */
  const accepts = (lane: Lane) => dragging !== null && lane.key !== dragging.from.key && !(layout === "medpicc" && lane.key === "opportunities")
  const dropProps = (lane: Lane) => onMove ? {
    onDragOver: (event: DragEvent) => {
      if (!accepts(lane)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = "move"
      if (over !== lane.key) setOver(lane.key)
    },
    onDragLeave: () => setOver((current) => current === lane.key ? null : current),
    onDrop: (event: DragEvent) => {
      event.preventDefault()
      if (dragging && accepts(lane)) onMove(dragging.nodeId, dragging.from, { key: lane.key, label: lane.label })
      setDragging(null)
      setOver(null)
    },
  } : {}
  const parallel = parallelIndex(elements.edges)

  return (
    <div className="relative flex min-h-0 flex-1">
    <section ref={frame} aria-label={layout === "medpicc" ? "Graph grouped by MEDPICC" :
      layout === "power_interest" ? "Graph grouped by power / interest" :
      layout === "group" ? "Graph grouped by membership" : "Graph grouped by node type"}
      tabIndex={0} data-grouped-graph {...panProps}
      className={cn("flex min-h-0 flex-1 touch-none overflow-auto bg-background", panning ? "cursor-grabbing select-none" : "cursor-grab")}
      style={{ padding: `${FRAME_PAD_TOP}px ${FRAME_PAD_X}px ${FRAME_PAD_BOTTOM}px` }}>
      <div className="relative m-auto shrink-0" style={{ width, height, zoom: scale, transform: `translate(${offset.x / scale}px, ${offset.y / scale}px)` }}>
        {panels.map((panel) => (
          <div key={panel.lane.key} data-lane={panel.lane.key}
            className={cn("absolute rounded-xl border bg-muted/60 px-3 pt-2",
              dragging && accepts(panel.lane) && "border-dashed border-primary/60",
              over === panel.lane.key && "border-solid border-primary bg-primary/10")}
            style={{ left: panel.left, top: panel.top, width: panel.width, height: panel.height }}
            {...dropProps(panel.lane)}>
            <span className="flex items-center gap-1.5 truncate text-xs font-semibold"
              title={panel.lane.label}>
              {panel.lane.badgeUrl ? <img src={panel.lane.badgeUrl} alt="" className="size-4 shrink-0" /> : null}
              {panel.lane.label}
            </span>
          </div>
        ))}
        <svg width={width} height={height} className="pointer-events-none absolute inset-0 overflow-visible text-muted-foreground" aria-hidden>
          <defs>
            <marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
            </marker>
          </defs>
          {elements.edges.map((edge) => {
            const from = points.get(edge.source)
            const to = points.get(edge.target)
            if (!from || !to) return null
            const right = from.x <= to.x
            const x1 = right ? from.x + laneWidth - 2 * inset : from.x
            const x2 = from.x === to.x ? x1 : right ? to.x : to.x + laneWidth - 2 * inset
            const bend = right ? 54 : -54
            const loop = edge.source === edge.target
            const slot = parallel.get(edge.id)
            const offset = slot ? 12 * (slot.index - (slot.count - 1) / 2) : 0
            const y1 = from.y + offset
            const y2 = to.y + offset
            const sameRow = from.y === to.y && Math.abs(from.x - to.x) > horizontalStep
            const curve = sameRow
              ? `M ${x1} ${y1} C ${x1 + bend} ${y1 + 66}, ${x2 - bend} ${y2 + 66}, ${x2} ${y2}`
              : loop
              ? `M ${x1} ${y1 - 10} C ${x1 + 56} ${y1 - 42}, ${x1 + 56} ${y2 + 42}, ${x2} ${y2 + 10}`
              : `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 + (from.x === to.x ? bend : -bend)} ${y2}, ${x2} ${y2}`
            const active = highlighted.has(edge.id) || selection.includes(edge.id)
            return (
              <path key={edge.id} d={curve} fill="none" stroke={active ? "currentColor" : edge.color ?? "currentColor"} strokeWidth={active ? 3 : 1.5}
                markerEnd={edge.symmetric ? undefined : `url(#${arrow})`}
                className={cn("cursor-pointer", active ? "text-primary" : overlays?.dimOthers ? "opacity-25" : "opacity-85")}
                style={{ pointerEvents: "stroke" }} onClick={() => onEdge(edge.id)}>
                <title>{view.nodes.get(edge.source)?.display_name} {edge.label} {view.nodes.get(edge.target)?.display_name}</title>
              </path>
            )
          })}
        </svg>
        {lanes.flatMap((lane) => lane.nodes.map((node) => {
          const point = points.get(node.id)!
          const record = view.nodes.get(node.id)
          const movable = onMove !== undefined && layout !== "type" && !(layout === "medpicc" && lane.key === "opportunities")
          const selected = selection.includes(node.id)
          const tags = (medpicc?.[node.id]?.tags ?? []).map((tag) => MEDPICC[tag])
          const score = layout === "group" ? influence(record) : undefined
          const explanation = score === undefined ? undefined :
            `Influence score ${score}: ${record?.neighbour_count ?? 0} neighbours + ${record?.cross_group_neighbour_count ?? 0} from other groups`
          return (
            <button key={node.id} type="button" aria-pressed={selected} aria-description={explanation}
              title={[record?.display_name, lane.label, ...tags, explanation].filter(Boolean).join(" · ")}
              className={cn("absolute flex items-center gap-2 rounded-lg border bg-card px-2 text-left shadow-xs hover:border-primary focus-visible:ring-2 focus-visible:ring-ring",
                (selected || highlighted.has(node.id)) && "border-primary ring-2 ring-primary",
                overlays?.dimOthers && !highlighted.has(node.id) && !selected && "opacity-50")}
              style={{ left: point.x, top: point.y - cardHeight / 2, width: laneWidth - inset * 2, height: cardHeight }}
              draggable={movable}
              {...(movable ? {
                onDragStart: (event: DragEvent) => {
                  event.dataTransfer.effectAllowed = "move"
                  event.dataTransfer.setData("text/plain", node.id)
                  setDragging({ nodeId: node.id, from: { key: lane.key, label: lane.label } })
                },
                onDragEnd: () => { setDragging(null); setOver(null) },
              } : {})}
              {...dropProps(lane)}
              onClick={(event) => onNode(node.id, event.shiftKey || event.metaKey || event.ctrlKey)}
              onContextMenu={(event) => {
                event.preventDefault()
                onNodeMenu(node.id, { x: event.clientX, y: event.clientY })
              }}
              onKeyDown={(event) => {
                if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return
                event.preventDefault()
                const rect = event.currentTarget.getBoundingClientRect()
                onNodeMenu(node.id, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
              }}>
              {node.team ? (
                // Unit8 people: the Unit8 mark itself, as on the graph canvas.
                <img src={TEAM_BADGE_URL} alt="" aria-hidden data-testid="team-mark" className="size-8 shrink-0" />
              ) : (
                <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full" style={typeBadgeStyle(node.color)}>
                  {node.iconKey ? <img src={iconUrl(node.iconKey, node.color)} alt="" className="size-5" /> : null}
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{record?.display_name}</span>
                <span className="block truncate text-xs text-muted-foreground">{node.secondaryLabel ?? record?.type.label}</span>
                {tags.length ? <span className="mt-1 flex max-h-9 flex-wrap gap-1 overflow-hidden">
                  {tags.map((tag) => <Badge key={tag} variant="secondary" className="h-4 max-w-full px-1.5 text-[10px]">{tag}</Badge>)}
                </span> : null}
              </span>
              {score !== undefined ? <span className="shrink-0 rounded-md bg-muted px-1.5 text-xs tabular-nums text-muted-foreground" aria-hidden="true">
                {score}
              </span> : null}
            </button>
          )
        }))}
      </div>
    </section>
    <div role="group" aria-label="Zoom" className="float-surface absolute right-3 bottom-3 flex items-center gap-0.5 p-1">
      <Button type="button" size="icon-sm" variant="ghost" aria-label="Zoom out" disabled={zoom <= ZOOM_MIN}
        onClick={() => setZoom((current) => clampZoom(current / 1.25))}><Minus aria-hidden /></Button>
      <button type="button" className="min-w-11 rounded px-1 text-xs tabular-nums text-muted-foreground hover:text-foreground"
        aria-label="Reset zoom" title="Reset zoom" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
      <Button type="button" size="icon-sm" variant="ghost" aria-label="Zoom in" disabled={zoom >= ZOOM_MAX}
        onClick={() => setZoom((current) => clampZoom(current * 1.25))}><Plus aria-hidden /></Button>
    </div>
    </div>
  )
}
