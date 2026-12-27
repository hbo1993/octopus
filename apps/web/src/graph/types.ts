import type { Point } from "./geometry"
import type { KeyCommand } from "./keyboard"
import type { StoredPosition } from "./positions"

/** Library-neutral node shapes an ontology node type can map to (UI_DESIGN §3b encodings). */
export type CanvasNodeShape = "ellipse" | "rectangle" | "round-rectangle" | "diamond" | "triangle" | "hexagon" | "octagon"

/**
 * Compact claim mark drawn on the node (UI_DESIGN §1.3): pending = dashed outline + "Pending" text,
 * disputed = warning outline + ⚠.
 */
export type CanvasClaimMark = "pending" | "disputed"

/** Display-only element data; ids are domain ids. Never carries layout. */
export interface CanvasNode {
  id: string
  label: string
  secondaryLabel?: string
  typeKey: string
  /** Node type colour from the ontology; null falls back to the Unit8 accent. */
  color: string | null
  isDraft: boolean
  /** The view's focus record: its name stays on the canvas when zoomed far out (semantic zoom). */
  focus?: boolean
  /** Ontology icon key. Implementations without a CSP-safe icon renderer may ignore it. */
  iconKey?: string
  /** Shape from the node type; absent = the default circle. */
  shape?: CanvasNodeShape
  /**
   * The node type's configured look (size, border, fill, label). Absent = the defaults (medium circle, solid
   * fill, no border, label shown). Implementations that cannot draw a setting may ignore it.
   */
  look?: {
    width: number
    height: number
    iconPx: number
    border: "solid" | "dashed" | "none"
    fill: "solid" | "tinted" | "outline"
    hideLabel?: boolean
  }
  /** Badge glyphs (already resolved from badge definitions); at most two are drawn. */
  badges?: string[]
  /**
   * Same-origin image drawn small over the node's icon (top-right corner). It never changes the node's size, so
   * adding or removing it keeps the layout. Implementations that cannot draw it may ignore it.
   */
  cornerBadgeUrl?: string
  /**
   * One of the team's own people (the workspace's team group, e.g. Unit8, or a member's own node): drawn in
   * the team look (the Unit8 mark: two white dots on a black disc). Implementations that cannot draw it may ignore it.
   */
  team?: boolean
  claim?: CanvasClaimMark
  /**
   * Present = an association node rendered collapsed as an edge between its two participants with a
   * ⬡ midpoint glyph. Selecting the glyph selects this node's id. Omit to show the association as a node.
   */
  association?: {
    sourceId: string
    targetId: string
    /** Midpoint marker instead of the association glyph. */
    glyph?: string
    /** Text shown on hover or selection instead of the glyph + name (for example "Call · Kickoff · 3 Mar 2026"). */
    title?: string
    /** Drawn dotted: an event that is still planned. */
    planned?: boolean
  }
  /**
   * Layout importance for the default centred arrangement: 0 = centre, higher = further out; absent = outermost.
   * The feature layer derives it (e.g. from power / interest); the canvas never looks at type names.
   */
  layoutRank?: number
  /** Group used by the default layout to keep members of the same group next to each other. */
  layoutGroup?: string
  /** A small hub (an event with a channel linking several participants): drawn smaller than a record. */
  hub?: boolean
  /** An event or milestone drawn as a regular, slightly smaller node with its subject (associations expanded). */
  eventNode?: boolean
  /** Several events merged into this one (same people, same channel): the count shown on its marker. */
  mergedCount?: number
}

export interface CanvasEdge {
  color?: string
  id: string
  source: string
  target: string
  label: string
  symmetric: boolean
  /** A link to an event that is still planned: drawn dotted until the event is confirmed. */
  planned?: boolean
  /** A link to or from an event ("involves"): its label is never drawn, not even with Edge labels on. */
  eventLink?: boolean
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
  /** Fit the Cytoscape viewport after placing nodes on mount or when this value changes. */
  fitRevision?: string
  /** Seed for reproducible organic layouts (same seed + same elements → same layout). */
  seed?: number
  /** false = apply the final layout without animating (benchmarks). Reduced motion always disables it. Default true. */
  animate?: boolean
  /**
   * Bench knob for the React Flow prototype only (bench `&tuned=1`; feature code never sets it): "fast" =
   * its tuned force settings. Cytoscape ignores it: the tuned fcose profile is its production layout (M1.5).
   */
  profile?: "default" | "fast"
}

