/**
 * Pure metrics and report rendering for the M1.1 graph library spike benchmark (UI_DESIGN §5, Task 5).
 * No browser or Node APIs here: the runner (bench/run.ts) collects raw samples, this module turns them into
 * medians, gate verdicts and the markdown report. Synthetic data only.
 */

/** A Chrome trace event (JSON trace format), reduced to the fields used here. */
export interface TraceEvent {
  name: string
  ph: string
  ts: number
  pid: number
  tid?: number
  cat?: string
  id?: string | number
  args?: Record<string, unknown>
}

export interface FrameStats {
  fps: number
  p95FrameMs: number
  frames: number
}

interface FrameReporter {
  state?: string
  frame_sequence?: number
  layer_tree_host_id?: number
}

function frameReporter(e: TraceEvent): FrameReporter | undefined {
  const args = e.args as { frame_reporter?: FrameReporter; chrome_frame_reporter?: FrameReporter } | undefined
  return args?.frame_reporter ?? args?.chrome_frame_reporter
}

/**
 * Begin timestamps (µs) of fully presented frames: Chrome's PipelineReporter async-begin events with
 * state STATE_PRESENTED_ALL. Dropped, partially presented (stale main-thread content) and "no update"
 * frames are not frames the user saw change. Reports of the same frame (same layer tree and sequence) count once.
 */
export function presentedFrameTimes(events: TraceEvent[]): number[] {
  const seen = new Set<string>()
  const times: number[] = []
  for (const e of events) {
    if (e.name !== "PipelineReporter" || e.ph !== "b") continue
    const fr = frameReporter(e)
    if (fr?.state !== "STATE_PRESENTED_ALL") continue
    const key = fr.frame_sequence === undefined ? `t${e.ts}` : `${e.pid}:${fr.layer_tree_host_id ?? 0}:${fr.frame_sequence}`
    if (seen.has(key)) continue
    seen.add(key)
    times.push(e.ts)
  }
  return times.sort((a, b) => a - b)
}

/**
 * fps and p95 frame interval from trace frame timings, using only frames that begin inside the interaction
 * window [startUs, endUs) (µs, trace clock). fps = presented frames / window length; p95FrameMs = 95th percentile of the
 * intervals between consecutive presented frames inside the window.
 */
export function fpsFromTrace(events: TraceEvent[], window: { startUs: number; endUs: number }): FrameStats {
  const inside = presentedFrameTimes(events).filter((t) => t >= window.startUs && t < window.endUs)
  const seconds = (window.endUs - window.startUs) / 1e6
  if (!inside.length || seconds <= 0) return { fps: 0, p95FrameMs: 0, frames: 0 }
  const intervals = inside.slice(1).map((t, i) => (t - inside[i]) / 1000)
  return { fps: inside.length / seconds, p95FrameMs: intervals.length ? percentile(intervals, 95) : seconds * 1000, frames: inside.length }
}

/**
 * fps and p95 over several interaction windows together: frames in all windows / total window time; p95 over
 * the pooled frame intervals (intervals are taken inside each window only, never across the gap between them).
 */
export function fpsFromWindows(events: TraceEvent[], windows: { startUs: number; endUs: number }[]): FrameStats {
  const times = presentedFrameTimes(events)
  let frames = 0
  let seconds = 0
  const intervals: number[] = []
  for (const w of windows) {
    const inside = times.filter((t) => t >= w.startUs && t < w.endUs)
    frames += inside.length
    seconds += (w.endUs - w.startUs) / 1e6
    for (let i = 1; i < inside.length; i++) intervals.push((inside[i] - inside[i - 1]) / 1000)
  }
  if (!frames || seconds <= 0) return { fps: 0, p95FrameMs: 0, frames: 0 }
  return { fps: frames / seconds, p95FrameMs: intervals.length ? percentile(intervals, 95) : seconds * 1000, frames }
}

/** Median interval (ms) between BeginFrame events: the display refresh the renderer was driven at. */
export function vsyncIntervalMs(events: TraceEvent[]): number | null {
  const ts = events
    .filter((e) => e.name === "BeginFrame" && (e.ph === "I" || e.ph === "i"))
    .map((e) => e.ts)
    .sort((a, b) => a - b)
  if (ts.length < 3) return null
  return median(ts.slice(1).map((t, i) => (t - ts[i]) / 1000))
}

