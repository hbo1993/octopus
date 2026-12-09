import cytoscape, { type Core, type EdgeHandlesInstance, type ElementDefinition, type Layouts, type NodeSingular } from "cytoscape"
import edgehandles from "cytoscape-edgehandles"
import fcose from "cytoscape-fcose"
import { useEffect, useImperativeHandle, useRef, type Ref } from "react"

import type { Point } from "../geometry"
import { placeIncremental } from "../incremental"
import { seededPositions } from "../seed"
import type { StoredPosition } from "../positions"
import type { CanvasEdge, CanvasNode, GraphCanvasHandle, GraphCanvasProps } from "../types"
import { buildStylesheet, readCanvasTheme } from "./style"

let registered = false
function register() {
  if (registered) return
  cytoscape.use(fcose)
  cytoscape.use(edgehandles)
  registered = true
}

/** Generous padding so labels (drawn below nodes) stay inside the canvas after fit. */
const FIT_PADDING = 72

function nodeData(n: CanvasNode) {
  return { id: n.id, label: n.label, typeKey: n.typeKey, draft: n.isDraft, ...(n.color ? { color: n.color } : {}) }
}

function edgeData(e: CanvasEdge) {
  return { id: e.id, source: e.source, target: e.target, label: e.label, symmetric: e.symmetric }
}

function sameData(current: Record<string, unknown>, next: Record<string, unknown>) {
  return Object.entries(next).every(([k, v]) => current[k] === v) && (next.color !== undefined || current.color === undefined)
}

function roundPos(p: Point) {
  return { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 }
}

/**
 * Cytoscape.js implementation of the GraphCanvas contract. Diffs elements and patches in place;
 * runs a layout only when `layout.runToken` changes; otherwise places new nodes incrementally
 * without moving existing ones. Selection is fully controlled by props (Cytoscape's own selection is off).
 */
