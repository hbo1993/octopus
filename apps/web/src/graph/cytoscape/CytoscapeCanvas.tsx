import cytoscape, { type Core, type EdgeHandlesInstance, type ElementDefinition, type Layouts, type NodeSingular } from "cytoscape"
import edgehandles from "cytoscape-edgehandles"
import fcose from "cytoscape-fcose"
import { useEffect, useImperativeHandle, useRef, type Ref } from "react"

import type { Point } from "../geometry"
import { placeIncremental } from "../incremental"
import { gridLayout } from "../gridLayout"
import { seededPositions } from "../seed"
import type { StoredPosition } from "../positions"
import type { CanvasNode, CanvasSnapshot, GraphCanvasHandle, GraphCanvasProps } from "../types"
import { associationEdgeData, edgeData, nodeData, nodeLabel, sameData, staleKeys } from "./elements"
import { fcoseProfile, seedMathRandom } from "./layoutProfiles"
import { applyOverlays } from "./overlays"
import { iconInkFor } from "../iconSet"
import { buildStylesheet, readCanvasTheme } from "./style"
import { zoomBand, type ZoomBand } from "./semanticZoom"
import { syncSublabels } from "./sublabels"

let registered = false
function register() {
  if (registered) return
  cytoscape.use(fcose)
  cytoscape.use(edgehandles)
  registered = true
}

/** Generous padding so labels (drawn below nodes) stay inside the canvas after fit. */
const FIT_PADDING = 72
/** A flat-topped hexagon, the association marker, drawn around an association or event icon. */
const HEXAGON = "polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%)"

type AssociationNode = CanvasNode & { association: NonNullable<CanvasNode["association"]> }

function stylesheet(props: Pick<GraphCanvasProps, "lod" | "edgeLabels">, band: ZoomBand) {
  return buildStylesheet(readCanvasTheme(), { labelZoomThreshold: props.lod?.labelZoomThreshold, edgeLabels: props.edgeLabels ?? false, band })
}

function roundPos(p: Point) {
  return { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 }
}

/**
 * edgehandles' accept delay without snapping. With `snap: true` (below) the library previews a snapped target at
 * once; either way the snapshot's `connectTarget` reports when releasing would connect.
 */
const HOVER_DELAY = 120

// edgehandles also puts `eh-preview` on the real target node while previewing; only preview edges are drawn-only.
const isGhost = (ele: { hasClass(c: string): boolean; isNode(): boolean }) =>
  ele.hasClass("eh-ghost-node") || ele.hasClass("eh-ghost-edge") || ele.hasClass("eh-ghost") || (!ele.isNode() && ele.hasClass("eh-preview"))

/** Rendered state from the live core (edgehandles ghosts excluded). */
function snapshotOf(cy: Core | null): CanvasSnapshot {
  const snap: CanvasSnapshot = { nodeIds: [], edgeIds: [], selection: [], activeId: null, highlighted: [], dimmed: false, zoom: cy?.zoom() ?? 1, connectTarget: null }
  cy?.elements().forEach((ele) => {
    if (isGhost(ele)) return
    const id = ele.id()
    ;(ele.isNode() ? snap.nodeIds : snap.edgeIds).push(id)
    if (ele.hasClass("is-selected")) snap.selection.push(id)
    if (ele.hasClass("is-active")) snap.activeId = id
    if (ele.hasClass("ov-highlight") || ele.hasClass("ov-path")) snap.highlighted.push(id)
    if (ele.hasClass("ov-dim")) snap.dimmed = true
    if (ele.isNode() && ele.hasClass("eh-target")) snap.connectTarget = id
  })
  return snap
}

/**
 * Cytoscape.js implementation of the GraphCanvas contract. Diffs elements and patches in place;
 * runs a layout only when `layout.runToken` changes; otherwise places new nodes incrementally
 * without moving existing ones. Selection is fully controlled by props (Cytoscape's own selection is off).
 */