export function median(values: number[]): number {
  if (!values.length) return NaN
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** Linear-interpolated percentile (p in 0..100). */
export function percentile(values: number[], p: number): number {
  if (!values.length) return NaN
  const s = [...values].sort((a, b) => a - b)
  const rank = (p / 100) * (s.length - 1)
  const lo = Math.floor(rank)
  const hi = Math.ceil(rank)
  return s[lo] + (s[hi] - s[lo]) * (rank - lo)
}

// ---------------------------------------------------------------------------------------------------------
// Result shapes

export interface MemorySample {
  /** CDP Performance.getMetrics JSHeapUsedSize (main-thread isolate), MB, after a forced GC. */
  jsHeapUsedMB: number
  /** CDP Performance.getMetrics JSHeapTotalSize, MB. */
  jsHeapTotalMB: number
  /**
   * Physical footprint of the tab's renderer process (macOS `footprint`, phys_footprint: what Chrome's Task
   * Manager shows as "Memory footprint"), MB. Includes workers. The memory gate uses this.
   */
  rendererFootprintMB: number | null
  /** Resident set size of the same process (ps rss; includes shared mappings), MB. */
  rendererRssMB: number | null
  /** CDP Memory.getDOMCounters. */
  domNodes: number | null
  jsEventListeners: number | null
}

/** Control-run settings (fix round 1): absent = the adapter/bench default. */
export interface ControlSettings {
  /** &cull=0|1: React Flow viewport culling forced off/on. */
  cull?: boolean
  /** &lod=<n>: label zoom threshold (0 = labels always on). */
  lod?: number
}

export interface RunSample extends ControlSettings {
  lib: string
  dataset: string
  throttle: number
  connect: boolean
  tuned: boolean
  repeat: number
  counts: { nodes: number; edges: number; domNodes?: number; domEdges?: number }
  layoutColdMs: number
  layoutWarmMs: number | null
  layoutComputeMs: number | null
  layoutCompute: string
  panZoom: FrameStats
  pan: FrameStats
  zoom: FrameStats
  drag: FrameStats
  vsyncMs: number | null
  maxDisplacementPx: number
  memory: MemorySample
  /** Same metrics right after `ready` (after the cold layout, before any interaction), forced GC first. */
  memoryAtReady?: MemorySample
  validity: { cardShownDuringPanZoom: boolean; panned: boolean; zoomed: boolean; zoomRange: [number, number] | null }
}

export interface ScenarioSummary extends ControlSettings {
  lib: string
  dataset: string
  throttle: number
  connect: boolean
  tuned: boolean
  runs: number
  counts: { nodes: number; edges: number; domNodes?: number; domEdges?: number }
  layoutColdMs: number
  layoutWarmMs: number | null
  layoutComputeMs: number | null
  layoutCompute: string
  panZoom: FrameStats
  pan: FrameStats
  zoom: FrameStats
  drag: FrameStats
  vsyncMs: number | null
  /** Largest displacement over the repeats (a gate uses the worst run, not the median). */
  maxDisplacementPx: number
  memory: MemorySample
  memoryAtReady?: MemorySample
}

export interface CspResult {
  lib: string
  mode: "inline" | "strict"
  violations: { directive: string; blockedURI: string; sample?: string; source?: string }[]
  ready: boolean
  rendered: boolean
  laidOut: boolean
  layoutCompute: string
  errors: string[]
  counts?: { nodes: number; edges: number }
  layoutColdMs?: number
}

export interface BundleFile {
  file: string
  gzKB: number
}

export interface BundleResult {
  /** Gate figure: adapter + library code for each implementation, React and app-shared code external, gz. */
  perLibrary: Record<string, { gzKB: number; files: BundleFile[] }>
  /** Lazy chunks of the real app build (Vite manifest), gz, for context. */
  appManifest: { chunk: string; note: string; gzKB: number; files: BundleFile[] }[]
  /** Library packages only (no adapter code), gz. */
  libraryOnly: Record<string, { gzKB: number; packages: string[] }>
}

export interface ControlRun {
  meta: Record<string, unknown>
  scenarios: ScenarioSummary[]
  samples?: RunSample[]
}

export interface BenchResults {
  meta?: Record<string, unknown>
  /** Fix-round control runs (culling, label LOD, memory baseline), measured separately and merged. */
  controls?: ControlRun
  scenarios: ScenarioSummary[]
  production: ScenarioSummary[]
  csp: CspResult[]
  bundle: BundleResult
  samples?: RunSample[]
}

const medianStats = (xs: FrameStats[]): FrameStats => ({ fps: median(xs.map((x) => x.fps)), p95FrameMs: median(xs.map((x) => x.p95FrameMs)), frames: median(xs.map((x) => x.frames)) })
const medianOrNull = (xs: (number | null)[]): number | null => {
  const v = xs.filter((x): x is number => x !== null)
  return v.length ? median(v) : null
}

const controlSuffix = (s: ControlSettings) => `${s.cull === undefined ? "" : `|cull=${s.cull ? 1 : 0}`}${s.lod === undefined ? "" : `|lod=${s.lod}`}`

export const scenarioKey = (s: { lib: string; dataset: string; throttle: number; connect: boolean; tuned: boolean } & ControlSettings) =>
  `${s.lib}|${s.dataset}|${s.throttle}x|connect=${s.connect ? 1 : 0}|tuned=${s.tuned ? 1 : 0}${controlSuffix(s)}`

const memoryMedian = (xs: MemorySample[]): MemorySample => ({
  jsHeapUsedMB: median(xs.map((m) => m.jsHeapUsedMB)),
  jsHeapTotalMB: median(xs.map((m) => m.jsHeapTotalMB)),
  rendererFootprintMB: medianOrNull(xs.map((m) => m.rendererFootprintMB)),
  rendererRssMB: medianOrNull(xs.map((m) => m.rendererRssMB)),
  domNodes: medianOrNull(xs.map((m) => m.domNodes)),
  jsEventListeners: medianOrNull(xs.map((m) => m.jsEventListeners)),
})

/** Median of each metric over the repeats of one scenario (the displacement keeps the worst run). */
export function summarize(samples: RunSample[]): ScenarioSummary[] {
  const groups = new Map<string, RunSample[]>()
  for (const s of samples) groups.set(scenarioKey(s), [...(groups.get(scenarioKey(s)) ?? []), s])
  return [...groups.values()].map((g) => {
    const first = g[0]
    return {
      lib: first.lib,
      dataset: first.dataset,
      throttle: first.throttle,
      connect: first.connect,
      tuned: first.tuned,
      ...(first.cull === undefined ? {} : { cull: first.cull }),
      ...(first.lod === undefined ? {} : { lod: first.lod }),
      runs: g.length,
      counts: first.counts,
      layoutColdMs: median(g.map((s) => s.layoutColdMs)),
      layoutWarmMs: medianOrNull(g.map((s) => s.layoutWarmMs)),
      layoutComputeMs: medianOrNull(g.map((s) => s.layoutComputeMs)),
      layoutCompute: [...new Set(g.map((s) => s.layoutCompute))].join("/"),
      panZoom: medianStats(g.map((s) => s.panZoom)),
      pan: medianStats(g.map((s) => s.pan)),
      zoom: medianStats(g.map((s) => s.zoom)),
      drag: medianStats(g.map((s) => s.drag)),
      vsyncMs: medianOrNull(g.map((s) => s.vsyncMs)),
      maxDisplacementPx: Math.max(...g.map((s) => s.maxDisplacementPx)),
      memory: memoryMedian(g.map((s) => s.memory)),
      ...(g.every((s) => s.memoryAtReady) ? { memoryAtReady: memoryMedian(g.map((s) => s.memoryAtReady!)) } : {}),
    }
  })
}

/**
 * Rendered node/edge counts must be equal across libraries for the same dataset and settings (the cap
 * counts association nodes, so the comparison is on what each canvas actually renders). Returns the mismatches.
 */
export function countMismatches(samples: RunSample[]): string[] {
  const byScenario = new Map<string, Map<string, string>>()
  for (const s of samples) {
    const key = `${s.dataset}|connect=${s.connect ? 1 : 0}|tuned=${s.tuned ? 1 : 0}${controlSuffix(s)}`
    const m = byScenario.get(key) ?? new Map<string, string>()
    m.set(`${s.lib} ${s.throttle}x #${s.repeat}`, `${s.counts.nodes}/${s.counts.edges}`)
    byScenario.set(key, m)
  }
  const out: string[] = []
  for (const [key, m] of byScenario) {
    if (new Set(m.values()).size > 1) out.push(`${key}: ${[...m].map(([k, v]) => `${k}=${v}`).join(", ")}`)
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------
// Report

export const LIBS = ["cytoscape", "reactflow"] as const
export const THROTTLES = [1, 4] as const
const LIB_LABEL: Record<string, string> = { cytoscape: "Cytoscape.js", reactflow: "React Flow" }

/** Gate thresholds (UI_DESIGN §5 and ARCHITECTURE §10). */
export const GATES = { fpsM: 50, fpsS: 60, layoutSMs: 500, layoutMMs: 2000, displacementPx: 0.5, bundleKB: 200, memoryMB: 300 }

const f1 = (n: number | null | undefined) => (n === null || n === undefined || Number.isNaN(n) ? "n/a" : n.toFixed(1))
const f0 = (n: number | null | undefined) => (n === null || n === undefined || Number.isNaN(n) ? "n/a" : Math.round(n).toString())
const verdict = (pass: boolean | null, value: string) => (pass === null ? `n/a (${value})` : `${pass ? "PASS" : "FAIL"} (${value})`)

function find(results: BenchResults, lib: string, dataset: string, throttle: number, connect = false): ScenarioSummary | undefined {
  return results.scenarios.find((s) => s.lib === lib && s.dataset === dataset && s.throttle === throttle && s.connect === connect && s.tuned)
}

function cspCell(results: BenchResults, lib: string): string {
  const inline = results.csp.find((c) => c.lib === lib && c.mode === "inline")
  const strict = results.csp.find((c) => c.lib === lib && c.mode === "strict")
  if (!inline) return "n/a (not run)"
  const works = (c: CspResult) => c.ready && c.rendered && c.laidOut && c.violations.length === 0 && (lib !== "reactflow" || c.layoutCompute === "worker")
  const strictText = strict ? `; without 'unsafe-inline': ${strict.violations.length} violations, ${strict.rendered && strict.laidOut ? "renders" : "does not render"}` : ""
  return verdict(works(inline), `${inline.violations.length} violations, ${inline.rendered && inline.laidOut ? "renders and lays out" : "does not render"}${lib === "reactflow" ? `, layout ${inline.layoutCompute}` : ""}${strictText}`)
}

/** Control scenarios (fix round 1) by settings; `cull`/`lod` undefined = default. */
function findControl(results: BenchResults, lib: string, dataset: string, throttle: number, settings: ControlSettings): ScenarioSummary | undefined {
  return results.controls?.scenarios.find((s) => s.lib === lib && s.dataset === dataset && s.throttle === throttle && !s.connect && s.tuned && s.cull === settings.cull && s.lod === settings.lod)
}

/**
 * The best React Flow adapter setting from the control runs: the culling choice with the higher 1× pan/zoom fps
 * at M (default label LOD). No incumbent advantage: this column, not the default, is the React Flow candidate.
 */
export function bestReactFlowCull(results: BenchResults): boolean | undefined {
  const options = [false, true]
    .map((cull) => ({ cull, s: findControl(results, "reactflow", "M", 1, { cull }) }))
    .filter((o): o is { cull: boolean; s: ScenarioSummary } => o.s !== undefined)
  if (!options.length) return undefined
  return options.sort((a, b) => b.s.panZoom.fps - a.s.panZoom.fps)[0].cull
}

type Column = { label: string; lib: string; get: (dataset: string, throttle: number) => ScenarioSummary | undefined; memory: () => ScenarioSummary | undefined; source: string }

function columns(results: BenchResults): Column[] {
  const best = bestReactFlowCull(results)
  const cols: Column[] = LIBS.map((lib) => ({
    label: `${LIB_LABEL[lib]}${lib === "reactflow" ? " (adapter default)" : ""} (main run; memory: control run)`,
    lib,
    get: (d: string, t: number) => find(results, lib, d, t),
    // Memory: the control run's L sample has both the at-ready and the post-interaction figure.
    memory: () => findControl(results, lib, "L", 1, {}) ?? find(results, lib, "L", 1),
    source: "main run",
  }))
  if (best !== undefined) {
    cols.push({
      label: `React Flow (best control: cull=${best ? 1 : 0}) (control run)`,
      lib: "reactflow",
      get: (d: string, t: number) => findControl(results, "reactflow", d, t, { cull: best }),
      // Above 150 nodes the default culls, so cull=1 at L is the default L run.
      memory: () => findControl(results, "reactflow", "L", 1, { cull: best }) ?? (best ? findControl(results, "reactflow", "L", 1, {}) : undefined),
      source: "control run",
    })
  }
  return cols
}

const budget = (within: boolean | null, value: string) => (within === null ? `n/a (${value})` : `${within ? "within budget" : "over budget"} (${value})`)

/**
 * Hard gates (UI_DESIGN §5), PASS/FAIL. Decided at 1×; at 4× the same rows are additional information only.
 */
export function hardGateTable(results: BenchResults, throttle = 1): string {
  const cols = columns(results)
  const lines = [`| Hard gate | Gate (must pass) | ${cols.map((c) => c.label.replace("; memory: control run", "")).join(" | ")} |`, `|---|---|${cols.map(() => "---|").join("")}`]
  const row = (criterion: string, gate: string, cell: (c: Column) => string) => lines.push(`| ${criterion} | ${gate} | ${cols.map(cell).join(" | ")} |`)
  const fps = (dataset: string, gate: number) => (c: Column) => {
    const s = c.get(dataset, throttle)
    return s ? verdict(s.panZoom.fps >= gate, `${f1(s.panZoom.fps)} fps, p95 ${f1(s.panZoom.p95FrameMs)} ms`) : "n/a (not run)"
  }
  row("Pan/zoom fps at 1k visible elements (M)", "≥ 50 fps", fps("M", GATES.fpsM))
  row("Pan/zoom fps at 300 visible elements (S)", "≥ 60 fps", fps("S", GATES.fpsS))
  row("Works under the §4.9 CSP (no `unsafe-eval`)", "Yes", (c) => (c.source === "control run" ? "same as adapter default (culling does not affect CSP)" : cspCell(results, c.lib)))
  row("Incremental add: displacement of existing nodes", "0 px", (c) => {
    const xs = ["S", "M", "L", "hub", "parallel", "labels"].map((d) => c.get(d, throttle)?.maxDisplacementPx).filter((x): x is number => x !== undefined)
    return xs.length ? verdict(Math.max(...xs) < GATES.displacementPx, `max ${Math.max(...xs).toFixed(2)} px over ${xs.length} datasets${c.source === "control run" ? ` (S, M${xs.length > 2 ? ", L" : ""} only: a weaker check than the 6-dataset columns)` : ""}`) : "n/a (not run)"
  })
  row("Keyboard navigation and a11y overlay feasibility", "Feasible", () => "Task 6 (not measured)")
  return lines.join("\n")
}

/** Weighted criteria that carry a budget (UI_DESIGN §5): within/over budget, never PASS/FAIL. */
export function budgetTable(results: BenchResults, throttle = 1): string {
  const cols = columns(results)
  const lines = [`| Weighted criterion with budget | Budget | Weight | ${cols.map((c) => c.label).join(" | ")} |`, `|---|---|---|${cols.map(() => "---|").join("")}`]
  const row = (criterion: string, b: string, w: number, cell: (c: Column) => string) => lines.push(`| ${criterion} | ${b} | ${w} | ${cols.map(cell).join(" | ")} |`)
  row("Initial layout time S / M", "≤ 0.5 s / ≤ 2 s", 15, (c) => {
    const s = c.get("S", throttle)
    const m = c.get("M", throttle)
    return s && m ? budget(s.layoutColdMs <= GATES.layoutSMs && m.layoutColdMs <= GATES.layoutMMs, `${(s.layoutColdMs / 1000).toFixed(2)} s / ${(m.layoutColdMs / 1000).toFixed(2)} s`) : "n/a (not run)"
  })
  row("Bundle size added (gz)", "≤ 200 KB lazy chunk", 5, (c) => {
    const b = results.bundle.perLibrary[c.lib]
    return b ? budget(b.gzKB <= GATES.bundleKB, `${f1(b.gzKB)} KB`) : "n/a"
  })
  row("Memory at L (render cap 1,500), renderer footprint", "≤ 300 MB tab", 5, (c) => {
    if (throttle !== 1) return "measured at 1× only"
    const s = c.memory()
    if (!s) return "n/a (not run)"
    const after = s.memory.rendererFootprintMB
    const ready = s.memoryAtReady?.rendererFootprintMB
    return budget(after === null ? null : after <= GATES.memoryMB, `after interaction ${f0(after)} MB${ready === undefined ? "" : `; at ready ${f0(ready)} MB`}`)
  })
  return lines.join("\n")
}

/** Back-compat name: the 1× hard gates. */
export const gateTable = (results: BenchResults) => hardGateTable(results, 1)

/** UI_DESIGN §5 weighted criteria with the measured values (no scores: scoring is Task 6). */
export function weightedTable(results: BenchResults): string {
  const lines = [`| Criterion | Weight | ${LIBS.map((l) => `${LIB_LABEL[l]} 1× / 4×`).join(" | ")} |`, `|---|---|${LIBS.map(() => "---|").join("")}`]
  const both = (lib: string, pick: (s: ScenarioSummary) => string, dataset: string) =>
    THROTTLES.map((t) => {
      const s = find(results, lib, dataset, t)
      return s ? pick(s) : "n/a"
    }).join(" / ")
  lines.push(`| Pan/zoom fps at 1k visible elements (M) | 20 | ${LIBS.map((l) => both(l, (s) => `${f1(s.panZoom.fps)} fps (p95 ${f1(s.panZoom.p95FrameMs)} ms)`, "M")).join(" | ")} |`)
  lines.push(
    `| Initial layout time S / M | 15 | ${LIBS.map((l) =>
      THROTTLES.map((t) => {
        const s = find(results, l, "S", t)
        const m = find(results, l, "M", t)
        return s && m ? `${f0(s.layoutColdMs)} ms / ${f0(m.layoutColdMs)} ms` : "n/a"
      }).join(" · "),
    ).join(" | ")} |`,
  )
  lines.push(`| Drag-to-connect and inline creation UX quality (team review, 5 tasks) | 20 | ${LIBS.map(() => "Task 6").join(" | ")} |`)
  lines.push(`| Node card richness (icon, badges, ClaimMarks legibility at 100% zoom) | 15 | ${LIBS.map(() => "Task 6").join(" | ")} |`)
  lines.push(`| Keyboard navigation and a11y overlay feasibility | 10 | ${LIBS.map(() => "Task 6").join(" | ")} |`)
  lines.push(`| Bundle size added (gz) | 5 | ${LIBS.map((l) => `${f1(results.bundle.perLibrary[l]?.gzKB)} KB (throttle-independent)`).join(" | ")} |`)
  lines.push(`| Memory at L (render cap 1,500) | 5 | ${LIBS.map((l) => both(l, (s) => `footprint ${f0(s.memory.rendererFootprintMB)} MB (RSS ${f0(s.memory.rendererRssMB)}, heap ${f0(s.memory.jsHeapUsedMB)})`, "L")).join(" | ")} |`)
  lines.push(`| Dev ergonomics (style mapping, testability with Playwright) | 10 | ${LIBS.map(() => "Task 6").join(" | ")} |`)
  return lines.join("\n")
}

function detailTable(rows: ScenarioSummary[]): string {
  const lines = [
    "| Library | Dataset | Throttle | Rendered nodes / edges | DOM nodes / edges | Layout cold (compute) | Layout warm | Where | Pan+zoom fps (p95 ms) | Pan fps | Zoom fps | Drag fps | Add 20: max Δ px | JS heap MB | Renderer footprint MB | Renderer RSS MB | DOM nodes |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ]
  const sorted = [...rows].sort((a, b) => a.lib.localeCompare(b.lib) || a.throttle - b.throttle || a.dataset.localeCompare(b.dataset) || Number(a.connect) - Number(b.connect))
  for (const s of sorted) {
    lines.push(
      `| ${LIB_LABEL[s.lib] ?? s.lib} | ${s.dataset}${s.connect ? " (connect=1)" : ""} | ${s.throttle}× | ${s.counts.nodes} / ${s.counts.edges} | ${s.counts.domNodes ?? "canvas"} / ${s.counts.domEdges ?? "canvas"} | ${f0(s.layoutColdMs)} ms (${f0(s.layoutComputeMs)}) | ${f0(s.layoutWarmMs)} ms | ${s.layoutCompute} | ${f1(s.panZoom.fps)} (${f1(s.panZoom.p95FrameMs)}) | ${f1(s.pan.fps)} | ${f1(s.zoom.fps)} | ${f1(s.drag.fps)} | ${s.maxDisplacementPx.toFixed(2)} | ${f1(s.memory.jsHeapUsedMB)} | ${f0(s.memory.rendererFootprintMB)} | ${f0(s.memory.rendererRssMB)} | ${f0(s.memory.domNodes)} |`,
    )
  }
  return lines.join("\n")
}

const settingsLabel = (s: ControlSettings) => `cull=${s.cull === undefined ? "default" : s.cull ? 1 : 0}, lod=${s.lod === undefined ? "0.4 (default)" : s.lod}`

/** Control-run fps rows (fix round 1). */
export function controlFpsTable(results: BenchResults): string {
  const rows = (results.controls?.scenarios ?? []).filter((s) => s.dataset !== "L")
  const lines = ["| Library | Settings | Dataset | Throttle | Pan+zoom fps (p95 ms) | Pan fps | Zoom fps | Layout cold | Runs |", "|---|---|---|---|---|---|---|---|---|"]
  const sorted = [...rows].sort((a, b) => a.lib.localeCompare(b.lib) || settingsLabel(a).localeCompare(settingsLabel(b)) || a.dataset.localeCompare(b.dataset) || a.throttle - b.throttle)
  for (const s of sorted)
    lines.push(`| ${LIB_LABEL[s.lib]} | ${settingsLabel(s)} | ${s.dataset} | ${s.throttle}× | ${f1(s.panZoom.fps)} (${f1(s.panZoom.p95FrameMs)}) | ${f1(s.pan.fps)} | ${f1(s.zoom.fps)} | ${f0(s.layoutColdMs)} ms | ${s.runs} |`)
  return lines.join("\n")
}

/** Memory at ready vs after interaction, L cap 1500, 1× (fix round 1). */
export function controlMemoryTable(results: BenchResults): string {
  const rows = (results.controls?.scenarios ?? []).filter((s) => s.dataset === "L")
  const lines = [
    "| Library | Settings | Footprint at ready | Footprint after interaction | JS heap at ready | JS heap after | DOM nodes at ready / after | RSS at ready / after |",
    "|---|---|---|---|---|---|---|---|",
  ]
  for (const s of rows) {
    const r = s.memoryAtReady
    lines.push(
      `| ${LIB_LABEL[s.lib]} | ${settingsLabel(s)} | ${f0(r?.rendererFootprintMB)} MB | ${f0(s.memory.rendererFootprintMB)} MB | ${f1(r?.jsHeapUsedMB)} MB | ${f1(s.memory.jsHeapUsedMB)} MB | ${f0(r?.domNodes)} / ${f0(s.memory.domNodes)} | ${f0(r?.rendererRssMB)} / ${f0(s.memory.rendererRssMB)} MB |`,
    )
  }
  return lines.join("\n")
}

function cspTable(results: BenchResults): string {
  const lines = ["| Library | style-src | Violations | Ready | Renders | Lays out | Layout compute | Rendered nodes / edges | Errors |", "|---|---|---|---|---|---|---|---|---|"]
  for (const c of results.csp) {
    const v = c.violations.length ? c.violations.map((x) => `${x.directive}: ${x.blockedURI || "inline"}${x.sample ? ` \`${x.sample.slice(0, 60)}\`` : ""}`).join("; ") : "0"
    lines.push(
      `| ${LIB_LABEL[c.lib]} | ${c.mode === "inline" ? "'self' 'unsafe-inline'" : "'self'"} | ${v} | ${c.ready ? "yes" : "no"} | ${c.rendered ? "yes" : "no"} | ${c.laidOut ? "yes" : "no"} | ${c.layoutCompute} | ${c.counts ? `${c.counts.nodes} / ${c.counts.edges}` : "n/a"} | ${c.errors.length ? c.errors.join("; ").slice(0, 200) : "none"} |`,
    )
  }
  return lines.join("\n")
}

function bundleTables(b: BundleResult): string {
  const lines = ["| Implementation | Added gz (gate figure) | Files |", "|---|---|---|"]
  for (const lib of LIBS) {
    const x = b.perLibrary[lib]
    if (x) lines.push(`| ${LIB_LABEL[lib]} | ${f1(x.gzKB)} KB | ${x.files.map((f) => `${f.file} ${f1(f.gzKB)} KB`).join("; ")} |`)
  }
  lines.push("", "| Library packages only | gz | Packages |", "|---|---|---|")
  for (const [lib, x] of Object.entries(b.libraryOnly)) lines.push(`| ${LIB_LABEL[lib] ?? lib} | ${f1(x.gzKB)} KB | ${x.packages.join(", ")} |`)
  lines.push("", "| App build lazy chunk (Vite manifest) | gz | Notes | Files |", "|---|---|---|---|")
  for (const c of b.appManifest) lines.push(`| ${c.chunk} | ${f1(c.gzKB)} KB | ${c.note} | ${c.files.map((f) => `${f.file} ${f1(f.gzKB)} KB`).join("; ")} |`)
  // Results recorded before React Flow left the app build carry the old row label (bundle.ts now labels it "bench-mode build").
  if (b.appManifest.some((c) => c.chunk === "ReactFlowCanvas lazy chunk (+ layout worker)"))
    lines.push(
      "",
      "React Flow is dev/bench only since the spike's final fix (ADR-0014): the app build emits no React Flow chunk, CSS or layout worker (`pnpm --dir apps/web test:build`). The React Flow row above was measured while it was still an app lazy chunk; `bench/bundle.ts` now measures it from the app pages built in mode `bench` (same chunk contents).",
    )
  return lines.join("\n")
}

/**
 * How robust each React Flow fps hard-gate verdict is to the observed session-to-session spread `variancePct`.
 * Uses the React Flow candidate column (best control if measured, else the adapter default), 1×.
 */
export function fpsVarianceVerdicts(results: BenchResults, variancePct: number): string {
  const best = bestReactFlowCull(results)
  const candidate = (dataset: string) => (best !== undefined ? findControl(results, "reactflow", dataset, 1, { cull: best }) : undefined) ?? find(results, "reactflow", dataset, 1)
  const v = variancePct / 100
  const robustFails: string[] = []
  let fragile = 0
  const parts: string[] = []
  for (const [name, gate] of [["M", GATES.fpsM], ["S", GATES.fpsS]] as const) {
    const s = candidate(name)
    if (!s) continue
    const fps = s.panZoom.fps
    const measured = `React Flow measured ${f1(fps)} fps against ≥ ${gate}`
    if (fps < gate) {
      const need = ((gate / fps - 1) * 100).toFixed(0)
      if (fps * (1 + v) < gate) {
        robustFails.push(name)
        parts.push(`**The ${name} gate fails robustly:** ${measured}, so it would need +${need}%. Even the ${variancePct.toFixed(0)}% session variance only lifts it to about ${f0(fps * (1 + v))} fps.`)
      } else {
        fragile++
        parts.push(`**The ${name} verdict is within the observed session variance:** ${measured}, so it needs +${need}%. A different session could plausibly pass ${name}.`)
      }
    } else if (fps * (1 - v) < gate) {
      fragile++
      parts.push(`**The ${name} verdict is within the observed session variance:** ${measured} and passes by ${((fps / gate - 1) * 100).toFixed(0)}%. A different session could plausibly fail ${name}.`)
    } else {
      parts.push(`**The ${name} gate passes robustly:** ${measured}.`)
    }
  }
  if (!fragile) parts.push("No hard-gate fps verdict is close enough to its threshold for it to flip.")
  else if (robustFails.length)
    parts.push(`The decision ([ADR-0014](../decisions/0014-graph-library-spike-result.md)) therefore rests on the ${robustFails.join(" and ")} gate${robustFails.length > 1 ? "s" : ""} alone.`)
  else parts.push("A React Flow fps verdict could flip in another session: re-measure before relying on it.")
  return parts.join(" ")
}

/** Session-to-session spread: React Flow M 1× pan+zoom fps, main run (default) vs control run (cull=1 = default). */
function sessionNote(results: BenchResults): string {
  const main = find(results, "reactflow", "M", 1)
  const ctrl = findControl(results, "reactflow", "M", 1, { cull: true })
  const mainL = find(results, "reactflow", "L", 1)
  const ctrlL = findControl(results, "reactflow", "L", 1, {})
  if (!main || !ctrl) return ""
  const diff = (Math.abs(ctrl.panZoom.fps - main.panZoom.fps) / main.panZoom.fps) * 100
  return `**Sessions.** Columns tagged "(main run)" and "(control run)" come from two measurement sessions on the same machine and Chrome version. The same React Flow configuration (default culling, M, 1×) measured ${f1(main.panZoom.fps)} fps in the main run and ${f1(ctrl.panZoom.fps)} fps in the control run, a ${diff.toFixed(0)}% difference${mainL && ctrlL ? `; React Flow L footprint after interaction was ${f0(mainL.memory.rendererFootprintMB)} MB (main) vs ${f0(ctrlL.memory.rendererFootprintMB)} MB (control)` : ""}. Treat session-to-session variance for React Flow as roughly that large. ${fpsVarianceVerdicts(results, diff)}`
}

const P95_NOTE =
  "**p95 method differs by column.** Main-run pan+zoom p95 is the larger of the two windows' p95 (method at the time; traces are not stored, so it cannot be recomputed). Control-run p95 pools the frame intervals of both windows (`fpsFromWindows`). fps (the gated value) is computed the same way in both."

/** The full markdown report (docs/benchmarks/2026-12-graph-spike.md). */
export function renderReport(results: BenchResults, extra: { machine: string; method: string; reproduce: string; caveats: string; validity: string }): string {
  return [
    "# M1.1 graph library spike: benchmark measurements",
    "",
    "Generated by `apps/web/bench/run.ts` (UI_DESIGN §5, M1.1 Task 5). Synthetic data only. This file reports measurements; it does **not** score the subjective criteria or choose the library (Task 6).",
    "",
    "## Machine and browser",
    "",
    extra.machine,
    "",
    "## Method",
    "",
    extra.method,
    "",
    "## Hard gates (UI_DESIGN §5), decided at 1×",
    "",
    "PASS/FAIL. Tuned settings (`tuned=1`), medians of 3 runs. The displacement gate uses the worst run over all datasets. The React Flow \"best control\" column is the culling setting with the higher 1× M fps in the control run (see Control runs); there is no incumbent advantage, so that column is the React Flow candidate.",
    "",
    hardGateTable(results, 1),
    "",
    P95_NOTE,
    "",
    sessionNote(results),
    "",
    "## Weighted criteria with budgets, 1×",
    "",
    "Within/over budget, not PASS/FAIL: these rows carry weight in the decision rule. Memory comes from the control run's L samples (both at-ready and post-interaction footprints measured there).",
    "",
    budgetTable(results, 1),
    "",
    "## Additional: 4× CPU throttle (not gating)",
    "",
    "UI_DESIGN §5 calls the 4× run additional. Shown for context; it does not decide a gate or budget.",
    "",
    hardGateTable(results, 4),
    "",
    budgetTable(results, 4),
    "",
    "## Weighted criteria: measured values (not scored)",
    "",
    "Main-run figures. Memory here (and in \"All scenarios\") is the main run's post-interaction footprint, so it differs from the control-run memory in the budget table (different sessions; see Sessions above).",
    "",
    weightedTable(results),
    "",
    ...(results.controls
      ? [
          "## Control runs (fix round 1): culling, label LOD, memory baseline",
          "",
          String(results.controls.meta.description ?? ""),
          "",
          controlFpsTable(results),
          "",
          "Memory, L (cap 1,500), 1×, medians of 3:",
          "",
          controlMemoryTable(results),
          "",
        ]
      : []),
    "## All scenarios, tuned settings (`tuned=1`, medians of 3)",
    "",
    "Main run. Where a figure differs from the budget or control tables (e.g. React Flow L memory), the difference is between sessions, not settings.",
    "",
    detailTable(results.scenarios),
    "",
    "## Production settings (context only, `tuned=0`, S and M)",
    "",
    detailTable(results.production),
    "",
    "## CSP (production-like bench build, served with the §4.9 policy)",
    "",
    cspTable(results),
    "",
    "## Bundle (gz)",
    "",
    bundleTables(results.bundle),
    "",
    "## Measurement validity checks",
    "",
    extra.validity,
    "",
    "## Caveats",
    "",
    extra.caveats,
    "",
    "## How to reproduce",
    "",
    extra.reproduce,
    "",
  ].join("\n")
}
