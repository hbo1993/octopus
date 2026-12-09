import type { Point } from "./geometry"
import type { KeyCommand } from "./keyboard"
import type { StoredPosition } from "./positions"

/** Display-only element data; ids are domain ids. Never carries layout. */
export interface CanvasNode {
  id: string
  label: string
  typeKey: string
  /** Node type colour from the ontology; null falls back to the Unit8 accent. */
  color: string | null
  isDraft: boolean
}

export interface CanvasEdge {
  id: string
  source: string
  target: string
  label: string
  symmetric: boolean
}

export interface GraphElements {
  nodes: CanvasNode[]
  edges: CanvasEdge[]
}

export interface GraphLayout {
  /** organic: force-directed (pinned nodes fixed). incremental: place only unpositioned nodes. */
  strategy: "organic" | "incremental"
  /** The layout algorithm runs only when this value changes. */
  runToken?: number
  /** Seed for reproducible organic layouts (same seed + same elements → same layout). */
  seed?: number
}

export interface GraphCanvasCallbacks {
  select(ids: string[]): void
  /** Open/activate an element (double-click / Enter). */
  activate(id: string): void
  connectRequest(sourceId: string, targetId: string): void
  positionsChanged(delta: Record<string, StoredPosition>): void
  expandRequest(id: string): void
  keyCommand(command: KeyCommand): void
}

/** CP3 subset of UI_DESIGN §4.2. */
export interface GraphCanvasProps {
  elements: GraphElements
  positions: Record<string, StoredPosition>
  layout: GraphLayout
  selection: string[]
  /** Keyboard-active element (node or edge). */
  activeId?: string
  interaction: {
    /** Drag-to-connect allowed (editors only). */
    connect: boolean
    /** Dragging a node moves and pins it. */
    dragPin: boolean
    /** While true, dragging from a node draws a connection instead of moving it. */
    connectMode?: boolean
    /** Optional validity predicate used to refuse invalid targets while dragging. */
    canConnect?(sourceId: string, targetId: string): boolean
  }
  on: GraphCanvasCallbacks
}

/** Imperative handle shared by the adapter and its library implementation. */
export interface GraphCanvasHandle {
  fit(ids?: string[]): void
  center(id: string): void
  /** Position relative to the canvas container, for React overlays. */
  screenPositionOf(id: string): Point | null
  zoomBy(factor: number): void
  /** Current model positions of all nodes (library-agnostic keyboard navigation reads these). */
  nodePositions(): Record<string, Point>
}
