import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react"

import type { BenchDataset } from "../../bench/types"
import { useTheme } from "@/app/theme"
import { Button } from "@/components/ui/button"
import { GraphCanvas, type GraphCanvasHandle, type KeyCommand } from "@/graph/GraphCanvas"
import type { Point } from "@/graph/geometry"
import type { StoredPosition } from "@/graph/positions"
import { seedFromString } from "@/graph/seed"
import type { GraphElements, GraphLayout, GraphOverlays } from "@/graph/types"

import { DATASETS, LIBS, loadDataset, parseBenchSearch, withSearch, type BenchParams } from "./params"
import { installBenchHooks, liveStreamStep, maxDisplacement, shortestPath, syntheticAdditions, type OctopusBench } from "./benchHooks"
import { renderedCounts, toCanvasElements } from "./styleMap"

/**
 * Dev-only canvas benchmark page (UI_DESIGN §5). Renders a synthetic fixture through GraphCanvas and
 * exposes `window.__octopusBench` for the Playwright runner. Registered only when import.meta.env.DEV,
 * so neither this module nor the fixtures reach the production build.
 */

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

/**
 * React Flow mounts DOM only for elements in the viewport (onlyRenderVisibleElements), so its
 * honest "visible" count is the mounted DOM. Cytoscape draws every element to one canvas (no DOM count).
 */
function domCounts(lib: BenchParams["lib"]): { domNodes?: number; domEdges?: number } {
  if (lib !== "reactflow") return {}
  return {
    domNodes: document.querySelectorAll(".react-flow__node").length,
    domEdges: document.querySelectorAll(".react-flow__edge").length,
  }
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()))

export function BenchPage() {
  const params = useMemo(() => parseBenchSearch(window.location.search), [])
  const { setPreference } = useTheme()
  useEffect(() => {
    if (params.theme) setPreference(params.theme)
  }, [params.theme, setPreference])

  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      <BenchCanvas params={params} />
    </div>
  )
}

