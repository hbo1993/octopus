import "@xyflow/react/dist/base.css"
import "./reactflow.css"

import { ReactFlow, ReactFlowProvider, useReactFlow, type Connection, type EdgeTypes, type NodeTypes, type OnNodesChange } from "@xyflow/react"
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type Ref } from "react"

import { overlaySets } from "../overlays"
import type { Point } from "../geometry"
import { placeIncremental } from "../incremental"
import type { StoredPosition } from "../positions"
import { seededPositions } from "../seed"
import type { CanvasNode, GraphCanvasHandle, GraphCanvasProps } from "../types"
import { OntologyEdge } from "./edges/OntologyEdge"
import { associationSpec, edgeSpec, parallelIndex, type EdgeSpec, type OntologyEdge as FlowEdge, type OntologyNode as FlowNode } from "./elements"
import { connectionValidator, EdgeGlyphClickContext, NodeInteractionContext, type NodeInteraction } from "./interaction"
import { createLayoutRunner, type LayoutRunner } from "./layoutRunner"
import { FlowModel } from "./model"
import { OntologyNode } from "./nodes/OntologyNode"

const nodeTypes: NodeTypes = { ontology: OntologyNode }
const edgeTypes: EdgeTypes = { ontology: OntologyEdge }

/**
 * React Flow's built-in instruction texts ("Press enter or space to select a node. Press delete…") and
 * keyboard-move announcements describe its own keyboard model, which is off here; blank them.
 */
const ARIA_LABELS = {
  "node.a11yDescription.default": "",
  "node.a11yDescription.keyboardDisabled": "",
  "node.a11yDescription.ariaLiveMessage": () => "",
  "edge.a11yDescription.default": "",
}

/** Same padding as the Cytoscape implementation, so labels stay inside after fit. */
const FIT_PADDING = "72px"
const MIN_ZOOM = 0.15
const MAX_ZOOM = 3
/** Above this many nodes, React Flow mounts only elements intersecting the viewport (unless the bench-only cullOffscreen prop says otherwise). */
const CULL_ABOVE = 150

type AssociationNode = CanvasNode & { association: NonNullable<CanvasNode["association"]> }

const round = (v: number) => Math.round(v * 10) / 10

/**
 * React Flow implementation of the GraphCanvas contract (M1.1 spike, UI_DESIGN §5). Node model
 * positions live in a canvas-local store (layout state, never element data); React Flow nodes are
 * derived per render and keep their identity when unchanged, so only changed nodes re-render.
 * The organic layout (d3-force in a Web Worker) runs only when `layout.runToken` changes; otherwise
 * new nodes are placed incrementally without moving existing ones. Selection is controlled by props.
 */
/** Bench-only extras (M1.1 control runs), kept out of the shared GraphCanvasProps contract. */
interface ReactFlowExtras {
  /** Force viewport culling on/off (bench `&cull=0|1`); undefined = cull above CULL_ABOVE nodes. */
  cullOffscreen?: boolean
}

export function ReactFlowCanvas({ ref, ...props }: GraphCanvasProps & ReactFlowExtras & { ref?: Ref<GraphCanvasHandle> }) {
  return (
    <ReactFlowProvider>
      <FlowCanvas handleRef={ref} {...props} />
    </ReactFlowProvider>
  )
}

