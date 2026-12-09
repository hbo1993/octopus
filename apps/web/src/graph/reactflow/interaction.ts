import type { Connection } from "@xyflow/react"
import { createContext, type MouseEvent } from "react"

import type { GraphCanvasProps } from "../types"

/** Interaction settings shared by every node; a stable object so nodes do not re-render on unrelated prop changes. */
export interface NodeInteraction {
  connect: boolean
  connectMode: boolean
  canConnect(sourceId: string, targetId: string): boolean
}

export const NodeInteractionContext = createContext<NodeInteraction>({ connect: false, connectMode: false, canConnect: () => true })

/** Click on a collapsed association's ⬡ glyph (it lives in the label layer, outside the edge's SVG). */
export const EdgeGlyphClickContext = createContext<(id: string, event: MouseEvent) => void>(() => {})

/**
 * Connection validity for React Flow's `isValidConnection`: no self-loops, then the page's
 * `interaction.canConnect` (read through a getter so the latest prop is used mid-drag).
 */
export function connectionValidator(getCanConnect: () => GraphCanvasProps["interaction"]["canConnect"]) {
  return (c: Pick<Connection, "source" | "target">) => {
    if (!c.source || !c.target || c.source === c.target) return false
    return getCanConnect()?.(c.source, c.target) ?? true
  }
}
