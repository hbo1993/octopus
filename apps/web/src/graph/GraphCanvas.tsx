import { useImperativeHandle, useRef, type KeyboardEvent, type Ref } from "react"

import { cn } from "@/lib/utils"

import { CytoscapeCanvas } from "./cytoscape/CytoscapeCanvas"
import { nearestInDirection } from "./geometry"
import { canvasKeyAction } from "./keyboard"
import type { GraphCanvasHandle, GraphCanvasProps } from "./types"

export type { CanvasEdge, CanvasNode, GraphCanvasHandle, GraphCanvasProps, GraphElements } from "./types"
export type { KeyCommand } from "./keyboard"

/**
 * Library-agnostic graph canvas (UI_DESIGN §4.2). Owns the focusable widget and keyboard model
 * (spatial navigation, commands); the library implementation only renders, diffs and lays out.
 * Only `graph/` imports the graph library.
 */
export function GraphCanvas({
  ref,
  label,
  className,
  ...props
}: GraphCanvasProps & { ref?: Ref<GraphCanvasHandle>; label: string; className?: string }) {
  const impl = useRef<GraphCanvasHandle>(null)
  const widget = useRef<HTMLDivElement>(null)

  useImperativeHandle(
    ref,
    () => ({
      fit: (ids) => impl.current?.fit(ids),
      center: (id) => impl.current?.center(id),
      screenPositionOf: (id) => impl.current?.screenPositionOf(id) ?? null,
      zoomBy: (factor) => impl.current?.zoomBy(factor),
      nodePositions: () => impl.current?.nodePositions() ?? {},
    }),
    [],
  )

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    const action = canvasKeyAction(event)
    if (!action) return
    event.preventDefault()
    const { selection, activeId, elements, on } = props
    switch (action.kind) {
      case "fit":
        impl.current?.fit()
        return
      case "zoom":
        impl.current?.zoomBy(action.factor)
        return
      case "move": {
        const nodeIds = new Set(elements.nodes.map((n) => n.id))
        const from = [activeId, ...selection].find((id) => id && nodeIds.has(id))
        if (!from) {
          // Nothing active yet: the first arrow press lands on the first node.
          if (elements.nodes[0]) on.select([elements.nodes[0].id])
          return
        }
        const next = nearestInDirection(from, impl.current?.nodePositions() ?? {}, action.direction)
        if (!next) return
        on.select(action.extend ? [...new Set([...selection.filter((id) => nodeIds.has(id)), from, next])] : [next])
        return
      }
      case "command":
        if (action.command === "clear" && selection.length === 0) {
          widget.current?.blur()
          return
        }
        on.keyCommand(action.command)
    }
  }

  return (
    <div
      ref={widget}
      role="application"
      aria-roledescription="graph"
      aria-label={label}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className={cn(
        "relative min-h-0 flex-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
        className,
      )}
    >
      <CytoscapeCanvas ref={impl} {...props} />
    </div>
  )
}