function BenchToolbar({ params, children }: { params: BenchParams; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b bg-card px-3 py-2 text-sm">
      <strong className="font-heading text-xs uppercase tracking-wide">Graph bench</strong>
      <label className="flex items-center gap-1">
        Library
        <select
          className="rounded border bg-background px-1 py-0.5"
          value={params.lib}
          onChange={(e) => window.location.assign(withSearch({ lib: e.target.value }))}
        >
          {LIBS.map((l) => (
            <option key={l}>{l}</option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-1">
        Dataset
        <select
          className="rounded border bg-background px-1 py-0.5"
          value={params.dataset}
          onChange={(e) => window.location.assign(withSearch({ dataset: e.target.value }))}
        >
          {DATASETS.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
      </label>
      {children}
    </div>
  )
}

interface LayoutTimes {
  cold: number | null
  warm: number | null
}

interface PositionWaiter {
  ids: Set<string>
  resolve(): void
}

function BenchCanvas({ params }: { params: BenchParams }) {
  const { resolved, setPreference } = useTheme()
  const handle = useRef<GraphCanvasHandle>(null)
  const surface = useRef<HTMLDivElement>(null)
  const [dataset, setDataset] = useState<BenchDataset | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [elements, setElements] = useState<GraphElements>({ nodes: [], edges: [] })
  const [positions, setPositions] = useState<Record<string, StoredPosition>>({})
  // Both libraries lay out without animation on the bench, so layout times are comparable.
  const [layout, setLayout] = useState<GraphLayout>({ strategy: "organic", animate: false })
  const [selection, setSelection] = useState<string[]>([])
  const [activeEdge, setActiveEdge] = useState<string | undefined>(undefined)
  const [overlays, setOverlays] = useState<GraphOverlays>({})
  const [layoutMs, setLayoutMs] = useState<LayoutTimes>({ cold: null, warm: null })
  const [displacement, setDisplacement] = useState<number | null>(null)
  const [streaming, setStreaming] = useState(false)
  const [announcement, setAnnouncement] = useState("")

  const elementsRef = useRef(elements)
  const layoutMsRef = useRef<LayoutTimes>({ cold: null, warm: null })
  const connects = useRef<[string, string][]>([])
  const layoutWaiter = useRef<{ t0: number; resolve(ms: number): void } | null>(null)
  const positionWaiters = useRef<PositionWaiter[]>([])
  const addBatch = useRef(0)
  const streamTick = useRef(0)
  const timers = useRef(new Set<ReturnType<typeof setInterval>>())
  const [ready] = useState(() => deferred<void>())

  useEffect(() => {
    elementsRef.current = elements
  }, [elements])
  useEffect(() => {
    const active = timers.current
    return () => active.forEach((t) => clearInterval(t))
  }, [])

  const startLayout = useCallback((): Promise<number> => {
    const done = deferred<number>()
    layoutWaiter.current = { t0: performance.now(), resolve: done.resolve }
    setLayout((l) => ({ ...l, runToken: (l.runToken ?? 0) + 1 }))
    return done.promise
  }, [])

  // The canvas is mounted (empty) before the data arrives, so StrictMode's dev double-mount cannot
  // run the first layout twice and inflate the measured layout time.
  useEffect(() => {
    let cancelled = false
    loadDataset(params.dataset)
      .then((ds) => {
        if (cancelled) return
        const els = toCanvasElements(ds, params.cap)
        elementsRef.current = els
        setDataset(ds)
        setElements(els)
        setLayout((l) => ({ ...l, seed: seedFromString(ds.focusId) }))
        void startLayout().then(() => ready.resolve())
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      cancelled = true
    }
  }, [params.dataset, params.cap, ready, startLayout])

  const onPositionsChanged = useCallback((delta: Record<string, StoredPosition>) => {
    setPositions((prev) => ({ ...prev, ...delta }))
    const keys = Object.keys(delta)
    const waiter = layoutWaiter.current
    // A finished organic layout reports every rendered node at once; incremental deltas only the new ones.
    if (waiter && keys.length >= renderedCounts(elementsRef.current).nodes) {
      layoutWaiter.current = null
      // Same end point for every library: the frame after the final positions were applied and painted
      // (the second rAF callback runs after the first paint that includes them).
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const ms = Math.round(performance.now() - waiter.t0)
          const prev = layoutMsRef.current
          // The first layout after load is "cold" (includes any remaining lazy chunk load and worker boot).
          const next = prev.cold === null ? { cold: ms, warm: null } : { ...prev, warm: ms }
          layoutMsRef.current = next
          setLayoutMs(next)
          waiter.resolve(ms)
        }),
      )
    }
    positionWaiters.current = positionWaiters.current.filter((w) => {
      for (const k of keys) w.ids.delete(k)
      if (w.ids.size > 0) return true
      w.resolve()
      return false
    })
  }, [])

  const waitForPositions = useCallback((ids: string[]) => {
    const done = deferred<void>()
    positionWaiters.current.push({ ids: new Set(ids), resolve: done.resolve })
    const timeout = new Promise<void>((_, reject) => setTimeout(() => reject(new Error("positions not reported")), 10_000))
    return Promise.race([done.promise, timeout])
  }, [])

  const addNodes = useCallback(
    async (n: number) => {
      if (!dataset) throw new Error("dataset not loaded")
      const before = handle.current?.nodePositions() ?? {}
      const add = syntheticAdditions(elementsRef.current, n, dataset.ontology, ++addBatch.current)
      const placed = waitForPositions(add.nodes.map((node) => node.id))
      const next = { nodes: [...elementsRef.current.nodes, ...add.nodes], edges: [...elementsRef.current.edges, ...add.edges] }
      elementsRef.current = next
      setElements(next)
      await placed
      // Let any animation or follow-up position sync settle before reading model positions.
      await nextFrame()
      await nextFrame()
      const maxDisplacementPx = maxDisplacement(before, handle.current?.nodePositions() ?? {})
      setDisplacement(maxDisplacementPx)
      return { maxDisplacementPx }
    },
    [dataset, waitForPositions],
  )

  const startLiveStream = useCallback(
    (perSecond: number, seconds: number) => {
      if (!dataset) return Promise.reject(new Error("dataset not loaded"))
      setStreaming(true)
      return new Promise<void>((resolve) => {
        const total = Math.max(1, Math.round(perSecond * seconds))
        let ticks = 0
        const timer = setInterval(() => {
          const step = liveStreamStep(elementsRef.current, streamTick.current++, dataset.ontology)
          elementsRef.current = step.elements
          setElements(step.elements)
          if (step.halo) setOverlays((o) => ({ ...o, halos: [step.halo!] }))
          if (++ticks >= total) {
            clearInterval(timer)
            timers.current.delete(timer)
            setStreaming(false)
            setOverlays((o) => ({ ...o, halos: [] }))
            resolve()
          }
        }, 1000 / perSecond)
        timers.current.add(timer)
      })
    },
    [dataset],
  )

  const highlightPath = useCallback((paths: string[][]) => setOverlays((o) => ({ ...o, paths, dimOthers: true })), [])

  const pathDemo = useCallback(() => {
    if (!dataset) return
    const els = elementsRef.current
    // From the focus to a node a few hops away (BFS order puts far nodes last).
    for (let i = Math.min(els.nodes.length - 1, 150); i > 0; i--) {
      const path = shortestPath(els, dataset.focusId, els.nodes[i].id)
      if (path && path.length >= 3 && path.length <= 5) {
        highlightPath([path])
        return
      }
    }
  }, [dataset, highlightPath])

  useEffect(() => {
    if (!dataset) return
    const api: OctopusBench = {
      ready: ready.promise,
      lib: params.lib,
      dataset: params.dataset,
      visibleCounts: () => ({
        nodes: Object.keys(handle.current?.nodePositions() ?? {}).length,
        edges: renderedCounts(elementsRef.current).edges,
        ...domCounts(params.lib),
      }),
      layoutMs: () => ({ cold: layoutMsRef.current.cold ?? 0, warm: layoutMsRef.current.warm }),
      layoutCompute: () => handle.current?.layoutCompute?.() ?? "n/a",
      connectRequests: () => [...connects.current],
      screenPositionOf: (id) => {
        const p = handle.current?.screenPositionOf(id)
        const box = surface.current?.getBoundingClientRect()
        return p && box ? { x: box.left + p.x, y: box.top + p.y } : null
      },
      runLayout: startLayout,
      addNodes,
      setTheme: (t) => setPreference(t),
      highlightPath,
      startLiveStream,
      positions: () => handle.current?.nodePositions() ?? {},
    }
    return installBenchHooks(api)
  }, [dataset, params.lib, params.dataset, ready, startLayout, addNodes, setPreference, highlightPath, startLiveStream])

  // Display lookups for the card and announcements (raw ontology data stays in the dataset).
  const typeLabels = useMemo(() => new Map(dataset?.ontology.nodeTypes.map((t) => [t.key, t.label]) ?? []), [dataset])
  const nodesById = useMemo(() => new Map(elements.nodes.map((n) => [n.id, n])), [elements])
  const incident = useMemo(() => {
    const out = new Map<string, string[]>()
    for (const e of elements.edges) {
      out.set(e.source, [...(out.get(e.source) ?? []), e.id])
      out.set(e.target, [...(out.get(e.target) ?? []), e.id])
    }
    return out
  }, [elements])
  const edgesById = useMemo(() => new Map(elements.edges.map((e) => [e.id, e])), [elements])

  /** Endpoint filter from the ontology rules: some relationship type allows source type → target type. */
  const canConnect = useCallback(
    (sourceId: string, targetId: string) => {
      const s = nodesById.get(sourceId)
      const t = nodesById.get(targetId)
      if (!dataset || !s || !t) return false
      return dataset.ontology.relationshipTypes.some(
        (r) => (r.sourceTypes === null || r.sourceTypes.includes(s.typeKey)) && (r.targetTypes === null || r.targetTypes.includes(t.typeKey)),
      )
    },
    [dataset, nodesById],
  )

  const describeNode = useCallback(
    (id: string) => {
      const n = nodesById.get(id)
      if (!n) return ""
      const degree = incident.get(id)?.length ?? 0
      const claim = n.claim === "internal" ? ", Internal only" : n.claim === "disputed" ? ", disputed" : n.claim === "pending" ? ", pending" : ""
      return `${n.label}, ${typeLabels.get(n.typeKey) ?? n.typeKey}, ${degree} relationships${claim}`
    },
    [nodesById, incident, typeLabels],
  )

  const select = useCallback(
    (ids: string[]) => {
      setSelection(ids)
      setActiveEdge(undefined)
      const last = ids.at(-1)
      setAnnouncement(last ? `${describeNode(last)}, selected${ids.length > 1 ? ` (${ids.length} selected)` : ""}` : "Selection cleared")
    },
    [describeNode],
  )

  const onKeyCommand = (command: KeyCommand) => {
    const current = selection.at(-1)
    switch (command) {
      case "clear":
        select([])
        return
      case "focus":
        if (current) handle.current?.center(current)
        return
      case "toggleSelect":
        if (current) select(selection.filter((id) => id !== current))
        return
      case "nextEdge":
      case "prevEdge": {
        const from = current && nodesById.has(current) ? current : undefined
        const list = from ? (incident.get(from) ?? []) : []
        if (!from || !list.length) return
        const at = activeEdge ? list.indexOf(activeEdge) : -1
        const forward = command === "nextEdge"
        const next = list[at < 0 ? (forward ? 0 : list.length - 1) : (at + (forward ? 1 : list.length - 1)) % list.length]
        const edge = edgesById.get(next)!
        const other = edge.source === from ? edge.target : edge.source
        setActiveEdge(next)
        setAnnouncement(`${edge.source === from ? edge.label : `${edge.label} (from)`} ${nodesById.get(other)?.label ?? other}`)
        return
      }
      default:
        setAnnouncement("Not available on the bench")
    }
  }

  const counts = renderedCounts(elements)
  const total = dataset ? `${dataset.elements.nodes.length} in dataset` : ""
  const cardNode = selection.length === 1 ? nodesById.get(selection[0]) : undefined

  return (
    <>
      <BenchToolbar params={params}>
        <Button size="sm" variant="outline" onClick={() => setPreference(resolved === "dark" ? "light" : "dark")}>
          Theme: {resolved}
        </Button>
        <Button size="sm" variant="outline" disabled={!dataset} onClick={() => void startLayout()}>
          Re-layout
        </Button>
        <Button size="sm" variant="outline" disabled={!dataset} onClick={() => void addNodes(20)}>
          Add 20
        </Button>
        <Button size="sm" variant="outline" disabled={!dataset} onClick={pathDemo}>
          Path demo
        </Button>
        <Button size="sm" variant="outline" disabled={!dataset} onClick={() => setOverlays({})}>
          Clear overlays
        </Button>
        <Button size="sm" variant="outline" disabled={!dataset || streaming} onClick={() => void startLiveStream(1, 60)}>
          {streaming ? "Streaming…" : "Live 60 s"}
        </Button>
        <span className="ml-auto font-mono text-xs text-muted-foreground" data-testid="bench-stats">
          {counts.nodes} nodes · {counts.edges} edges {total && `(${total}, cap ${params.cap})`} · layout{" "}
          {layoutMs.cold === null ? "…" : `cold ${layoutMs.cold} ms`}
          {layoutMs.warm === null ? "" : ` · warm ${layoutMs.warm} ms`}
          {displacement === null ? "" : ` · add Δ ${displacement.toFixed(1)} px`}
        </span>
      </BenchToolbar>
      <div ref={surface} className="relative flex min-h-0 flex-1">
        <GraphCanvas
          ref={handle}
          implementation={params.lib}
          label={`Benchmark graph, dataset ${params.dataset}. Arrow keys move between nodes; ] and [ cycle relationships.`}
          className="bg-background"
          elements={elements}
          positions={positions}
          layout={layout}
          selection={selection}
          activeId={activeEdge ?? selection.at(-1)}
          // &connect=1: the CP3 "drag to connect" mode on both libraries, targets filtered by the ontology rules.
          interaction={{ connect: params.connect, connectMode: params.connect, canConnect, dragPin: true, lasso: true }}
          overlays={overlays}
          // The bench pre-caps by BFS (toCanvasElements); growth from addNodes/live stream stays visible.
          lod={{ labelZoomThreshold: params.lod, maxVisible: Number.POSITIVE_INFINITY }}
          on={{
            select,
            activate: (id) => select([id]),
            connectRequest: (source, target) => {
              connects.current.push([source, target])
              setAnnouncement(`Connect request: ${nodesById.get(source)?.label ?? source} to ${nodesById.get(target)?.label ?? target}`)
            },
            positionsChanged: onPositionsChanged,
            expandRequest: () => {},
            keyCommand: onKeyCommand,
          }}
        />
        {error ? (
          <p role="alert" className="absolute inset-x-0 top-6 mx-auto w-fit rounded border bg-card px-4 py-2 text-sm text-destructive">
            Could not load dataset {params.dataset}: {error}
          </p>
        ) : !dataset ? (
          <p role="status" className="pointer-events-none absolute inset-x-0 top-6 mx-auto w-fit rounded border bg-card px-4 py-2 text-sm text-muted-foreground">
            Loading dataset {params.dataset}…
          </p>
        ) : null}
        {cardNode && dataset ? (
          <NodeCard handle={handle} id={cardNode.id} title={cardNode.label} detail={describeNode(cardNode.id)} badges={cardNode.badges ?? []} />
        ) : null}
      </div>
      <div aria-live="polite" aria-atomic="true" className="sr-only" data-testid="bench-live">
        {announcement}
      </div>
    </>
  )
}

/**
 * Card overlay positioned with `screenPositionOf` (UI_DESIGN §4.2). The contract has no hover
 * callback, so it follows the single selected node and tracks pan/zoom on animation frames.
 */
function NodeCard({ handle, id, title, detail, badges }: { handle: RefObject<GraphCanvasHandle | null>; id: string; title: string; detail: string; badges: string[] }) {
  const [pos, setPos] = useState<Point | null>(null)
  useEffect(() => {
    let raf = 0
    const tick = () => {
      const p = handle.current?.screenPositionOf(id) ?? null
      setPos((prev) => (prev && p && Math.abs(prev.x - p.x) < 0.5 && Math.abs(prev.y - p.y) < 0.5 ? prev : p))
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [handle, id])
  if (!pos) return null
  return (
    <div
      data-testid="bench-card"
      className="pointer-events-none absolute z-10 max-w-64 rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
      style={{ left: pos.x + 18, top: pos.y - 12 }}
    >
      <div dir="auto" className="font-medium break-words">
        {title}
      </div>
      <div className="text-muted-foreground">{detail.slice(title.length + 2)}</div>
      {badges.length ? <div aria-label="Badges">{badges.join(" ")}</div> : null}
    </div>
  )
}
