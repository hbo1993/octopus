import type { Schemas } from "@/api/types"
import type { CanvasNodeShape } from "./types"

/** How records of a node type are drawn, beyond colour and icon (stored on the node type). */
export type NodeAppearance = Schemas["Appearance"]
export type NodeShape = NodeAppearance["shape"]
export type NodeSize = NodeAppearance["size"]

export const DEFAULT_APPEARANCE: NodeAppearance = {
  shape: "circle", size: "medium", border: "none", fill: "solid", show_label: true, show_secondary_label: true,
}

export const NODE_SHAPES: { value: NodeShape; name: string }[] = [
  { value: "circle", name: "Circle" },
  { value: "square", name: "Square" },
  { value: "rounded_square", name: "Rounded square" },
  { value: "rectangle", name: "Rectangle" },
  { value: "rounded_rectangle", name: "Rounded rectangle" },
  { value: "diamond", name: "Diamond" },
  { value: "hexagon", name: "Hexagon" },
  { value: "triangle", name: "Triangle" },
  { value: "ellipse", name: "Ellipse" },
]

/** Node height in px per size; shapes keep the same visual weight (wide shapes are wider, not taller). */
const HEIGHT: Record<NodeSize, number> = { small: 26, medium: 34, large: 46 }
const ICON: Record<NodeSize, number> = { small: 15, medium: 19, large: 25 }

/** Width : height ratio and the library shape for each configured shape. */
const GEOMETRY: Record<NodeShape, { shape: CanvasNodeShape; ratio: number; scale: number }> = {
  circle: { shape: "ellipse", ratio: 1, scale: 1 },
  square: { shape: "rectangle", ratio: 1, scale: 0.92 },
  rounded_square: { shape: "round-rectangle", ratio: 1, scale: 0.94 },
  rectangle: { shape: "rectangle", ratio: 1.55, scale: 0.88 },
  rounded_rectangle: { shape: "round-rectangle", ratio: 1.55, scale: 0.9 },
  // Pointed shapes are drawn a little larger so their icon keeps the same room as a circle's.
  diamond: { shape: "diamond", ratio: 1, scale: 1.25 },
  hexagon: { shape: "hexagon", ratio: 1.12, scale: 1.08 },
  triangle: { shape: "triangle", ratio: 1.1, scale: 1.3 },
  ellipse: { shape: "ellipse", ratio: 1.45, scale: 0.92 },
}

/** Library shape, width, height and icon size for an appearance. */
export function nodeGeometry(appearance: Pick<NodeAppearance, "shape" | "size">): {
  shape: CanvasNodeShape; width: number; height: number; iconPx: number
} {
  const g = GEOMETRY[appearance.shape] ?? GEOMETRY.circle
  const height = Math.round(HEIGHT[appearance.size] * g.scale)
  return { shape: g.shape, width: Math.round(height * g.ratio), height, iconPx: ICON[appearance.size] }
}

/** The appearance with every field set (a type's stored value may predate a field). */
export function withDefaults(appearance: Partial<NodeAppearance> | null | undefined): NodeAppearance {
  return { ...DEFAULT_APPEARANCE, ...(appearance ?? {}) }
}

export function isDefaultAppearance(appearance: NodeAppearance): boolean {
  return (Object.keys(DEFAULT_APPEARANCE) as (keyof NodeAppearance)[]).every((k) => appearance[k] === DEFAULT_APPEARANCE[k])
}

/** SVG path (in a 0 0 W H box) of a shape, for previews outside the canvas. */
export function shapePath(shape: NodeShape, w: number, h: number): string {
  const r = Math.min(w, h) * 0.22
  switch (shape) {
    case "circle":
    case "ellipse":
      return `M ${w / 2} 0 A ${w / 2} ${h / 2} 0 1 1 ${w / 2} ${h} A ${w / 2} ${h / 2} 0 1 1 ${w / 2} 0 Z`
    case "square":
    case "rectangle":
      return `M 0 0 H ${w} V ${h} H 0 Z`
    case "rounded_square":
    case "rounded_rectangle":
      return `M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`
    case "diamond":
      return `M ${w / 2} 0 L ${w} ${h / 2} L ${w / 2} ${h} L 0 ${h / 2} Z`
    case "hexagon":
      return `M ${w * 0.25} 0 L ${w * 0.75} 0 L ${w} ${h / 2} L ${w * 0.75} ${h} L ${w * 0.25} ${h} L 0 ${h / 2} Z`
    case "triangle":
      return `M ${w / 2} 0 L ${w} ${h} L 0 ${h} Z`
  }
}

/** A darker shade of a hex colour (for borders: never black). Non-hex colours come back unchanged. */
export function shade(color: string, amount = 0.28): string {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (!m) return color
  const hex = m[1]!.length === 3 ? m[1]!.split("").map((c) => c + c).join("") : m[1]!
  const channel = (i: number) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - amount))
  return `#${[0, 2, 4].map((i) => channel(i).toString(16).padStart(2, "0")).join("")}`
}

/** A valid custom colour: #RGB or #RRGGBB. */
export function isHexColor(value: string): boolean {
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value.trim())
}
