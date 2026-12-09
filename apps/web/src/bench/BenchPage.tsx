import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react"

import type { BenchDataset } from "../../bench/types"
import { useTheme } from "@/app/theme"
import { Button } from "@/components/ui/button"
import type { Choice } from "@/features/relationships/relationshipChoices"
import { GraphCanvas, type GraphCanvasHandle, type KeyCommand } from "@/graph/GraphCanvas"
import type { Point } from "@/graph/geometry"
import type { StoredPosition } from "@/graph/positions"
import { holdGraphImplementation } from "@/graph/preload"
import { seedFromString } from "@/graph/seed"
import type { CanvasNode, GraphElements, GraphLayout, GraphOverlays } from "@/graph/types"

import { ConnectPickerDialog, NewNodeDialog, PathDialog, type NewNodeRequest } from "./BenchDialogs"
import { installBenchHooks, liveStreamStep, maxDisplacement, syntheticAdditions, type BenchOntology, type OctopusBench } from "./benchHooks"
import {
  benchChoices,
  edgeFromChoice,
  incidentIndex,
  pathSentence,
  relationshipPhrase,
  renderedPath,
  renderedRelationships,
  strictOntology,
  toRelationshipTypes,
} from "./benchOntology"
import { DATASETS, LIBS, loadDataset, parseBenchSearch, withSearch, type BenchParams } from "./params"
import { renderedCounts, toCanvasElements, toShape } from "./styleMap"