export function CytoscapeCanvas({ ref, ...props }: GraphCanvasProps & { ref?: Ref<GraphCanvasHandle> }) {
  const container = useRef<HTMLDivElement>(null)
  const cyRef = useRef<Core | null>(null)
  const ehRef = useRef<EdgeHandlesInstance | null>(null)
  const latest = useRef(props)
  const lastRunToken = useRef<number | undefined>(undefined)
  const runningLayout = useRef<Layouts | null>(null)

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
      style: buildStylesheet(readCanvasTheme()),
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
      const shift = (event.originalEvent as MouseEvent | undefined)?.shiftKey
      on.select(shift ? (selection.includes(id) ? selection.filter((s) => s !== id) : [...selection, id]) : [id])
    })
    cy.on("dbltap", "node", (event) => latest.current.on.activate(event.target.id()))
    cy.on("mouseover", "edge", (event) => event.target.addClass("hover"))
    cy.on("mouseout", "edge", (event) => event.target.removeClass("hover"))
    cy.on("dragfree", "node", (event) => {
      const node = event.target as NodeSingular
      if (!latest.current.interaction.dragPin) return
      node.addClass("pinned")
      latest.current.on.positionsChanged({ [node.id()]: { ...roundPos(node.position()), pinned: true } })
    })
    // Drag-to-connect: never keep the library's edge — the page opens the choice picker and the server decides.
    cy.on("ehcomplete", (_event, ...args: unknown[]) => {
      const [source, target, added] = args as [NodeSingular, NodeSingular, { remove(): void }]
      added.remove()
      latest.current.on.connectRequest(source.id(), target.id())
    })

    // Theme: restyle (no re-layout) when the root's class/style changes.
    const observer = new MutationObserver(() => cy.style(buildStylesheet(readCanvasTheme())))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] })
    // Keep the viewport centre fixed when panels open/close, so the user's context doesn't slide off-canvas.
    let size = { w: el.clientWidth, h: el.clientHeight }
    const resize = new ResizeObserver(() => {
      const next = { w: el.clientWidth, h: el.clientHeight }
      cy.resize()
      if (size.w > 0 && size.h > 0) cy.panBy({ x: (next.w - size.w) / 2, y: (next.h - size.h) / 2 })
      size = next
    })
    resize.observe(el)

    return () => {
      observer.disconnect()
      resize.disconnect()
      // StrictMode (dev) unmounts and remounts with a fresh instance: stop the old layout so its
      // layoutstop can't report stale positions, and forget the run token so the new instance lays out.
      runningLayout.current?.stop()
      runningLayout.current = null
      lastRunToken.current = undefined
      ehRef.current?.destroy()
      ehRef.current = null
      cy.destroy()
      cyRef.current = null
    }
  }, [])

  // Interaction: drag-pin and drag-to-connect.
  const { connect, connectMode, dragPin } = props.interaction
  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    cy.autoungrabify(!dragPin)
    if (connect && !ehRef.current) {
      ehRef.current = cy.edgehandles({
        canConnect: (source, target) => latest.current.interaction.canConnect?.(source.id(), target.id()) ?? true,
        edgeParams: () => ({}),
        hoverDelay: 120,
        snap: true,
        snapThreshold: 30,
      })
    }
    if (!connect && ehRef.current) {
      ehRef.current.destroy()
      ehRef.current = null
    }
    if (ehRef.current) {
      if (connectMode) ehRef.current.enableDrawMode()
      else ehRef.current.disableDrawMode()
    }
  }, [connect, connectMode, dragPin])

  // Elements diff + layout.
  const { elements, layout } = props
  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    const { positions, on } = latest.current
    const wantNodes = new Map(elements.nodes.map((n) => [n.id, n]))
    const wantEdges = new Map(elements.edges.map((e) => [e.id, e]))
    const added: string[] = []

    cy.batch(() => {
      cy.elements().forEach((ele) => {
        const id = ele.id()
        if (ele.hasClass("eh-preview") || ele.hasClass("eh-ghost")) return
        if (ele.isNode() ? !wantNodes.has(id) : !wantEdges.has(id)) cy.remove(ele)
      })
      const toAdd: ElementDefinition[] = []
      for (const n of elements.nodes) {
        const existing = cy.getElementById(n.id)
        const data = nodeData(n)
        if (existing.nonempty()) {
          if (!sameData(existing.data(), data)) existing.data(data)
          if (!n.color) existing.removeData("color")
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
          if (!sameData(existing.data(), data)) existing.data(data)
          continue
        }
        toAdd.push({ group: "edges", data })
      }
      if (toAdd.length) cy.add(toAdd)
    })

    const runLayout = layout.runToken !== undefined && layout.runToken !== lastRunToken.current
    if (runLayout && layout.strategy === "organic" && cy.nodes().length > 0) {
      lastRunToken.current = layout.runToken
      const fixed = Object.entries(positions)
        .filter(([id, p]) => p.pinned && wantNodes.has(id))
        .map(([nodeId, p]) => ({ nodeId, position: { x: p.x, y: p.y } }))
      const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false
      // Reproducible: fcose 2.2 has no seed option, so start non-pinned nodes from seeded positions
      // and run with randomize: false (requires quality "default" or "proof").
      const fixedIds = new Set(fixed.map((f) => f.nodeId))
      const start = seededPositions(
        cy.nodes().map((n) => n.id()).filter((id) => !fixedIds.has(id)),
        layout.seed ?? 0,
      )
      cy.batch(() => {
        for (const [id, p] of Object.entries(start)) cy.getElementById(id).position(p)
        for (const f of fixed) cy.getElementById(f.nodeId).position(f.position)
      })
      const run = cy.layout({
        name: "fcose",
        quality: "default",
        randomize: false,
        animate: !reduceMotion,
        animationDuration: 400,
        fit: true,
        padding: FIT_PADDING,
        packComponents: false,
        nodeDimensionsIncludeLabels: true,
        idealEdgeLength: () => 110,
        nodeRepulsion: () => 9000,
        fixedNodeConstraint: fixed.length ? fixed : undefined,
      } as cytoscape.LayoutOptions)
      runningLayout.current?.stop()
      runningLayout.current = run
      run.one("layoutstop", () => {
        if (runningLayout.current !== run || cyRef.current !== cy) return
        runningLayout.current = null
        cy.fit(undefined, FIT_PADDING)
        const delta: Record<string, StoredPosition> = {}
        cy.nodes().forEach((node) => {
          delta[node.id()] = { ...roundPos(node.position()), ...(positions[node.id()]?.pinned ? { pinned: true } : {}) }
        })
        latest.current.on.positionsChanged(delta)
      })
      run.run()
      return
    }
    if (runLayout) lastRunToken.current = layout.runToken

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
  }, [elements, layout.runToken, layout.strategy, layout.seed])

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
  }, [selection, activeId, elements])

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
    }),
    [],
  )

  // Inline style: Cytoscape injects `.__________cytoscape_container { position: relative }`, which would beat a utility class.
  return <div ref={container} data-testid="graph-canvas-surface" style={{ position: "absolute", inset: 0 }} />
}