export function CytoscapeCanvas({ ref, ...props }: GraphCanvasProps & { ref?: Ref<GraphCanvasHandle> }) {
  const container = useRef<HTMLDivElement>(null)
  const badgeLayer = useRef<HTMLDivElement>(null)
  const cyRef = useRef<Core | null>(null)
  const ehRef = useRef<EdgeHandlesInstance | null>(null)
  const latest = useRef(props)
  const lastRunToken = useRef<number | undefined>(undefined)
  const lastFitRevision = useRef<string | undefined>(undefined)
  const runningLayout = useRef<Layouts | null>(null)
  /** Semantic zoom band (semanticZoom.ts); the stylesheet is rebuilt only when it changes. */
  const band = useRef<ZoomBand>(zoomBand(1))
  const layoutRan = useRef(false)

  useEffect(() => {
    latest.current = props
  })

  // Mount / unmount.
  useEffect(() => {
    register()
    const el = container.current
    if (!el) return
    const cy = cytoscape({
      container: el,
      elements: [],
      style: stylesheet(latest.current, band.current),
      minZoom: 0.15,
      maxZoom: 3,
      boxSelectionEnabled: false,
      autounselectify: true,
      autoungrabify: !latest.current.interaction.dragPin,
    })
    cyRef.current = cy

    cy.on("tap", (event) => {
      const target = event.target
      const { selection, on } = latest.current
      if (target === cy) {
        on.select([])
        return
      }
      const id = target.id() as string
      const pointer = event.originalEvent as MouseEvent | undefined
      const shift = pointer?.shiftKey || pointer?.metaKey || pointer?.ctrlKey
      on.select(shift ? (selection.includes(id) ? selection.filter((s) => s !== id) : [...selection, id]) : [id])
      if (!shift && latest.current.interaction.openOnTap && (target.isNode() || target.data("association"))) on.activate(id)
    })
    cy.on("cxttap", "node", (event) => {
      if (event.target.hasClass("eh-ghost-node")) return
      const pointer = event.originalEvent as MouseEvent | undefined
      if (pointer) latest.current.on.nodeMenu?.(event.target.id(), { x: pointer.clientX, y: pointer.clientY })
    })
    cy.on("dbltap", "node", (event) => {
      if (!latest.current.interaction.openOnTap) latest.current.on.activate(event.target.id())
    })
    cy.on("mouseover", "node", (event) => {
      if (event.target.hasClass("eh-ghost-node")) return
      event.target.addClass("hover")
      latest.current.on.hover?.(event.target.id())
    })
    cy.on("mouseout", "node", (event) => {
      event.target.removeClass("hover")
      latest.current.on.hover?.(null)
    })
    cy.on("mouseover", "edge", (event) => event.target.addClass("hover"))
    cy.on("mouseout", "edge", (event) => event.target.removeClass("hover"))
    cy.on("dragfree", "node", (event) => {
      const node = event.target as NodeSingular
      if (!latest.current.interaction.dragPin) return
      node.addClass("pinned")
      const { on } = latest.current
      const commitMove = on.nodesMoved ?? on.positionsChanged
      commitMove({ [node.id()]: { ...roundPos(node.position()), pinned: true } })
    })
    // Lasso (⇧-drag box): Cytoscape emits `boxend`, then `box` on each enclosed element, synchronously.
    // Element selection stays off (autounselectify), so collect ids and report them once.
    let boxed: string[] | null = null
    cy.on("boxstart", () => {
      boxed = []
    })
    cy.on("box", "node", (event) => {
      if (!event.target.hasClass("eh-ghost-node")) boxed?.push(event.target.id())
    })
    cy.on("boxend", () => {
      queueMicrotask(() => {
        const ids = boxed
        boxed = null
        if (!ids?.length) return
        const { selection, on } = latest.current
        on.select([...new Set([...selection, ...ids])])
      })
    })
    // Drag-to-connect: never keep the library's edge — the page opens the choice picker and the server decides.
    cy.on("ehcomplete", (_event, ...args: unknown[]) => {
      const [source, target, added] = args as [NodeSingular, NodeSingular, { remove(): void }]
      added.remove()
      latest.current.on.connectRequest(source.id(), target.id())
    })
    // Invalid targets dim while a connection is being dragged (UI_DESIGN §3b).
    cy.on("ehstart", (_event, ...args: unknown[]) => {
      const [source] = args as [NodeSingular]
      const canConnect = latest.current.interaction.canConnect
      if (!canConnect) return
      cy.batch(() => {
        cy.nodes().forEach((node) => {
          if (node.id() !== source.id() && !node.hasClass("eh-ghost-node") && !canConnect(source.id(), node.id())) node.addClass("connect-invalid")
        })
      })
    })
    cy.on("ehstop ehcancel", () => cy.batch(() => cy.nodes(".connect-invalid").forEach((node) => void node.removeClass("connect-invalid"))))

    // Theme: restyle (no re-layout) when the root's class/style changes.
    const observer = new MutationObserver(() => cy.style(stylesheet(latest.current, band.current)))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] })
    // When a side panel opens or closes, keep the nodes where they are on screen, so a node the user just
    // clicked stays under the pointer (⌘-click a second one). Only when a selected node would end up hidden
    // behind the new edge does the view shift, keeping the centre fixed as before.
    let size = { w: el.clientWidth, h: el.clientHeight }
    const resize = new ResizeObserver(() => {
      const next = { w: el.clientWidth, h: el.clientHeight }
      cy.resize()
      if (size.w > 0 && size.h > 0) {
        const selected = cy.nodes(".is-selected")
        const hidden = selected.some((node) => {
          const p = (node as NodeSingular).renderedPosition()
          return p.x < 0 || p.x > next.w || p.y < 0 || p.y > next.h
        })
        if (hidden) cy.panBy({ x: (next.w - size.w) / 2, y: (next.h - size.h) / 2 })
      }
      size = next
    })
    resize.observe(el)

    // Icon badges beside the ○ of association edges (an association's type icon, an event's channel icon).
    // Canvas edge labels can only be text, so a light HTML layer draws them, synced once per rendered frame.
    const badges = new Map<string, HTMLSpanElement>()
    let frame = 0
    const syncBadges = () => {
      frame = 0
      const layer = badgeLayer.current
      if (!layer || cy.destroyed()) return
      const seen = new Set<string>()
      const zoom = cy.zoom()
      cy.edges("[?association][badgeIcon]").forEach((edge) => {
        if (!edge.visible()) return
        const id = edge.id()
        seen.add(id)
        let badge = badges.get(id)
        if (!badge) {
          // A hexagon (the association marker) with the icon inside: an outer hexagon for the outline and an
          // inner one for the fill, since a clip-path has no stroke.
          badge = document.createElement("span")
          badge.setAttribute("aria-hidden", "true")
          badge.style.position = "absolute"
          badge.style.pointerEvents = "none"
          badge.style.clipPath = HEXAGON
          const fill = document.createElement("span")
          fill.style.position = "absolute"
          fill.style.inset = "1.5px"
          fill.style.clipPath = HEXAGON
          fill.style.display = "grid"
          fill.style.placeItems = "center"
          const img = document.createElement("img")
          img.alt = ""
          fill.appendChild(img)
          badge.appendChild(fill)
          layer.appendChild(badge)
          badges.set(id, badge)
        }
        const fill = badge.firstChild as HTMLSpanElement
        const img = fill.firstChild as HTMLImageElement
        const theme = readCanvasTheme()
        const noColor = edge.data("badgeIconLight") !== undefined
        const ink = iconInkFor(theme.surface)
        const src = (edge.data("badgeIconLight") !== undefined
          ? edge.data(ink === "light" ? "badgeIconLight" : "badgeIconDark")
          : edge.data("badgeIcon")) as string
        if (img.getAttribute("src") !== src) img.setAttribute("src", src)
        const color = (edge.data("badgeColor") as string | undefined) ?? theme.accent
        badge.style.backgroundColor = noColor ? theme.fgMuted : color
        fill.style.backgroundColor = noColor ? theme.surface : color
        const size = Math.max(12, Math.min(24, 17 * zoom))
        badge.style.width = `${size}px`
        badge.style.height = `${size * 0.9}px`
        img.style.width = img.style.height = `${Math.round(size * 0.55)}px`
        const mid = edge.renderedMidpoint()
        badge.style.left = `${mid.x - size / 2}px`
        badge.style.top = `${mid.y - (size * 0.9) / 2}px`
        badge.style.opacity = edge.hasClass("ov-dim") ? "0.25" : "1"
      })
      // Merged events: a count bubble on the marker's top-right, like an unread count.
      cy.elements("[mergedCount]").forEach((ele) => {
        if (!ele.visible()) return
        const id = `count:${ele.id()}`
        seen.add(id)
        let bubble = badges.get(id)
        if (!bubble) {
          bubble = document.createElement("span")
          bubble.setAttribute("aria-hidden", "true")
          Object.assign(bubble.style, {
            position: "absolute", pointerEvents: "none", minWidth: "15px", height: "15px", padding: "0 4px",
            borderRadius: "9999px", background: "#e11d48", color: "#fff", font: "600 10px/15px Inter Variable, ui-sans-serif, system-ui, sans-serif",
            textAlign: "center", boxShadow: "0 0 0 1.5px var(--canvas)",
          })
          layer.appendChild(bubble)
          badges.set(id, bubble)
        }
        const count = ele.data("mergedCount") as number
        const text = count > 99 ? "99+" : String(count)
        if (bubble.textContent !== text) bubble.textContent = text
        let x: number
        let y: number
        if (ele.isEdge()) {
          const mid = ele.renderedMidpoint()
          const size = Math.max(12, Math.min(24, 17 * zoom))
          x = mid.x + size * 0.3
          y = mid.y - size * 0.45 - 9
        } else {
          const p = (ele as NodeSingular).renderedPosition()
          const r = (ele as NodeSingular).renderedWidth() / 2
          x = p.x + r * 0.55
          y = p.y - r - 7
        }
        bubble.style.left = `${x}px`
        bubble.style.top = `${y}px`
        bubble.style.opacity = ele.hasClass("ov-dim") ? "0.25" : "1"
      })
      // Each node's secondary line, smaller and muted under its name (shown only while the name is).
      syncSublabels(cy, layer, badges, seen, band.current)
      for (const [id, badge] of badges) {
        if (!seen.has(id)) {
          badge.remove()
          badges.delete(id)
        }
      }
    }
    const scheduleBadges = () => {
      if (!frame) frame = requestAnimationFrame(syncBadges)
    }
    cy.on("render", scheduleBadges)
    // Semantic zoom: restyle only when the zoom crosses into another band (with hysteresis, so no flicker).
    band.current = zoomBand(cy.zoom())
    cy.on("zoom", () => {
      const next = zoomBand(cy.zoom(), band.current)
      if (next === band.current) return
      band.current = next
      cy.style(stylesheet(latest.current, next))
    })

    return () => {
      if (frame) cancelAnimationFrame(frame)
      for (const badge of badges.values()) badge.remove()
      observer.disconnect()
      resize.disconnect()
      // StrictMode (dev) unmounts and remounts with a fresh instance: stop the old layout so its
      // layoutstop can't report stale positions, and forget the run token so the new instance lays out.
      // Clear the ref before stop(): fcose emits layoutstop on stop, and a stopped run must not report.
      const running = runningLayout.current
      runningLayout.current = null
      running?.stop()
      lastRunToken.current = undefined
      lastFitRevision.current = undefined
      ehRef.current?.destroy()
      ehRef.current = null
      cy.destroy()
      cyRef.current = null
    }
  }, [])

  // Interaction: drag-pin and drag-to-connect.
  const { connect, connectMode, dragPin, lasso } = props.interaction
  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    cy.autoungrabify(!dragPin)
    cy.boxSelectionEnabled(Boolean(lasso))
    if (connect && !ehRef.current) {
      ehRef.current = cy.edgehandles({
        canConnect: (source, target) => latest.current.interaction.canConnect?.(source.id(), target.id()) ?? true,
        edgeParams: () => ({}),
        hoverDelay: HOVER_DELAY,
        snap: true,
        snapThreshold: 30,
      })
    }
    if (!connect && ehRef.current) {
      ehRef.current.destroy()
      ehRef.current = null
      // Connect toggled off mid-drag: don't rely on ehstop/ehcancel firing on destroy; clear the dimming here.
      cy.batch(() => cy.nodes(".connect-invalid").forEach((node) => void node.removeClass("connect-invalid")))
    }
    if (ehRef.current) {
      if (connectMode) ehRef.current.enableDrawMode()
      else ehRef.current.disableDrawMode()
    }
  }, [connect, connectMode, dragPin, lasso])

  // Level of detail: the label threshold is a stylesheet rule (restyle only, no re-layout).
  const labelZoomThreshold = props.lod?.labelZoomThreshold
  const maxVisible = props.lod?.maxVisible
  const edgeLabels = props.edgeLabels ?? false
  const styledWith = useRef({ labelZoomThreshold, edgeLabels })
  useEffect(() => {
    const cy = cyRef.current
    const styled = styledWith.current
    if (!cy || (styled.labelZoomThreshold === labelZoomThreshold && styled.edgeLabels === edgeLabels)) return
    styledWith.current = { labelZoomThreshold, edgeLabels }
    cy.style(stylesheet(latest.current, band.current))
  }, [labelZoomThreshold, edgeLabels])

  // Elements diff + layout.
  const { elements, layout } = props
  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    const { positions, on } = latest.current
    // Collapsed associations render as edges; lod.maxVisible caps the rendered nodes in element order.
    const plainNodes = elements.nodes.filter((n) => !n.association)
    const wantNodes = new Map(plainNodes.slice(0, maxVisible ?? plainNodes.length).map((n) => [n.id, n]))
    const wantAssoc = new Map(
      elements.nodes
        .filter((n): n is AssociationNode => Boolean(n.association))
        .filter((n) => wantNodes.has(n.association.sourceId) && wantNodes.has(n.association.targetId))
        .map((n) => [n.id, n]),
    )
    const wantEdges = new Map(elements.edges.map((e) => [e.id, e]))
    const added: string[] = []

    const patch = (existing: ReturnType<Core["getElementById"]>, data: Record<string, unknown>) => {
      const current = existing.data() as Record<string, unknown>
      if (!sameData(current, data)) existing.data(data)
      for (const key of staleKeys(current, data)) existing.removeData(key)
    }

    cy.batch(() => {
      cy.elements().forEach((ele) => {
        const id = ele.id()
        if (ele.hasClass("eh-preview") || ele.hasClass("eh-ghost")) return
        const data = ele.data() as Record<string, unknown>
        const assoc = wantAssoc.get(id)
        const edge = wantEdges.get(id)
        // A changed endpoint (or participant) means a different edge: remove and re-add, since
        // Cytoscape cannot move an edge through data().
        const keep = ele.isNode()
          ? wantNodes.has(id)
          : data.association
            ? assoc !== undefined && data.source === assoc.association.sourceId && data.target === assoc.association.targetId
            : edge !== undefined && data.source === edge.source && data.target === edge.target
        if (!keep) cy.remove(ele)
      })
      const toAdd: ElementDefinition[] = []
      for (const n of wantNodes.values()) {
        const existing = cy.getElementById(n.id)
        const data = nodeData(n)
        if (existing.nonempty()) {
          patch(existing, data)
          continue
        }
        const pos = positions[n.id]
        toAdd.push({ group: "nodes", data, position: pos ? { x: pos.x, y: pos.y } : { x: 0, y: 0 }, classes: pos?.pinned ? "pinned" : "" })
        if (!pos) added.push(n.id)
      }
      for (const e of elements.edges) {
        if (!wantNodes.has(e.source) || !wantNodes.has(e.target)) continue
        const existing = cy.getElementById(e.id)
        const data = edgeData(e)
        if (existing.nonempty()) {
          patch(existing, data)
          continue
        }
        toAdd.push({ group: "edges", data })
      }
      for (const n of wantAssoc.values()) {
        const existing = cy.getElementById(n.id)
        const data = associationEdgeData(n)
        if (existing.nonempty()) {
          patch(existing, data)
          continue
        }
        toAdd.push({ group: "edges", data })
      }
      if (toAdd.length) cy.add(toAdd)
    })

    const fitRequested = layout.fitRevision !== undefined && layout.fitRevision !== lastFitRevision.current && cy.nodes().length > 0
    if (fitRequested) lastFitRevision.current = layout.fitRevision
    const runLayout = layout.runToken !== undefined && layout.runToken !== lastRunToken.current
    if (runLayout && layout.strategy === "organic" && cy.nodes().length > 0) {
      lastRunToken.current = layout.runToken
      const fixed = Object.entries(positions)
        .filter(([id, p]) => p.pinned && wantNodes.has(id))
        .map(([nodeId, p]) => ({ nodeId, position: { x: p.x, y: p.y } }))
      const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false
      const animate = !reduceMotion && layout.animate !== false
      // Tuned fcose (production, M1.5): a spectral start, which samples Math.random. fcose 2.2 has no seed
      // option, so Math.random is seeded around the synchronous compute in run() (animation only tweens to the
      // computed positions afterwards). Non-pinned nodes also start from seeded positions, so an animated run
      // tweens from a reproducible start instead of the origin.
      const fixedIds = new Set(fixed.map((f) => f.nodeId))
      // Centred grid when the feature layer ranks or groups nodes (power / interest, company): the most
      // important in the middle, the rest around them with each group's members side by side; no overlap,
      // deterministic. Pinned nodes keep their place. Without any rank or group the tuned fcose layout runs.
      const arranged = [...wantNodes.values()].some((n) => n.layoutRank !== undefined || n.layoutGroup !== undefined)
      const grid = arranged
        ? gridLayout(
            cy.nodes().filter((n) => !fixedIds.has(n.id())).map((n) => {
              const source = wantNodes.get(n.id())
              const showsLabel = source && !source.hub && !source.look?.hideLabel
              return {
                id: n.id(),
                rank: source?.layoutRank,
                group: source?.layoutGroup,
                width: n.width(),
                height: n.height(),
                // Rough one-line label width (labels are capped at MAX_LABEL_GRAPHEMES).
                labelWidth: showsLabel ? nodeLabel(source).length * 6.5 : 0,
              }
            }),
            cy.edges().map((e) => ({ source: e.source().id(), target: e.target().id() })),
          )
        : undefined
      if (!grid) {
        const start = seededPositions(
          cy.nodes().map((n) => n.id()).filter((id) => !fixedIds.has(id)),
          layout.seed ?? 0,
        )
        cy.batch(() => {
          for (const [id, p] of Object.entries(start)) cy.getElementById(id).position(p)
        })
      }
      cy.batch(() => {
        for (const f of fixed) cy.getElementById(f.nodeId).position(f.position)
      })
      const run = grid ? cy.layout({
        name: "preset",
        positions: (n: cytoscape.NodeSingular) => grid[n.id()] ?? n.position(),
        animate,
        animationDuration: 400,
        fit: true,
        padding: FIT_PADDING,
      } as unknown as cytoscape.LayoutOptions) : cy.layout({
        name: "fcose",
        ...fcoseProfile(cy.nodes().length),
        animate,
        animationDuration: 400,
        fit: true,
        padding: FIT_PADDING,
        packComponents: false,
        idealEdgeLength: () => 110,
        nodeRepulsion: () => 9000,
        fixedNodeConstraint: fixed.length ? fixed : undefined,
      } as unknown as cytoscape.LayoutOptions)
      // Replace before stopping: the superseded run's layoutstop then sees it is stale and reports nothing.
      const previous = runningLayout.current
      runningLayout.current = run
      previous?.stop()
      layoutRan.current = true
      let t0 = 0
      const token = layout.runToken
      let restoreRandom = () => {}
      run.one("layoutstop", () => {
        // Without animation fcose computes and applies synchronously inside run(): this is the compute time.
        const computeMs = animate ? undefined : Math.round(performance.now() - t0)
        // fcose has computed: give Math.random back before fit and the callbacks run.
        restoreRandom()
        if (runningLayout.current !== run || cyRef.current !== cy) return
        runningLayout.current = null
        cy.fit(undefined, FIT_PADDING)
        const delta: Record<string, StoredPosition> = {}
        cy.nodes().forEach((node) => {
          delta[node.id()] = { ...roundPos(node.position()), ...(positions[node.id()]?.pinned ? { pinned: true } : {}) }
        })
        latest.current.on.positionsChanged(delta)
        latest.current.on.layoutDone?.({ runToken: token, ...(computeMs === undefined ? {} : { ms: computeMs }) })
      })
      t0 = performance.now()
      restoreRandom = seedMathRandom(layout.seed ?? 0)
      try {
        run.run()
      } finally {
        restoreRandom()
      }
      return
    }
    if (runLayout) {
      lastRunToken.current = layout.runToken
      // Nothing to lay out (empty view, or a non-organic strategy): the run is done.
      latest.current.on.layoutDone?.({ runToken: layout.runToken })
    }

    if (added.length) {
      const fixedPositions: Record<string, Point> = {}
      cy.nodes().forEach((node) => {
        if (!added.includes(node.id())) fixedPositions[node.id()] = node.position()
      })
      const placed = placeIncremental({
        positions: fixedPositions,
        nodeIds: cy.nodes().map((n) => n.id()),
        edges: cy.edges().map((e) => ({ source: e.source().id(), target: e.target().id() })),
      })
      const delta: Record<string, StoredPosition> = {}
      cy.batch(() => {
        for (const [id, p] of Object.entries(placed)) {
          cy.getElementById(id).position(p)
          delta[id] = roundPos(p)
        }
      })
      if (Object.keys(delta).length) on.positionsChanged(delta)
    }
    if (fitRequested) cy.fit(undefined, FIT_PADDING)
  }, [elements, layout.runToken, layout.fitRevision, layout.strategy, layout.seed, layout.animate, maxVisible])

  // Positions pushed from outside (e.g. restored session); only moves nodes whose stored position differs.
  const { positions } = props
  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    cy.batch(() => {
      for (const [id, p] of Object.entries(positions)) {
        const node = cy.getElementById(id)
        if (node.empty() || !node.isNode()) continue
        const cur = node.position()
        if (Math.abs(cur.x - p.x) > 0.5 || Math.abs(cur.y - p.y) > 0.5) node.position({ x: p.x, y: p.y })
        node.toggleClass("pinned", Boolean(p.pinned))
      }
    })
  }, [positions])

  // Controlled selection and keyboard-active element.
  const { selection, activeId } = props
  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    const selected = new Set(selection)
    cy.batch(() => {
      cy.elements().forEach((ele) => {
        ele.toggleClass("is-selected", selected.has(ele.id()))
        ele.toggleClass("is-active", ele.id() === activeId)
      })
    })
  }, [selection, activeId, elements, maxVisible])

  // Overlays: highlight, path dimming and halos (visual only). Views that never set overlays
  // (the CP3 graph page) skip the per-element pass entirely.
  const { overlays } = props
  const overlaysApplied = useRef(false)
  useEffect(() => {
    const cy = cyRef.current
    if (!cy || (!overlays && !overlaysApplied.current)) return
    applyOverlays(cy, overlays)
    overlaysApplied.current = Boolean(overlays)
  }, [overlays, elements, maxVisible])

  useImperativeHandle(
    ref,
    () => ({
      fit: (ids) => {
        const cy = cyRef.current
        if (!cy) return
        const eles = ids?.length ? ids.reduce((acc, id) => acc.union(cy.getElementById(id)), cy.collection()) : cy.elements()
        cy.animate({ fit: { eles, padding: FIT_PADDING } }, { duration: 200 })
      },
      center: (id) => {
        const cy = cyRef.current
        const node = cy?.getElementById(id)
        if (cy && node?.nonempty()) cy.animate({ center: { eles: node } }, { duration: 200 })
      },
      screenPositionOf: (id) => {
        const node = cyRef.current?.getElementById(id)
        if (!node || node.empty()) return null
        return node.renderedPosition()
      },
      zoomBy: (factor) => {
        const cy = cyRef.current
        if (!cy) return
        const level = Math.min(cy.maxZoom(), Math.max(cy.minZoom(), cy.zoom() * factor))
        cy.zoom({ level, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } })
      },
      nodePositions: () => {
        const out: Record<string, Point> = {}
        cyRef.current?.nodes().forEach((node) => {
          if (!node.hasClass("eh-ghost-node")) out[node.id()] = { ...node.position() }
        })
        return out
      },
      // fcose runs on the main thread (M1.5 decision 1: no worker at the app's 300-node cap).
      layoutCompute: () => (layoutRan.current ? "main" : "n/a"),
      snapshot: () => snapshotOf(cyRef.current),
    }),
    [],
  )

  // Inline style (set through the CSSOM, allowed by a strict style-src): the container class rule from
  // public/cytoscape-container.css (`position: relative`, linked in index.html so Cytoscape never injects a
  // <style>) would beat a utility class.
  return (
    <>
      <div ref={container} data-testid="graph-canvas-surface" style={{ position: "absolute", inset: 0 }} />
      <div ref={badgeLayer} aria-hidden style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none" }} />
    </>
  )
}