/**
 * Dev-only canvas benchmark page (UI_DESIGN §5). Renders a synthetic fixture through GraphCanvas and
 * exposes `window.__octopusBench` for the Playwright runner. Routed only when import.meta.env.DEV (or built
 * on its own from bench.html with vite.bench.config.ts, mode "bench"),
 * so neither this module nor the fixtures reach the production build. All edits (connect, new node,
 * live stream) change in-memory synthetic elements only.
 */

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** A layout that never reports is a bug, not a slow run: fail the waiting runLayout() after this. */
const LAYOUT_TIMEOUT_MS = 120_000
const POSITIONS_TIMEOUT_MS = 10_000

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
  // Tuned: fetch the lazy implementation and boot its layout worker as early as possible.
  useEffect(() => {
    // Released on unmount (and on a library switch, which reloads the page): the parked worker is terminated.
    if (params.tuned) return holdGraphImplementation(params.lib, { warmLayout: true })
  }, [params.tuned, params.lib])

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
        <select className="rounded border bg-background px-1 py-0.5" value={params.lib} onChange={(e) => window.location.assign(withSearch({ lib: e.target.value }))}>
          {LIBS.map((l) => (
            <option key={l}>{l}</option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-1">
        Dataset
        <select className="rounded border bg-background px-1 py-0.5" value={params.dataset} onChange={(e) => window.location.assign(withSearch({ dataset: e.target.value }))}>
          {DATASETS.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-1">
        Layout settings
        <select
          className="rounded border bg-background px-1 py-0.5"
          value={params.tuned ? "1" : "0"}
          onChange={(e) => window.location.assign(withSearch({ tuned: e.target.value }))}
        >
          <option value="0">production</option>
          <option value="1">tuned</option>
        </select>
      </label>
      {children}
    </div>
  )
}

interface LayoutTimes {
  cold: number | null
  warm: number | null
  computeMs: number | null
}

interface LayoutWaiter {
  token: number
  t0: number
  resolve(ms: number): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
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
  const [layout, setLayout] = useState<GraphLayout>(() => ({ strategy: "organic", animate: false, ...(params.tuned ? { profile: "fast" as const } : {}) }))
  const [selection, setSelection] = useState<string[]>([])
  const [activeEdge, setActiveEdge] = useState<string | undefined>(undefined)
  const [hovered, setHovered] = useState<string | null>(null)
  const [overlays, setOverlays] = useState<GraphOverlays>({})
  const [pathText, setPathText] = useState<string | null>(null)
  const [layoutMs, setLayoutMs] = useState<LayoutTimes>({ cold: null, warm: null, computeMs: null })
  const [displacement, setDisplacement] = useState<number | null>(null)
  const [streaming, setStreaming] = useState(false)
  const [announcement, setAnnouncement] = useState("")
  const [connectRequest, setConnectRequest] = useState<{ from: CanvasNode; to: CanvasNode } | null>(null)
  const [creating, setCreating] = useState(false)
  const [pathOpen, setPathOpen] = useState(false)
  const [createdCount, setCreatedCount] = useState(0)

  const elementsRef = useRef(elements)
  const layoutMsRef = useRef<LayoutTimes>({ cold: null, warm: null, computeMs: null })
  const connects = useRef<[string, string][]>([])
  const runToken = useRef(0)
  const layoutWaiters = useRef<LayoutWaiter[]>([])
  const positionWaiters = useRef<PositionWaiter[]>([])
  const addBatch = useRef(0)
  const streamTick = useRef(0)
  const timers = useRef(new Set<ReturnType<typeof setInterval>>())
  const [ready] = useState(() => {
    const d = deferred<void>()
    // Marks the rejection handled for the page itself; scripts awaiting `ready` still see it.
    d.promise.catch(() => {})
    return d
  })

  useEffect(() => {
    elementsRef.current = elements
  }, [elements])
  useEffect(() => {
    const active = timers.current
    const waiters = layoutWaiters
    return () => {
      active.forEach((t) => clearInterval(t))
      for (const w of waiters.current) clearTimeout(w.timer)
    }
  }, [])

  const ontology: BenchOntology | null = useMemo(() => (dataset ? (params.ontology === "strict" ? strictOntology(dataset.ontology) : dataset.ontology) : null), [dataset, params.ontology])
  const relTypes = useMemo(() => toRelationshipTypes(ontology?.relationshipTypes ?? []), [ontology])

  const startLayout = useCallback((): Promise<number> => {
    const done = deferred<number>()
    const token = ++runToken.current
    const waiter: LayoutWaiter = {
      token,
      t0: performance.now(),
      resolve: done.resolve,
      reject: done.reject,
      timer: setTimeout(() => {
        layoutWaiters.current = layoutWaiters.current.filter((w) => w !== waiter)
        done.reject(new Error(`layout ${token} did not finish within ${LAYOUT_TIMEOUT_MS / 1000} s`))
      }, LAYOUT_TIMEOUT_MS),
    }
    layoutWaiters.current.push(waiter)
    setLayout((l) => ({ ...l, runToken: token }))
    return done.promise
  }, [])

  /**
   * The adapter's explicit "layout done" signal (positions applied and fitted). Same end point for every
   * library: two rAFs later, i.e. after the first paint that includes the final positions. Every waiter up
   * to the finished run resolves, so overlapping runLayout() calls never orphan a promise.
   */
  const onLayoutDone = useCallback((info: { runToken?: number; ms?: number }) => {
    const upTo = info.runToken ?? runToken.current
    const finished = layoutWaiters.current.filter((w) => w.token <= upTo)
    if (!finished.length) return
    layoutWaiters.current = layoutWaiters.current.filter((w) => w.token > upTo)
    for (const w of finished) clearTimeout(w.timer)
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const now = performance.now()
        const ms = Math.round(now - finished[finished.length - 1].t0)
        const prev = layoutMsRef.current
        // The first layout after load is "cold" (includes any remaining lazy chunk load and worker boot).
        const next = prev.cold === null ? { cold: ms, warm: null, computeMs: info.ms ?? null } : { ...prev, warm: ms, computeMs: info.ms ?? null }
        layoutMsRef.current = next
        setLayoutMs(next)
        for (const w of finished) w.resolve(Math.round(now - w.t0))
      }),
    )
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
        startLayout().then(() => ready.resolve(), ready.reject)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        const err = e instanceof Error ? e : new Error(String(e))
        setError(err.message)
        ready.reject(err)
      })
    return () => {
      cancelled = true
    }
  }, [params.dataset, params.cap, ready, startLayout])

  const onPositionsChanged = useCallback((delta: Record<string, StoredPosition>) => {
    setPositions((prev) => ({ ...prev, ...delta }))
    const keys = Object.keys(delta)
    positionWaiters.current = positionWaiters.current.filter((w) => {
      for (const k of keys) w.ids.delete(k)
      if (w.ids.size > 0) return true
      w.resolve()
      return false
    })
  }, [])

  const waitForPositions = useCallback((ids: string[]) => {
    return new Promise<void>((resolve, reject) => {
      const waiter: PositionWaiter = {
        ids: new Set(ids),
        resolve: () => {
          clearTimeout(timer)
          resolve()
        },
      }
      const timer = setTimeout(() => {
        positionWaiters.current = positionWaiters.current.filter((w) => w !== waiter)
        reject(new Error("positions not reported"))
      }, POSITIONS_TIMEOUT_MS)
      if (waiter.ids.size === 0) waiter.resolve()
      else positionWaiters.current.push(waiter)
    })
  }, [])

  const commitElements = useCallback((next: GraphElements) => {
    elementsRef.current = next
    setElements(next)
  }, [])

  const addNodes = useCallback(
    async (n: number) => {
      if (!ontology) throw new Error("dataset not loaded")
      const before = handle.current?.nodePositions() ?? {}
      const add = syntheticAdditions(elementsRef.current, n, ontology, ++addBatch.current)
      const placed = waitForPositions(add.nodes.map((node) => node.id))
      commitElements({ nodes: [...elementsRef.current.nodes, ...add.nodes], edges: [...elementsRef.current.edges, ...add.edges] })
      await placed
      // Let any animation or follow-up position sync settle before reading model positions.
      await nextFrame()
      await nextFrame()
      const maxDisplacementPx = maxDisplacement(before, handle.current?.nodePositions() ?? {})
      setDisplacement(maxDisplacementPx)
      return { maxDisplacementPx }
    },
    [ontology, waitForPositions, commitElements],
  )

  const startLiveStream = useCallback(
    (perSecond: number, seconds: number) => {
      if (!ontology) return Promise.reject(new Error("dataset not loaded"))
      setStreaming(true)
      return new Promise<void>((resolve) => {
        const total = Math.max(1, Math.round(perSecond * seconds))
        let ticks = 0
        const timer = setInterval(() => {
          const step = liveStreamStep(elementsRef.current, streamTick.current++, ontology)
          commitElements(step.elements)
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
    [ontology, commitElements],
  )

  const highlightPath = useCallback((paths: string[][]) => setOverlays((o) => ({ ...o, paths, dimOthers: true })), [])

  // Display lookups for the card, announcements and dialogs (raw ontology data stays in the dataset).
  const typeLabels = useMemo(() => new Map(dataset?.ontology.nodeTypes.map((t) => [t.key, t.label]) ?? []), [dataset])
  const nodesById = useMemo(() => new Map(elements.nodes.map((n) => [n.id, n])), [elements])
  const rendered = useMemo(() => renderedRelationships(elements), [elements])
  const incident = useMemo(() => incidentIndex(rendered), [rendered])
  const plainNodes = useMemo(() => elements.nodes.filter((n) => !n.association), [elements])
  const labelOf = useCallback((id: string) => nodesById.get(id)?.label ?? id, [nodesById])

  const findPath = useCallback(
    (fromId: string, toId: string) => {
      const els = elementsRef.current
      const rels = renderedRelationships(els)
      const path = renderedPath(rels, fromId, toId)
      if (!path) return null
      const labels = new Map(els.nodes.map((n) => [n.id, n.label]))
      const sentence = pathSentence(path, rels, (id) => labels.get(id) ?? id, ontology?.relationshipTypes ?? [])
      highlightPath([path])
      setPathText(sentence)
      setAnnouncement(`Path, ${path.length - 1} steps: ${sentence}`)
      return path
    },
    [highlightPath, ontology],
  )

  const pathDemo = useCallback(() => {
    if (!dataset) return
    const els = elementsRef.current
    const rels = renderedRelationships(els)
    // From the focus to a node a few hops away (BFS order puts far nodes last).
    for (let i = Math.min(els.nodes.length - 1, 150); i > 0; i--) {
      if (els.nodes[i].association) continue
      const path = renderedPath(rels, dataset.focusId, els.nodes[i].id)
      if (path && path.length >= 3 && path.length <= 5) {
        findPath(dataset.focusId, els.nodes[i].id)
        return
      }
    }
  }, [dataset, findPath])

  // Data-dependent hooks, read through a ref so the installed object stays the same before and after load.


  /** Endpoint filter from the ontology rules: some relationship type connects the two node types, either direction. */
  const canConnect = useCallback(
    (sourceId: string, targetId: string) => {
      const s = nodesById.get(sourceId)
      const t = nodesById.get(targetId)
      if (!s || !t || s.id === t.id || s.association || t.association) return false
      return benchChoices(s, t, relTypes).length > 0
    },
    [nodesById, relTypes],
  )

  // Data-dependent hooks, read through a ref so the installed object stays the same before and after load.
  const live = useRef({ loaded: false, startLayout, addNodes, startLiveStream, findPath, highlightPath, setPreference, canConnect })
  useEffect(() => {
    live.current = { loaded: dataset !== null, startLayout, addNodes, startLiveStream, findPath, highlightPath, setPreference, canConnect }
  })

  useEffect(() => {
    const needData = () => Promise.reject(new Error("dataset not loaded"))
    const api: OctopusBench = {
      ready: ready.promise,
      lib: params.lib,
      dataset: params.dataset,
      tuned: params.tuned,
      ontology: params.ontology,
      visibleCounts: () => ({
        nodes: Object.keys(handle.current?.nodePositions() ?? {}).length,
        edges: renderedCounts(elementsRef.current).edges,
        ...domCounts(params.lib),
      }),
      layoutMs: () => ({ cold: layoutMsRef.current.cold ?? 0, warm: layoutMsRef.current.warm, computeMs: layoutMsRef.current.computeMs }),
      layoutCompute: () => handle.current?.layoutCompute?.() ?? "n/a",
      connectRequests: () => [...connects.current],
      screenPositionOf: (id) => {
        const p = handle.current?.screenPositionOf(id)
        const box = surface.current?.getBoundingClientRect()
        return p && box ? { x: box.left + p.x, y: box.top + p.y } : null
      },
      runLayout: () => (live.current.loaded ? live.current.startLayout() : needData()),
      addNodes: (n) => (live.current.loaded ? live.current.addNodes(n) : needData()),
      setTheme: (t) => live.current.setPreference(t),
      highlightPath: (paths) => live.current.highlightPath(paths),
      startLiveStream: (perSecond, seconds) => (live.current.loaded ? live.current.startLiveStream(perSecond, seconds) : needData()),
      positions: () => handle.current?.nodePositions() ?? {},
      findPath: (a, b) => live.current.findPath(a, b),
      zoom: () => {
        const model = handle.current?.nodePositions() ?? {}
        const ids = Object.keys(model)
        for (let i = 1; i < ids.length; i++) {
          const [a, b] = [ids[0], ids[i]]
          const d = Math.hypot(model[a].x - model[b].x, model[a].y - model[b].y)
          const sa = handle.current?.screenPositionOf(a)
          const sb = handle.current?.screenPositionOf(b)
          if (d > 1 && sa && sb) return Math.hypot(sa.x - sb.x, sa.y - sb.y) / d
        }
        return null
      },
      summary: () => {
        const plain = new Set(elementsRef.current.nodes.filter((n) => !n.association).map((n) => n.id))
        return {
          nodes: elementsRef.current.nodes.filter((n) => !n.association).map((n) => ({ id: n.id, label: n.label, typeKey: n.typeKey })),
          associations: elementsRef.current.nodes
            .filter((n) => n.association && plain.has(n.association.sourceId) && plain.has(n.association.targetId))
            .map((n) => ({ id: n.id, label: n.label, sourceId: n.association!.sourceId, targetId: n.association!.targetId })),
        }
      },
      canConnect: (a, b) => live.current.canConnect(a, b),
      zoomBy: (factor) => handle.current?.zoomBy(factor),
      center: (id) => handle.current?.center(id),
      fit: (ids) => handle.current?.fit(ids),
    }
    // Installed once, before the data arrives, so a failed load is observable through `ready`.
    return installBenchHooks(api)
  }, [params.lib, params.dataset, params.tuned, params.ontology, ready])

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

  const openConnect = useCallback(
    (sourceId: string, targetId: string) => {
      const from = nodesById.get(sourceId)
      const to = nodesById.get(targetId)
      if (!from || !to) return
      if (!canConnect(sourceId, targetId)) {
        setAnnouncement(`No relationship type connects ${from.label} and ${to.label}`)
        return
      }
      setConnectRequest({ from, to })
    },
    [nodesById, canConnect],
  )

  const confirmConnect = (choice: Choice) => {
    const edge = edgeFromChoice(`bench-conn-${connects.current.length}-${choice.typeKey}`, choice, relTypes)
    commitElements({ ...elementsRef.current, edges: [...elementsRef.current.edges, edge] })
    setConnectRequest(null)
    setAnnouncement(`Relationship recorded: ${choice.sentence.subject} ${choice.sentence.verb} ${choice.sentence.object}`)
  }

  const newId = `bench-new-${String(createdCount + 1).padStart(3, "0")}`
  const createNode = (request: NewNodeRequest) => {
    const type = dataset?.ontology.nodeTypes.find((t) => t.key === request.typeKey)
    if (!type) return
    setCreatedCount((c) => c + 1)
    const shape = toShape(type.shape)
    const node: CanvasNode = { id: newId, label: request.name, typeKey: type.key, color: type.color, isDraft: false, iconKey: type.iconKey, ...(shape ? { shape } : {}) }
    const edges = request.choice ? [edgeFromChoice(`${newId}-e`, request.choice, relTypes)] : []
    commitElements({ nodes: [...elementsRef.current.nodes, node], edges: [...elementsRef.current.edges, ...edges] })
    setCreating(false)
    setSelection([newId])
    setActiveEdge(undefined)
    const sentence = request.choice ? `, ${request.choice.sentence.subject} ${request.choice.sentence.verb} ${request.choice.sentence.object}` : ""
    setAnnouncement(`Created ${request.name}, ${type.label}${sentence}`)
  }

  const current = selection.at(-1)
  const currentNode = current ? nodesById.get(current) : undefined
  const singleSelected = selection.length === 1 && currentNode && !currentNode.association ? currentNode : undefined

  const onKeyCommand = (command: KeyCommand) => {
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
      case "connect":
        if (selection.length >= 2) openConnect(selection[0], selection[1])
        else setAnnouncement("Select two nodes (Shift+click or Shift+arrow) to connect them, or drag from one node to another")
        return
      case "open": {
        if (current && activeEdge) {
          const r = (incident.get(current) ?? []).find((x) => x.id === activeEdge)
          if (r) {
            select([r.source === current ? r.target : r.source])
            return
          }
        }
        if (current) setAnnouncement(`${describeNode(current)}. The inspector is not part of the bench.`)
        return
      }
      case "nextEdge":
      case "prevEdge": {
        // Only relationships the canvas draws, including collapsed associations (their edge id is the association node id).
        const from = currentNode && !currentNode.association ? current : undefined
        const list = from ? (incident.get(from) ?? []) : []
        if (!from) return
        if (!list.length) {
          setAnnouncement(`${labelOf(from)} has no relationships in view`)
          return
        }
        const at = activeEdge ? list.findIndex((r) => r.id === activeEdge) : -1
        const forward = command === "nextEdge"
        const index = at < 0 ? (forward ? 0 : list.length - 1) : (at + (forward ? 1 : list.length - 1)) % list.length
        const r = list[index]
        setActiveEdge(r.id)
        setAnnouncement(`${relationshipPhrase(r, from, labelOf, ontology?.relationshipTypes ?? [])}, ${index + 1} of ${list.length}`)
        return
      }
      default:
        setAnnouncement("Not available on the bench")
    }
  }

  /** Bench-only keys the shared canvas keyboard model does not map yet (UI_DESIGN §3b: N new node, P path). */
  const onBenchKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target.getAttribute("role") !== "application" || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (event.key.toLowerCase() === "n" && dataset) {
      event.preventDefault()
      setCreating(true)
    } else if (event.key.toLowerCase() === "p" && dataset) {
      event.preventDefault()
      setPathOpen(true)
    }
  }

  const counts = renderedCounts(elements)
  const total = dataset ? `${dataset.elements.nodes.length} in dataset` : ""
  const cardId = hovered ?? (selection.length === 1 ? selection[0] : undefined)
  const cardNode = cardId ? nodesById.get(cardId) : undefined
  const pathInitial: [string, string] = [selection[0] ? labelOf(selection[0]) : "", selection[1] ? labelOf(selection[1]) : ""]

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
        <Button size="sm" variant="outline" disabled={!dataset} onClick={() => setCreating(true)}>
          New node… (N)
        </Button>
        <Button size="sm" variant="outline" disabled={!dataset} onClick={() => setPathOpen(true)}>
          Path… (P)
        </Button>
        <Button size="sm" variant="outline" disabled={!dataset} onClick={pathDemo}>
          Path demo
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!dataset}
          onClick={() => {
            setOverlays({})
            setPathText(null)
          }}
        >
          Clear overlays
        </Button>
        <Button size="sm" variant="outline" disabled={!dataset || streaming} onClick={() => void startLiveStream(1, 60)}>
          {streaming ? "Streaming…" : "Live 60 s"}
        </Button>
        <span className="ml-auto font-mono text-xs text-muted-foreground" data-testid="bench-stats">
          {counts.nodes} nodes · {counts.edges} edges {total && `(${total}, cap ${params.cap})`} · {params.tuned ? "tuned" : "production"}
          {params.ontology === "strict" ? " · strict ontology" : ""} · layout {layoutMs.cold === null ? "…" : `cold ${layoutMs.cold} ms`}
          {layoutMs.warm === null ? "" : ` · warm ${layoutMs.warm} ms`}
          {layoutMs.computeMs === null ? "" : ` (compute ${layoutMs.computeMs} ms)`}
          {displacement === null ? "" : ` · add Δ ${displacement.toFixed(1)} px`}
        </span>
      </BenchToolbar>
      <div ref={surface} className="relative flex min-h-0 flex-1" onKeyDown={onBenchKeys}>
        <GraphCanvas
          ref={handle}
          implementation={params.lib}
          label={`Benchmark graph, dataset ${params.dataset}. Arrow keys move between nodes; ] and [ cycle relationships; Enter follows one; N new node; P path.`}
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
          lod={{ labelZoomThreshold: params.lod, maxVisible: Number.POSITIVE_INFINITY, ...(params.cull === undefined ? {} : { cullOffscreen: params.cull }) }}
          on={{
            select,
            activate: (id) => select([id]),
            connectRequest: (source, target) => {
              connects.current.push([source, target])
              setAnnouncement(`Connect request: ${labelOf(source)} to ${labelOf(target)}`)
              openConnect(source, target)
            },
            positionsChanged: onPositionsChanged,
            expandRequest: () => {},
            keyCommand: onKeyCommand,
            layoutDone: onLayoutDone,
            hover: setHovered,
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
        {cardNode && !cardNode.association && dataset ? (
          <NodeCard handle={handle} id={cardNode.id} title={cardNode.label} detail={describeNode(cardNode.id)} badges={cardNode.badges ?? []} />
        ) : null}
        {pathText ? (
          <section aria-label="Path" data-testid="bench-path" className="absolute bottom-3 left-3 z-10 max-w-[60%] rounded-md border bg-card px-3 py-2 text-xs shadow">
            <div className="font-medium">Path</div>
            <p dir="auto">{pathText}</p>
          </section>
        ) : null}
      </div>
      <div aria-live="polite" aria-atomic="true" className="sr-only" data-testid="bench-live">
        {announcement}
      </div>
      <ConnectPickerDialog request={connectRequest} types={relTypes} onConfirm={confirmConnect} onCancel={() => setConnectRequest(null)} />
      <NewNodeDialog
        open={creating}
        newId={newId}
        nodeTypes={dataset?.ontology.nodeTypes ?? []}
        nodes={plainNodes}
        selected={singleSelected}
        types={relTypes}
        onCreate={createNode}
        onCancel={() => setCreating(false)}
      />
      <PathDialog open={pathOpen} nodes={plainNodes} initial={pathInitial} onFind={(a, b) => (findPath(a, b) ? (setPathOpen(false), null) : "No path between these nodes in view.")} onCancel={() => setPathOpen(false)} />
    </>
  )
}

/**
 * Card overlay positioned with `screenPositionOf` (UI_DESIGN §4.2): follows the hovered node, else the
 * single selected node, and tracks pan/zoom on animation frames.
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