function FlowCanvas({ handleRef, ...props }: GraphCanvasProps & ReactFlowExtras & { handleRef?: Ref<GraphCanvasHandle> }) {
  const rf = useReactFlow<FlowNode, FlowEdge>()
  const container = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  const [model] = useState(() => new FlowModel())
  const version = useSyncExternalStore(model.subscribe, model.getVersion)
  const lastRunToken = useRef<number | undefined>(undefined)
  const runner = useRef<LayoutRunner | null>(null)
  const pendingReport = useRef<{ delta: Record<string, StoredPosition>; computeMs: number; runToken?: number } | null>(null)
  const box = useRef<Set<string> | null>(null)
  const compute = useRef<"worker" | "main" | "n/a">("n/a")

  useEffect(() => {
    latest.current = props
  })

  // Worker lifetime. StrictMode (dev) unmounts/remounts: drop in-flight answers and forget the run token
  // so the remounted canvas lays out again.
  useEffect(() => {
    const r = createLayoutRunner()
    runner.current = r
    r.start()
    return () => {
      r.dispose({ park: latest.current.layout.profile === "fast" })
      runner.current = null
      model.cancelRequests()
      lastRunToken.current = undefined
    }
  }, [model])

  const { elements, layout, selection, activeId, overlays, interaction, positions } = props
  const maxVisible = props.lod?.maxVisible
  const labelZoomThreshold = props.lod?.labelZoomThreshold
  const cullOffscreen = props.cullOffscreen

  // What is drawn: plain nodes (capped by lod.maxVisible in element order), edges between them, and
  // collapsed associations whose two participants are drawn.
  const view = useMemo(() => {
    const plain = elements.nodes.filter((n) => !n.association)
    const nodes = plain.slice(0, maxVisible ?? plain.length)
    const ids = new Set(nodes.map((n) => n.id))
    const specs: EdgeSpec[] = []
    for (const e of elements.edges) if (ids.has(e.source) && ids.has(e.target)) specs.push(edgeSpec(e))
    for (const n of elements.nodes) {
      if (n.association && ids.has(n.association.sourceId) && ids.has(n.association.targetId)) specs.push(associationSpec(n as AssociationNode))
    }
    return { nodes, ids, specs, parallel: parallelIndex(specs) }
  }, [elements, maxVisible])

  // Elements diff + layout.
  useEffect(() => {
    const { positions, on } = latest.current
    let changed = false
    for (const id of model.ids()) {
      if (!view.ids.has(id)) changed = model.delete(id) || changed
    }
    const added: string[] = []
    for (const n of view.nodes) {
      if (model.has(n.id)) continue
      const p = positions[n.id]
      if (p) {
        model.set(n.id, p)
        changed = true
      } else added.push(n.id)
    }

    const runLayout = layout.runToken !== undefined && layout.runToken !== lastRunToken.current
    if (runLayout && layout.strategy === "organic" && view.nodes.length > 0) {
      lastRunToken.current = layout.runToken
      const nodeIds = view.nodes.map((n) => n.id)
      const fixed: Record<string, Point> = {}
      for (const id of nodeIds) {
        const p = positions[id]
        if (p?.pinned) fixed[id] = { x: p.x, y: p.y }
      }
      const seed = layout.seed ?? 0
      // Show the seeded start until the worker answers (fcose likewise starts from seeded positions).
      const start = seededPositions(
        nodeIds.filter((id) => !fixed[id]),
        seed,
      )
      for (const id of nodeIds) model.set(id, fixed[id] ?? start[id])
      model.commit()
      const requestId = model.nextRequest()
      const token = layout.runToken
      void runner.current
        ?.run({ requestId, nodeIds, edges: view.specs.map((e) => [e.source, e.target]), fixed, seed, profile: layout.profile })
        .then((res) => {
          if (!model.isCurrentRequest(res.requestId)) return
          compute.current = runner.current?.usesWorker() ? "worker" : "main"
          // Diagnostic for the bench: simulation time inside the worker vs. the end-to-end layoutMs.
          container.current?.setAttribute("data-layout-compute", `${res.computeMs}ms/${res.ticks}ticks/${compute.current}`)
          const pinned = latest.current.positions
          for (const [id, p] of Object.entries(res.positions)) if (model.has(id)) model.set(id, p)
          const delta: Record<string, StoredPosition> = {}
          for (const [id, p] of model.entries()) delta[id] = { x: p.x, y: p.y, ...(pinned[id]?.pinned ? { pinned: true } : {}) }
          pendingReport.current = { delta, computeMs: res.computeMs, runToken: token }
          model.commit()
        })
      return
    }
    if (runLayout) {
      lastRunToken.current = layout.runToken
      // Nothing to lay out (empty view, or a non-organic strategy): the run is done.
      on.layoutDone?.({ runToken: layout.runToken })
    }

    if (added.length) {
      const placed = placeIncremental({ positions: model.snapshot(), nodeIds: view.nodes.map((n) => n.id), edges: view.specs })
      const delta: Record<string, StoredPosition> = {}
      for (const [id, p] of Object.entries(placed)) {
        model.set(id, p)
        delta[id] = { x: p.x, y: p.y }
      }
      model.commit()
      if (Object.keys(delta).length) on.positionsChanged(delta)
      return
    }
    if (changed) model.commit()
  }, [model, view, layout.runToken, layout.strategy, layout.seed, layout.profile])

  // A finished organic layout is reported once its positions are committed to React Flow and the
  // viewport is fitted (like Cytoscape: positions applied, cy.fit, then the report).
  useEffect(() => {
    const report = pendingReport.current
    if (!report) return
    pendingReport.current = null
    void rf.fitView({ padding: FIT_PADDING, maxZoom: MAX_ZOOM, minZoom: MIN_ZOOM }).finally(() => {
      latest.current.on.positionsChanged(report.delta)
      latest.current.on.layoutDone?.({ runToken: report.runToken, ms: report.computeMs })
    })
  }, [version, rf])

  // Positions pushed from outside (e.g. restored session): only moves nodes whose stored position differs.
  useEffect(() => {
    let changed = false
    for (const [id, p] of Object.entries(positions)) {
      const cur = model.get(id)
      if (!cur) continue
      if (Math.abs(cur.x - p.x) > 0.5 || Math.abs(cur.y - p.y) > 0.5) {
        model.set(id, p)
        changed = true
      }
    }
    if (changed) model.commit()
  }, [model, positions])

  // Derived React Flow nodes/edges (identity kept for unchanged elements; see FlowModel).
  const sets = useMemo(() => overlaySets(overlays, view.specs), [overlays, view.specs])
  const selected = useMemo(() => new Set(selection), [selection])
  const dragPin = interaction.dragPin
  const derived = useMemo(
    () => ({ selected, pinned: (id: string) => Boolean(positions[id]?.pinned), activeId, sets, draggable: dragPin }),
    [selected, positions, activeId, sets, dragPin],
  )
  // `version` is the position store's snapshot: positions changed → recompute.
  const nodes = useMemo(() => {
    void version
    return model.flowNodes(view.nodes, derived)
  }, [model, version, view.nodes, derived])
  const edges = useMemo(() => {
    void version
    return model.flowEdges(view.specs, view.parallel, derived)
  }, [model, version, view.specs, view.parallel, derived])

  const onNodesChange: OnNodesChange<FlowNode> = useCallback(
    (changes) => {
      let moved = false
      for (const c of changes) {
        if (c.type === "position" && c.position) {
          model.set(c.id, c.position)
          moved = true
        } else if (c.type === "select" && box.current) {
          // Lasso: collect what the selection box covers; the selection itself stays controlled.
          if (c.selected) box.current.add(c.id)
          else box.current.delete(c.id)
        }
      }
      if (moved) model.commit()
    },
    [model],
  )

  const toggleOrSelect = useCallback((id: string, event: MouseEvent) => {
    const { selection, on } = latest.current
    on.select(event.shiftKey || event.metaKey || event.ctrlKey ? (selection.includes(id) ? selection.filter((s) => s !== id) : [...selection, id]) : [id])
  }, [])

  const isValidConnection = useCallback(
    (c: Pick<Connection, "source" | "target">) => connectionValidator(() => latest.current.interaction.canConnect)(c),
    [],
  )
  const canConnect = useCallback((s: string, t: string) => isValidConnection({ source: s, target: t }), [isValidConnection])
  const nodeInteraction = useMemo<NodeInteraction>(
    () => ({ connect: interaction.connect, connectMode: Boolean(interaction.connectMode), canConnect }),
    [interaction.connect, interaction.connectMode, canConnect],
  )

  // Level of detail: one attribute on the container, toggled on viewport moves (no React re-render).
  const applyLod = useCallback(
    (zoom: number) => {
      const el = container.current
      if (!el) return
      const low = Boolean(labelZoomThreshold) && zoom < (labelZoomThreshold ?? 0)
      if ((el.dataset.lod === "low") !== low) el.dataset.lod = low ? "low" : "normal"
    },
    [labelZoomThreshold],
  )
  useEffect(() => applyLod(rf.getZoom()), [applyLod, rf])

  // React Flow hard-codes role="application" on its wrapper (not overridable by props) and labels edges
  // with raw ids ("Edge from n1 to n2", role=img). The GraphCanvas widget is the one application region:
  // it owns the keyboard model and live region, and the accessible list is the screen-reader path, so
  // the library's DOM is presentational and hidden from assistive tech (as Cytoscape's canvas is).
  // With disableKeyboardA11y React Flow renders no aria-live region; its hidden instruction texts are blanked
  // through ariaLabelConfig (ARIA_LABELS).
  useEffect(() => {
    const wrapper = container.current?.querySelector(".react-flow")
    wrapper?.setAttribute("role", "presentation")
    wrapper?.setAttribute("aria-hidden", "true")
  })

  // Keep the viewport centre fixed when panels open/close, so the user's context doesn't slide off-canvas.
  useEffect(() => {
    const el = container.current
    if (!el) return
    let size = { w: el.clientWidth, h: el.clientHeight }
    const resize = new ResizeObserver(() => {
      const next = { w: el.clientWidth, h: el.clientHeight }
      if (size.w > 0 && size.h > 0 && (next.w !== size.w || next.h !== size.h)) {
        const vp = rf.getViewport()
        void rf.setViewport({ x: vp.x + (next.w - size.w) / 2, y: vp.y + (next.h - size.h) / 2, zoom: vp.zoom })
      }
      size = next
    })
    resize.observe(el)
    return () => resize.disconnect()
  }, [rf])

  useImperativeHandle(
    handleRef,
    () => ({
      fit: (ids) => {
        void rf.fitView({ padding: FIT_PADDING, duration: 200, minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM, ...(ids?.length ? { nodes: ids.map((id) => ({ id })) } : {}) })
      },
      center: (id) => {
        const p = model.get(id)
        if (p) void rf.setCenter(p.x, p.y, { zoom: rf.getZoom(), duration: 200 })
      },
      screenPositionOf: (id) => {
        const p = model.get(id)
        if (!p) return null
        const vp = rf.getViewport()
        return { x: p.x * vp.zoom + vp.x, y: p.y * vp.zoom + vp.y }
      },
      zoomBy: (factor) => {
        void rf.zoomTo(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, rf.getZoom() * factor)))
      },
      nodePositions: () => model.snapshot(),
      layoutCompute: () => compute.current,
    }),
    [rf, model],
  )

  return (
    <div ref={container} className="oc-flow" data-testid="graph-canvas-surface" style={{ position: "absolute", inset: 0 }}>
      <NodeInteractionContext value={nodeInteraction}>
        <EdgeGlyphClickContext value={toggleOrSelect}>
          <ReactFlow<FlowNode, FlowEdge>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            nodeOrigin={[0.5, 0.5]}
            minZoom={MIN_ZOOM}
            maxZoom={MAX_ZOOM}
            onlyRenderVisibleElements={cullOffscreen ?? view.nodes.length > CULL_ABOVE}
            onNodesChange={onNodesChange}
            onNodeClick={(event, node) => toggleOrSelect(node.id, event)}
            onNodeContextMenu={(event, node) => {
              const open = latest.current.on.nodeMenu
              if (!open) return
              event.preventDefault()
              open(node.id, { x: event.clientX, y: event.clientY })
            }}
            onEdgeClick={(event, edge) => toggleOrSelect(edge.id, event)}
            onPaneClick={() => latest.current.on.select([])}
            onNodeDoubleClick={(_, node) => latest.current.on.activate(node.id)}
            onNodeMouseEnter={(_, node) => latest.current.on.hover?.(node.id)}
            onNodeMouseLeave={() => latest.current.on.hover?.(null)}
            onNodeDragStop={(_, __, dragged) => {
              if (!latest.current.interaction.dragPin) return
              const delta: Record<string, StoredPosition> = {}
              for (const n of dragged) {
                const p = model.get(n.id) ?? n.position
                delta[n.id] = { x: round(p.x), y: round(p.y), pinned: true }
              }
              const { on } = latest.current
              const commitMove = on.nodesMoved ?? on.positionsChanged
              commitMove(delta)
            }}
            onSelectionStart={() => {
              box.current = new Set()
            }}
            onSelectionEnd={() => {
              const ids = box.current
              box.current = null
              if (!ids?.size) return
              model.invalidateNodes(ids)
              const { selection, on } = latest.current
              on.select([...new Set([...selection, ...ids])])
            }}
            // Drag-to-connect never adds an edge: the page opens its type picker and the server decides.
            onConnect={(c) => latest.current.on.connectRequest(c.source, c.target)}
            isValidConnection={isValidConnection}
            nodesConnectable={interaction.connect}
            connectOnClick={false}
            connectionRadius={28}
            nodesDraggable={dragPin}
            elementsSelectable
            selectNodesOnDrag={false}
            selectionKeyCode={interaction.lasso ? "Shift" : null}
            multiSelectionKeyCode={null}
            deleteKeyCode={null}
            panActivationKeyCode={null}
            // The GraphCanvas widget owns focus and the keyboard model (shared keyboard.ts / geometry.ts).
            disableKeyboardA11y
            ariaLabelConfig={ARIA_LABELS}
            nodesFocusable={false}
            edgesFocusable={false}
            zoomOnDoubleClick={false}
            elevateNodesOnSelect={false}
            elevateEdgesOnSelect={false}
            onMove={(_, vp) => applyLod(vp.zoom)}
            // React Flow's default attribution is a focusable link inside the aria-hidden wrapper; hide it (MIT
            // licence allows it) and credit the library as plain, non-focusable text below instead.
            proOptions={{ hideAttribution: true }}
          />
        </EdgeGlyphClickContext>
      </NodeInteractionContext>
      <span className="oc-flow-credit">Graph rendering: React Flow</span>
    </div>
  )
}