export interface GraphCanvasCallbacks {
  select(ids: string[]): void
  /** Open/activate an element (double-click / Enter). */
  activate(id: string): void
  connectRequest(sourceId: string, targetId: string): void
  positionsChanged(delta: Record<string, StoredPosition>): void
  /** Positions committed by a deliberate drag, separate from automatic placement. */
  nodesMoved?(delta: Record<string, StoredPosition>): void
  expandRequest(id: string): void
  nodeMenu?(id: string, client: { x: number; y: number }): void
  keyCommand(command: KeyCommand): void
  /**
   * An organic layout (runToken change) has finished: final positions applied and reported, viewport
   * fitted. Also fires when the run had nothing to lay out (empty view). `runToken` = the run that finished
   * (a superseded run never reports); `ms` = layout compute time, if known.
   */
  layoutDone?(info: { runToken?: number; ms?: number }): void
  /** Pointer entered (id) or left (null) a node, for hover-card overlays positioned with screenPositionOf. */
  hover?(id: string | null): void
  /** The canvas widget itself received focus (Tab in; not a focused child), e.g. to announce the active element. */
  focusIn?(): void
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
    /** Open details on a single pointer tap. */
    openOnTap?: boolean
    /** Drag-to-connect allowed (editors only). */
    connect: boolean
    /** Dragging a node moves and pins it. */
    dragPin: boolean
    /** While true, dragging from a node draws a connection instead of moving it. */
    connectMode?: boolean
    /** Optional validity predicate used to refuse invalid targets while dragging. */
    canConnect?(sourceId: string, targetId: string): boolean
    /** ⇧-drag on empty canvas selects the enclosed nodes (added to the selection). */
    lasso?: boolean
  }
  /** Visual emphasis only; never changes elements or layout. */
  overlays?: GraphOverlays
  /** Level of detail: hide labels below a zoom level; render at most `maxVisible` nodes (in element order). */
  lod?: { labelZoomThreshold: number; maxVisible: number }
  /** Show every relationship's label (a view setting); otherwise labels show on hover, selection or focus. */
  edgeLabels?: boolean
  on: GraphCanvasCallbacks
}

export interface GraphOverlays {
  highlight?: string[]
  /** With highlight or paths set, everything else dims to 25% (plus a dotted, non-colour cue on edges). */
  dimOthers?: boolean
  /** Each path lists element ids; consecutive node ids also highlight the edges between them. */
  paths?: string[][]
  /** Halo around recently changed elements (e.g. remote live updates). */
  halos?: string[]
  /** The record Octopilot is talking about: a dashed indigo ring, so it reads apart from the selection. */
  aiContext?: string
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
  /**
   * Where the last organic layout ran ("n/a" before any). Bench diagnostic, so a silent worker fallback in
   * the React Flow prototype is visible; Cytoscape always lays out on the main thread (M1.5 decision 1).
   */
  layoutCompute?(): "worker" | "main" | "n/a"
  /**
   * Rendered state read back from the library, for tests and diagnostics (never a source of facts).
   * Optional for library implementations (the React Flow prototype has none); GraphCanvas's own handle
   * always provides it, falling back to an empty snapshot.
   */
  snapshot?(): CanvasSnapshot
}

/** What the canvas currently draws: element ids, selection, keyboard-active element, overlays, zoom. */
export interface CanvasSnapshot {
  nodeIds: string[]
  edgeIds: string[]
  selection: string[]
  activeId: string | null
  /** Highlighted or on a shown path. */
  highlighted: string[]
  /** Anything is dimmed by an overlay. */
  dimmed: boolean
  zoom: number
  /** Drag to connect: the node the drag would connect to once released (after the hover delay), else null. */
  connectTarget: string | null
}

/** Dev-only test hook (`import.meta.env.DEV`); never present in the app build. */
export interface CanvasTestHook {
  snapshot(): CanvasSnapshot
  /** Viewport coordinates (container offset added), for pointer-driven e2e. */
  screenPositionOf(id: string): Point | null
  nodePositions(): Record<string, Point>
}

declare global {
  interface Window {
    __octopusCanvas?: CanvasTestHook
  }
}
