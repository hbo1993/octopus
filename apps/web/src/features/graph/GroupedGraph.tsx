import { useId } from "react"

import { iconUrl } from "@/graph/cytoscape/elements"
import type { GraphElements, GraphOverlays } from "@/graph/types"
import { cn } from "@/lib/utils"

import type { GraphView } from "./view"

export type ColumnLayout = "group" | "type"
const laneWidth = 248
const laneGap = 88
const rowHeight = 68
const headerHeight = 48
const inset = 12
const cardHeight = 54

type Point = { x: number; y: number }
type Column = { key: string; label: string; nodes: GraphElements["nodes"] }

export function GroupedGraph({ elements, view, layout, selection, overlays, onNode, onEdge }: {
  elements: GraphElements
  view: GraphView
  layout: ColumnLayout
  selection: string[]
  overlays?: GraphOverlays
  onNode: (id: string, extend: boolean) => void
  onEdge: (id: string) => void
}) {
  const arrow = useId()
  const byColumn = new Map<string, Column>()
  for (const node of elements.nodes) {
    const record = view.nodes.get(node.id)
    if (!record) continue
    const label = layout === "group" ? record.groups?.[0] ?? "Ungrouped" : record.type.label
    const key = layout === "type" ? record.type.id : record.groups?.[0]?.toLocaleLowerCase() ?? ""
    const column = byColumn.get(key) ?? { key, label, nodes: [] }
    column.nodes.push(node)
    byColumn.set(key, column)
  }
  const columns = [...byColumn.entries()].sort(([a, first], [b, second]) =>
    a === "" ? 1 : b === "" ? -1 : first.label.localeCompare(second.label),
  ).map(([, column]) => column)
  const points = new Map<string, Point>()
  const width = Math.max(1, columns.length) * (laneWidth + laneGap) - laneGap + inset * 2
  const height = headerHeight + Math.max(1, ...columns.map((column) => column.nodes.length)) * rowHeight + inset
  columns.forEach((column, index) => {
    column.nodes.sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
    column.nodes.forEach((node, row) => points.set(node.id, {
      x: inset + index * (laneWidth + laneGap),
      y: headerHeight + row * rowHeight + cardHeight / 2,
    }))
  })
  const highlighted = new Set(overlays?.paths?.flat())

  return (
    <section aria-label={layout === "group" ? "Graph grouped by membership" : "Graph grouped by node type"}
      tabIndex={0} data-grouped-graph className="min-h-0 flex-1 overflow-auto bg-background">
      <div className="relative" style={{ width, height }}>
        {columns.map((column, index) => (
          <div key={column.key} className="absolute top-3 bottom-3 rounded-xl border bg-muted/60 px-3 pt-2"
            style={{ left: inset + index * (laneWidth + laneGap), width: laneWidth }}>
            <span className="block truncate text-xs font-semibold tracking-wide uppercase" title={column.label}>{column.label}</span>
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
            const x1 = right ? from.x + laneWidth - inset : from.x + inset
            const x2 = from.x === to.x ? x1 : right ? to.x + inset : to.x + laneWidth - inset
            const bend = right ? 54 : -54
            const loop = edge.source === edge.target
            const curve = loop
              ? `M ${x1} ${from.y - 10} C ${x1 + 56} ${from.y - 42}, ${x1 + 56} ${from.y + 42}, ${x2} ${to.y + 10}`
              : `M ${x1} ${from.y} C ${x1 + bend} ${from.y}, ${x2 + (from.x === to.x ? bend : -bend)} ${to.y}, ${x2} ${to.y}`
            const active = highlighted.has(edge.id) || selection.includes(edge.id)
            return (
              <path key={edge.id} d={curve} fill="none" stroke="currentColor" strokeWidth={active ? 3 : 1.5}
                markerEnd={edge.symmetric ? undefined : `url(#${arrow})`}
                className={cn("cursor-pointer", active ? "text-primary" : overlays?.dimOthers ? "opacity-25" : "opacity-60")}
                style={{ pointerEvents: "stroke" }} onClick={() => onEdge(edge.id)}>
                <title>{view.nodes.get(edge.source)?.display_name} {edge.label} {view.nodes.get(edge.target)?.display_name}</title>
              </path>
            )
          })}
        </svg>
        {columns.flatMap((column) => column.nodes.map((node) => {
          const point = points.get(node.id)!
          const record = view.nodes.get(node.id)
          const selected = selection.includes(node.id)
          return (
            <button key={node.id} type="button" aria-pressed={selected} title={`${record?.display_name} · ${column.label}`}
              className={cn("absolute flex items-center gap-2 rounded-lg border bg-card px-2 text-left shadow-xs hover:border-primary focus-visible:ring-2 focus-visible:ring-ring",
                selected && "border-primary ring-1 ring-primary", overlays?.dimOthers && !highlighted.has(node.id) && !selected && "opacity-50")}
              style={{ left: point.x + inset, top: point.y - cardHeight / 2, width: laneWidth - inset * 2, height: cardHeight }}
              onClick={(event) => onNode(node.id, event.shiftKey)}>
              <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full" style={{ backgroundColor: node.color ?? "var(--ink)" }}>
                {node.iconKey ? <img src={iconUrl(node.iconKey, node.color)} alt="" className="size-5" /> : null}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">{record?.display_name}</span>
                <span className="block truncate text-xs text-muted-foreground">{record?.type.label}</span>
              </span>
            </button>
          )
        }))}
      </div>
    </section>
  )
}
