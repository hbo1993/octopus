/**
 * Playwright benchmark runner for the M1.1 graph library spike (UI_DESIGN §5, Task 5). Synthetic data only.
 *
 *   pnpm --dir apps/web bench:run [--throttle 1|4] [--lib cytoscape|reactflow] [--dataset S|M|L|hub|parallel|labels]
 *                                 [--repeats 3] [--dsf 2] [--no-build] [--skip-csp] [--skip-bundle] [--out <path-without-ext>]
 *
 * Measures the production-like bench build (bench.html + vite.bench.config.ts, served by Vite preview), never
 * the dev server. Every run uses a fresh browser (headed Google Chrome, 1440×900, reducedMotion "reduce"):
 * load → ready → cold layout → warm layout → Chrome trace of a scripted 5 s pan + 5 s wheel zoom + 3 s node
 * drag → addNodes(20) displacement → memory. fps comes from trace frame timings inside each interaction
 * window only (metrics.ts). A full run (no filters) writes docs/benchmarks/2026-12-graph-spike.{md,json};
 * a filtered run writes node_modules/.tmp/bench-partial.{md,json} unless --out is given.
 */
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "@playwright/test"

import { measureBundles } from "./bundle.ts"
import { buildBench, cspHeader, startBenchPreview } from "./csp-preview.ts"
import {
  countMismatches,
  fpsFromTrace,
  fpsFromWindows,
  renderReport,
  scenarioKey,
  summarize,
  vsyncIntervalMs,
  type BenchResults,
  type BundleResult,
  type CspResult,
  type FrameStats,
  type MemorySample,
  type RunSample,
  type TraceEvent,
} from "./metrics.ts"

const webRoot = path.resolve(import.meta.dirname, "..")
const repoRoot = path.resolve(webRoot, "../..")

const ALL_LIBS = ["cytoscape", "reactflow"]
const ALL_DATASETS = ["S", "M", "L", "hub", "parallel", "labels"]
const VIEWPORT = { width: 1440, height: 900 }
const CAP = 1500
const PAN_MS = 5000
const ZOOM_MS = 5000
const DRAG_MS = 3000
const READY_TIMEOUT_MS = 240_000

/** The subset of window.__octopusBench (src/bench/benchHooks.ts) the runner drives. */
interface Bench {
  ready: Promise<void>
  visibleCounts(): { nodes: number; edges: number; domNodes?: number; domEdges?: number }
  layoutMs(): { cold: number; warm: number | null; computeMs: number | null }
  layoutCompute(): string
  runLayout(): Promise<number>
  addNodes(n: number): Promise<{ maxDisplacementPx: number }>
  positions(): Record<string, { x: number; y: number }>
  screenPositionOf(id: string): { x: number; y: number } | null
  summary(): { nodes: { id: string }[] }
  zoom(): number | null
}
type BenchWindow = Window & { __octopusBench?: Bench; __cardSeen?: boolean; __cspViolations?: CspResult["violations"] }

interface Options {
  libs: string[]
  datasets: string[]
  throttles: number[]
  repeats: number
  dsf: number
  build: boolean
  csp: boolean
  bundle: boolean
  production: boolean
  out: string
  full: boolean
  /** --controls: run only the fix-round control matrix and merge it into the existing results JSON at --out. */
  controls: boolean
}

function parseArgs(argv: string[]): Options {
  const get = (name: string) => {
    const i = argv.indexOf(`--${name}`)
    return i >= 0 ? argv[i + 1] : undefined
  }
  const lib = get("lib")
  const dataset = get("dataset")
  const throttle = get("throttle")
  if (lib && !ALL_LIBS.includes(lib)) throw new Error(`--lib must be one of ${ALL_LIBS.join(", ")}`)
  if (dataset && !ALL_DATASETS.includes(dataset)) throw new Error(`--dataset must be one of ${ALL_DATASETS.join(", ")}`)
  const full = !lib && !dataset && !throttle && !get("repeats")
  const controls = argv.includes("--controls")
  const skips = argv.filter((a) => a.startsWith("--skip-"))
  // Never overwrite the committed results with a partial run: a full run that skips parts needs an explicit --out.
  if (full && !controls && skips.length && !get("out")) throw new Error(`refusing to write docs/benchmarks with ${skips.join(" ")}; pass --out <path> for a partial run`)
  return {
    libs: lib ? [lib] : ALL_LIBS,
    datasets: dataset ? [dataset] : ALL_DATASETS,
    throttles: throttle ? [Number(throttle)] : [1, 4],
    repeats: Number(get("repeats") ?? 3),
    dsf: Number(get("dsf") ?? 2),
    build: !argv.includes("--no-build"),
    csp: !argv.includes("--skip-csp"),
    bundle: !argv.includes("--skip-bundle"),
    production: !argv.includes("--skip-production"),
    out: get("out") ?? (full || controls ? path.join(repoRoot, "docs/benchmarks/2026-12-graph-spike") : path.join(webRoot, "node_modules/.tmp/bench-partial")),
    full,
    controls,
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function launch(): Promise<Browser> {
  // Headed Chrome (the display drives frames at its real refresh rate); occlusion/background throttling off.
  return chromium.launch({
    channel: "chrome",
    headless: false,
    args: ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "--window-position=0,0"],
  })
}

async function newPage(browser: Browser, dsf: number): Promise<{ context: BrowserContext; page: Page; cdp: CDPSession }> {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: dsf, reducedMotion: "reduce", colorScheme: "light" })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  return { context, page, cdp }
}

function benchUrl(base: string, s: { lib: string; dataset: string; connect: boolean; tuned: boolean; cull?: boolean; lod?: number }) {
  const q = new URLSearchParams({ lib: s.lib, dataset: s.dataset, cap: String(CAP), theme: "light" })
  if (s.connect) q.set("connect", "1")
  if (s.tuned) q.set("tuned", "1")
  if (s.cull !== undefined) q.set("cull", s.cull ? "1" : "0")
  if (s.lod !== undefined) q.set("lod", String(s.lod))
  return `${base}?${q.toString()}`
}

async function waitReady(page: Page) {
  await page.waitForFunction(() => (window as BenchWindow).__octopusBench !== undefined, null, { timeout: 60_000 })
  await page.evaluate((ms) => Promise.race([(window as BenchWindow).__octopusBench!.ready, new Promise((_, rej) => setTimeout(() => rej(new Error("ready timeout")), ms))]), READY_TIMEOUT_MS)
}

/** Grid point inside the canvas, far from every node, so pan/zoom never start on or hover a node. */
async function emptyPoint(page: Page): Promise<{ x: number; y: number; d: number }> {
  return page.evaluate(() => {
    const b = (window as BenchWindow).__octopusBench!
    const rect = document.querySelector('[role="application"]')!.getBoundingClientRect()
    const pts = Object.keys(b.positions())
      .map((id) => b.screenPositionOf(id))
      .filter((p): p is { x: number; y: number } => p !== null)
    let best = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, d: -1 }
    for (let gx = 0; gx <= 24; gx++) {
      for (let gy = 0; gy <= 14; gy++) {
        const x = rect.left + 260 + ((rect.width - 520) * gx) / 24
        const y = rect.top + 160 + ((rect.height - 320) * gy) / 14
        let d = Infinity
        for (const p of pts) d = Math.min(d, Math.hypot(p.x - x, p.y - y))
        if (d > best.d) best = { x, y, d }
      }
    }
    return best
  })
}

/** Plain (non-association) node nearest the canvas centre, for the drag window. */
async function centreNode(page: Page): Promise<{ id: string; x: number; y: number }> {
  return page.evaluate(() => {
    const b = (window as BenchWindow).__octopusBench!
    const rect = document.querySelector('[role="application"]')!.getBoundingClientRect()
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    let best = { id: "", x: cx, y: cy, d: Infinity }
    for (const n of b.summary().nodes) {
      const p = b.screenPositionOf(n.id)
      if (!p) continue
      const d = Math.hypot(p.x - cx, p.y - cy)
      if (d < best.d) best = { id: n.id, x: p.x, y: p.y, d }
    }
    return { id: best.id, x: best.x, y: best.y }
  })
}

const mark = (page: Page, name: string) => page.evaluate((n) => void performance.mark(n), name)
const zoomOf = (page: Page) => page.evaluate(() => (window as BenchWindow).__octopusBench!.zoom())

/**
 * Per-event wheel delta so that a burst of 10 events changes the zoom by about ×1.6. Wheel sensitivity differs
 * per library (and Cytoscape treats bursts differently from single events), so calibrate with bursts at the
 * same cadence as the measured window (back to back, each awaited), twice, undoing each burst.
 */
/**
 * Wheel events through CDP with up to 3 in flight. Chrome acknowledges an awaited wheel dispatch only after
 * about two frames, so strictly sequential wheels would cap zoom input at half the display rate (measured:
 * exactly 60 events/s at 120 Hz). Three in flight keeps every frame supplied while bounding any backlog.
 */
function wheeler(cdp: CDPSession, x: number, y: number) {
  const inflight: Promise<unknown>[] = []
  return {
    async send(deltaY: number) {
      if (inflight.length >= 3) await inflight.shift()
      inflight.push(cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY }))
    },
    flush: () => Promise.all(inflight.splice(0)),
  }
}

async function calibrateWheel(page: Page, wheel: ReturnType<typeof wheeler>): Promise<number> {
  let delta = 20
  for (let i = 0; i < 2; i++) {
    const z0 = await zoomOf(page)
    for (let k = 0; k < 10; k++) {
      await wheel.send(-delta)
    }
    await wheel.flush()
    await sleep(300)
    const z1 = await zoomOf(page)
    for (let k = 0; k < 10; k++) {
      await wheel.send(delta)
    }
    await wheel.flush()
    await sleep(300)
    if (!z0 || !z1 || Math.abs(Math.log(z1 / z0)) < 1e-3) {
      delta *= 4
      continue
    }
    delta = Math.min(400, Math.max(1, (delta * Math.log(1.6)) / Math.abs(Math.log(z1 / z0))))
  }
  return delta
}

function renderer(events: TraceEvent[]): number | undefined {
  return events.find((e) => e.name === "bench:pan:start")?.pid
}

function windowOf(events: TraceEvent[], name: string) {
  const start = events.find((e) => e.name === `bench:${name}:start`)?.ts
  const end = events.find((e) => e.name === `bench:${name}:end`)?.ts
  if (start === undefined || end === undefined) throw new Error(`trace marks for ${name} missing`)
  return { startUs: start, endUs: end }
}

function processMemoryMB(pid: number): { rss: number | null; footprint: number | null } {
  let rss: number | null = null
  let footprint: number | null = null
  try {
    rss = Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim()) / 1024
  } catch {
    /* process gone */
  }
  try {
    const out = execFileSync("footprint", ["-p", String(pid), "-f", "bytes"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
    const m = /Footprint:\s*([\d,]+)\s*B/i.exec(out) ?? /phys_footprint:\s*([\d,]+)/i.exec(out)
    if (m) footprint = Number(m[1].replace(/,/g, "")) / 1024 / 1024
  } catch {
    /* footprint unavailable */
  }
  return { rss, footprint }
}

async function measureMemory(browser: Browser, cdp: CDPSession): Promise<MemorySample & { renderers: { pid: number; rssMB: number | null; footprintMB: number | null }[] }> {
  await cdp.send("HeapProfiler.enable")
  await cdp.send("HeapProfiler.collectGarbage")
  await sleep(300)
  await cdp.send("Performance.enable")
  const { metrics } = await cdp.send("Performance.getMetrics")
  const metric = (n: string) => metrics.find((m) => m.name === n)?.value ?? NaN
  const dom: { nodes: number; jsEventListeners: number } | null = await cdp.send("Memory.getDOMCounters").catch(() => null)
  const bs = await browser.newBrowserCDPSession()
  const info = (await bs.send("SystemInfo.getProcessInfo")) as { processInfo: { type: string; id: number }[] }
  await bs.detach()
  const renderers = info.processInfo
    .filter((p) => p.type === "renderer")
    .map((p) => {
      const m = processMemoryMB(p.id)
      return { pid: p.id, rssMB: m.rss, footprintMB: m.footprint }
    })
  // One page per browser: the tab's renderer is the largest renderer (a spare renderer may exist).
  const tab = [...renderers].sort((a, b) => (b.rssMB ?? 0) - (a.rssMB ?? 0))[0]
  return {
    jsHeapUsedMB: metric("JSHeapUsedSize") / 1024 / 1024,
    jsHeapTotalMB: metric("JSHeapTotalSize") / 1024 / 1024,
    rendererRssMB: tab?.rssMB ?? null,
    rendererFootprintMB: tab?.footprintMB ?? null,
    domNodes: dom?.nodes ?? null,
    jsEventListeners: dom?.jsEventListeners ?? null,
    renderers,
  }
}

interface Scenario {
  lib: string
  dataset: string
  connect: boolean
  tuned: boolean
  throttle: number
  cull?: boolean
  lod?: number
}

type FullSample = RunSample & { memoryDetail: Awaited<ReturnType<typeof measureMemory>>; wheelDelta: number; inputEvents: { pan: number; zoom: number; drag: number }; emptyPointDistancePx: number; durationMs: number }

async function runOnce(base: string, s: Scenario, repeat: number, dsf: number): Promise<FullSample> {
  const t0 = Date.now()
  const browser = await launch()
  try {
    const { page, cdp } = await newPage(browser, dsf)
    const pageErrors: string[] = []
    page.on("pageerror", (e) => pageErrors.push(e.message))
    if (s.throttle > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: s.throttle })
    await page.goto(benchUrl(base, s), { waitUntil: "load" })
    await waitReady(page)
    if (pageErrors.length) throw new Error(`page errors: ${pageErrors.join("; ")}`)
    const cold = await page.evaluate(() => {
      const b = (window as BenchWindow).__octopusBench!
      return { ...b.layoutMs(), compute: b.layoutCompute() }
    })
    // Memory baseline right after ready (cold layout done, no interaction yet): the library's own cost.
    const memoryAtReady = await measureMemory(browser, cdp)
    await page.evaluate(() => (window as BenchWindow).__octopusBench!.runLayout())
    const warm = await page.evaluate(() => (window as BenchWindow).__octopusBench!.layoutMs())
    const counts = await page.evaluate(() => (window as BenchWindow).__octopusBench!.visibleCounts())
    await sleep(500)

    const start = await emptyPoint(page)
    await page.mouse.move(start.x, start.y)
    await sleep(200)
    const wheel = wheeler(cdp, start.x, start.y)
    const wheelDelta = await calibrateWheel(page, wheel)
    // Any hover card or selection card during the fps windows invalidates them (it repaints every frame).
    await page.evaluate(() => {
      const w = window as BenchWindow
      w.__cardSeen = document.querySelector('[data-testid="bench-card"]') !== null
      // The card is a direct child of the canvas surface (the parent of the GraphCanvas widget): watch only
      // that child list, so the observer adds no work when the canvas itself mounts or unmounts DOM.
      const surface = document.querySelector('[role="application"]')!.parentElement!
      new MutationObserver(() => {
        if (surface.querySelector(':scope > [data-testid="bench-card"]')) w.__cardSeen = true
      }).observe(surface, { childList: true })
    })
    const probeId = await page.evaluate(() => Object.keys((window as BenchWindow).__octopusBench!.positions())[0])
    const probe = () => page.evaluate((id) => (window as BenchWindow).__octopusBench!.screenPositionOf(id), probeId)
    const probeBefore = await probe()

    await sleep(300)
    await page.context().browser()!.startTracing(page, { categories: ["disabled-by-default-devtools.timeline.frame", "blink.user_timing"] })
    await sleep(300)

    // Pan: press on empty canvas and move along a Lissajous path for 5 s (as fast as the page acks input).
    await mark(page, "bench:pan:start")
    await page.mouse.down()
    let panned = false
    let tp = Date.now()
    let probed = false
    let panMoves = 0
    while (Date.now() - tp < PAN_MS) {
      panMoves++
      const t = (Date.now() - tp) / 1000
      await page.mouse.move(start.x + 220 * Math.sin((2 * Math.PI * t) / 2.5), start.y + 130 * Math.sin((2 * Math.PI * t) / 1.7))
      if (!probed && t > 0.6) {
        probed = true
        const p = await probe()
        panned = Boolean(p && probeBefore && Math.hypot(p.x - probeBefore.x, p.y - probeBefore.y) > 20)
      }
    }
    await page.mouse.move(start.x, start.y)
    await page.mouse.up()
    await mark(page, "bench:pan:end")

    // Zoom: wheel at the same empty point, direction flips every 10 events, so zoom oscillates inside its limits.
    const zooms: number[] = [(await zoomOf(page)) ?? NaN]
    await mark(page, "bench:zoom:start")
    tp = Date.now()
    let events = 0
    let sampled = false
    while (Date.now() - tp < ZOOM_MS) {
      const dir = Math.floor(events / 10) % 2 === 0 ? -1 : 1
      await wheel.send(dir * wheelDelta)
      events++
      if (!sampled && events === 10) {
        sampled = true
        zooms.push((await zoomOf(page)) ?? NaN)
      }
    }
    await wheel.flush()
    await mark(page, "bench:zoom:end")
    zooms.push((await zoomOf(page)) ?? NaN)
    const cardShown = await page.evaluate(() => Boolean((window as BenchWindow).__cardSeen))

    // Drag: the node nearest the centre, two 100 px circles in 3 s, released where it started.
    const node = await centreNode(page)
    await page.mouse.move(node.x, node.y)
    await sleep(150)
    await mark(page, "bench:drag:start")
    await page.mouse.down()
    tp = Date.now()
    let dragMoves = 0
    while (Date.now() - tp < DRAG_MS) {
      dragMoves++
      const a = (2 * Math.PI * (Date.now() - tp)) / 1500
      await page.mouse.move(node.x + 100 * Math.sin(a), node.y - 100 + 100 * Math.cos(a))
    }
    await page.mouse.move(node.x, node.y)
    await page.mouse.up()
    await mark(page, "bench:drag:end")
    await sleep(200)
    const buffer = await page.context().browser()!.stopTracing()

    const raw = JSON.parse(buffer.toString("utf8")) as { traceEvents?: TraceEvent[] } | TraceEvent[]
    const all = Array.isArray(raw) ? raw : (raw.traceEvents ?? [])
    const pid = renderer(all)
    // Frames must come from the page's renderer only; never fall back to every process's frames.
    if (pid === undefined) throw new Error("trace has no bench:pan:start mark with a pid; cannot select the page renderer")
    const events2 = all.filter((e) => e.pid === pid)
    const pan = windowOf(all, "pan")
    const zoom = windowOf(all, "zoom")
    const drag = windowOf(all, "drag")
    const panStats = fpsFromTrace(events2, pan)
    const zoomStats = fpsFromTrace(events2, zoom)
    // Pan+zoom = both windows together (frames / total window time), excluding the gap between them.
    const panZoom: FrameStats = fpsFromWindows(events2, [pan, zoom])

    // Close a connect picker the drag may have opened (connect=1), move off the canvas, then add 20 nodes.
    await page.keyboard.press("Escape")
    await page.mouse.move(start.x, start.y)
    const add = await page.evaluate(() => (window as BenchWindow).__octopusBench!.addNodes(20))
    const memory = await measureMemory(browser, cdp)
    const finiteZooms = zooms.filter((z) => Number.isFinite(z))
    return {
      ...s,
      repeat,
      counts,
      layoutColdMs: cold.cold,
      layoutWarmMs: warm.warm,
      layoutComputeMs: cold.computeMs,
      layoutCompute: cold.compute,
      panZoom,
      pan: panStats,
      zoom: zoomStats,
      drag: fpsFromTrace(events2, drag),
      vsyncMs: vsyncIntervalMs(events2),
      maxDisplacementPx: add.maxDisplacementPx,
      memory,
      memoryAtReady,
      memoryDetail: memory,
      validity: {
        cardShownDuringPanZoom: cardShown,
        panned,
        zoomed: finiteZooms.length >= 2 && Math.max(...finiteZooms) / Math.min(...finiteZooms) > 1.05,
        zoomRange: finiteZooms.length ? [Math.min(...finiteZooms), Math.max(...finiteZooms)] : null,
      },
      wheelDelta,
      inputEvents: { pan: panMoves, zoom: events, drag: dragMoves },
      emptyPointDistancePx: start.d,
      durationMs: Date.now() - t0,
    }
  } finally {
    await browser.close()
  }
}

async function cspRun(lib: string, mode: "inline" | "strict", port: number, shotDir: string): Promise<CspResult> {
  const server = await startBenchPreview({ csp: mode, port })
  const browser = await launch()
  const errors: string[] = []
  try {
    const { page } = await newPage(browser, 2)
    await page.addInitScript(() => {
      const w = window as BenchWindow
      w.__cspViolations = []
      document.addEventListener("securitypolicyviolation", (e) =>
        w.__cspViolations!.push({ directive: e.violatedDirective, blockedURI: e.blockedURI, sample: e.sample, source: `${e.sourceFile}:${e.lineNumber}` }),
      )
    })
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text())
    })
    page.on("pageerror", (e) => errors.push(e.message))
    page.on("worker", (w) => w.on("console", (m) => m.type() === "error" && errors.push(`worker: ${m.text()}`)))
    const response = await page.goto(benchUrl(server.url, { lib, dataset: "S", connect: false, tuned: true }), { waitUntil: "load" })
    const header = response?.headers()["content-security-policy"] ?? ""
    if (header !== cspHeader(mode)) throw new Error(`CSP header not served as expected: ${header}`)
    let ready = true
    try {
      await waitReady(page)
    } catch (e) {
      ready = false
      errors.push(`ready: ${(e as Error).message}`)
    }
    await sleep(500)
    const state = await page.evaluate((library) => {
      const w = window as BenchWindow
      const b = w.__octopusBench
      const positions = b ? Object.values(b.positions()) : []
      const xs = positions.map((p) => p.x)
      const ys = positions.map((p) => p.y)
      const spread = positions.length ? { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) } : { w: 0, h: 0 }
      let rendered = false
      if (library === "cytoscape") {
        // Any drawn pixel on Cytoscape's canvases.
        for (const c of document.querySelectorAll<HTMLCanvasElement>('[role="application"] canvas')) {
          if (!c.width || !c.height) continue
          const ctx = c.getContext("2d")
          const data = ctx?.getImageData(0, 0, c.width, c.height).data
          let painted = 0
          for (let i = 3; data && i < data.length; i += 4 * 97) if (data[i] > 0) painted++
          if (painted > 50) rendered = true
        }
      } else {
        // Nodes mounted with a real box (36 px at zoom 1 from reactflow.css, so the stylesheet applied) and edges drawn.
        const nodes = [...document.querySelectorAll<HTMLElement>(".react-flow__node")]
        const sized = nodes.filter((n) => {
          const r = n.getBoundingClientRect()
          return r.width > 2 && r.height > 2 && getComputedStyle(n).width === "36px"
        })
        rendered = sized.length > 10 && document.querySelectorAll(".react-flow__edge path").length > 10
      }
      return {
        rendered,
        laidOut: spread.w > 100 && spread.h > 100 && (b?.layoutMs().cold ?? 0) > 0,
        layoutCompute: b?.layoutCompute() ?? "n/a",
        counts: b ? { nodes: b.visibleCounts().nodes, edges: b.visibleCounts().edges } : undefined,
        layoutColdMs: b?.layoutMs().cold,
        violations: w.__cspViolations ?? [],
      }
    }, lib)
    await page.screenshot({ path: path.join(shotDir, `csp-${lib}-${mode}.png`) })
    return { lib, mode, ready, errors, ...state }
  } finally {
    await browser.close()
    await server.close()
  }
}

function sh(cmd: string, args: string[]): string {
  try {
    return execFileSync(cmd, args, { encoding: "utf8" }).trim()
  } catch {
    return "unknown"
  }
}

/**
 * Run a plan: plan[r] is the ordered scenario list of repeat r+1 (libraries/configs interleaved inside each
 * repeat, so drift hits all equally). One retry per failed run.
 */
async function measurePlan(plan: Scenario[][], dsf: number, progressFile: string): Promise<{ samples: FullSample[]; failures: string[] }> {
  const server = await startBenchPreview({ csp: "none", port: 4180 })
  const samples: FullSample[] = []
  const failures: string[] = []
  const total = plan.reduce((a, r) => a + r.length, 0)
  let n = 0
  try {
    for (const [r, list] of plan.entries()) {
      const repeat = r + 1
      for (const s of list) {
        n++
        let sample: FullSample | null = null
        for (let attempt = 1; attempt <= 2 && !sample; attempt++) {
          try {
            sample = await runOnce(server.url, s, repeat, dsf)
          } catch (e) {
            const msg = `${scenarioKey(s)} #${repeat} attempt ${attempt}: ${(e as Error).message.split("\n")[0]}`
            console.error(`  ! ${msg}`)
            failures.push(msg)
          }
        }
        if (sample) {
          samples.push(sample)
          console.log(
            `[${n}/${total}] ${scenarioKey(s)} #${repeat}: layout ${sample.layoutColdMs} ms, pan+zoom ${sample.panZoom.fps.toFixed(1)} fps, drag ${sample.drag.fps.toFixed(1)} fps, Δ ${sample.maxDisplacementPx.toFixed(2)} px, footprint ready ${sample.memoryAtReady?.rendererFootprintMB?.toFixed(0)} → ${sample.memory.rendererFootprintMB?.toFixed(0)} MB, ${sample.counts.nodes}/${sample.counts.edges}${sample.validity.cardShownDuringPanZoom ? " CARD" : ""}${sample.validity.panned ? "" : " NOPAN"}${sample.validity.zoomed ? "" : " NOZOOM"} (${(sample.durationMs / 1000).toFixed(0)} s)`,
          )
        }
        writeFileSync(progressFile, JSON.stringify({ samples, failures }, null, 1))
      }
    }
  } finally {
    await server.close()
  }
  return { samples, failures }
}

/**
 * Fix-round control matrix (review of Task 5), merged into the existing results JSON as `controls`:
 * React Flow S/M with culling forced off and on; both libraries S/M with labels always on (lod=0), React Flow
 * also with lod=0 and culling off; Cytoscape S/M defaults re-measured in the same session; memory at ready vs
 * after interaction at L (1×) for both libraries plus React Flow with culling off.
 */
function controlPlan(repeats: number): Scenario[][] {
  const base = { connect: false, tuned: true }
  const fps: Omit<Scenario, "throttle" | "dataset">[] = [
    { ...base, lib: "cytoscape" },
    { ...base, lib: "reactflow", cull: false },
    { ...base, lib: "reactflow", cull: true },
    { ...base, lib: "cytoscape", lod: 0 },
    { ...base, lib: "reactflow", lod: 0 },
    { ...base, lib: "reactflow", cull: false, lod: 0 },
  ]
  const memory: Scenario[] = [
    { ...base, lib: "cytoscape", dataset: "L", throttle: 1 },
    { ...base, lib: "reactflow", dataset: "L", throttle: 1 },
    { ...base, lib: "reactflow", dataset: "L", throttle: 1, cull: false },
  ]
  return Array.from({ length: repeats }, () => [...[1, 4].flatMap((throttle) => ["S", "M"].flatMap((dataset) => fps.map((c) => ({ ...c, dataset, throttle })))), ...memory])
}

async function runControls(opts: Options) {
  const file = `${opts.out}.json`
  const results = JSON.parse(readFileSync(file, "utf8")) as BenchResults & { meta: Record<string, unknown> & { machine: Record<string, unknown>; browser: { version: string }; deviceScaleFactor: number; repeats: number } }
  if (opts.build) buildBench()
  const browser = await launch()
  const chromeVersion = browser.version()
  await browser.close()
  const progressFile = path.join(webRoot, "node_modules/.tmp/bench-controls-progress.json")
  const { samples, failures } = await measurePlan(controlPlan(opts.repeats), results.meta.deviceScaleFactor ?? opts.dsf, progressFile)
  const mismatches = countMismatches(samples)
  if (mismatches.length) {
    console.error(`Rendered counts differ across libraries (raw samples in ${progressFile}):\n${mismatches.join("\n")}`)
    process.exit(1)
  }
  const mainVersion = results.meta.browser.version
  results.controls = {
    meta: {
      generatedAt: new Date().toISOString(),
      gitCommit: sh("git", ["-C", repoRoot, "rev-parse", "--short", "HEAD"]),
      browser: chromeVersion,
      sameChromeAsMainRun: chromeVersion === mainVersion,
      sameMachine: sh("sysctl", ["-n", "hw.model"]) === results.meta.machine.model,
      repeats: opts.repeats,
      failures,
      description: [
        `Measured in a separate session (${new Date().toISOString().slice(0, 16)}Z) on the same machine, Google Chrome ${chromeVersion} (${chromeVersion === mainVersion ? "same version as the main run" : `main run used ${mainVersion}`}), same harness, ${opts.repeats} repeats, medians, configurations interleaved inside each repeat.`,
        "React Flow `cull=1` equals the adapter default for S, M and L (all above the 150-node culling threshold); `cull=0` mounts every element and skips per-viewport visibility recomputation.",
        "`lod=0` keeps labels on at every zoom for both libraries, so both draw the same content; the default `lod=0.4` hides labels below zoom 0.4.",
        "Cytoscape S/M defaults were re-measured in this session so every row of this table compares like with like. The hard-gate and budget tables use the main run for the default columns and this run for the React Flow best-control column and for memory.",
      ].join(" "),
    },
    scenarios: summarize(samples),
    samples,
  }
  writeFileSync(file, `${JSON.stringify(results, null, 1)}\n`)
  writeFileSync(`${opts.out}.md`, renderReport(results, reportText((results.samples ?? []) as FullSample[], { ...opts, dsf: results.meta.deviceScaleFactor, repeats: results.meta.repeats }, results.meta, results)))
  console.log(`merged controls into ${file} and re-rendered ${opts.out}.md${failures.length ? ` (${failures.length} failed attempts)` : ""}`)
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  // --from-json <file>: re-render the markdown from saved raw results (no measuring).
  const fromJson = process.argv.indexOf("--from-json")
  if (fromJson >= 0) {
    const file = process.argv[fromJson + 1]
    const results = JSON.parse(readFileSync(file, "utf8")) as BenchResults & { meta: Record<string, unknown> & { machine: Record<string, unknown>; browser: { version: string }; deviceScaleFactor: number; repeats: number } }
    const md = file.replace(/\.json$/, ".md")
    writeFileSync(md, renderReport(results, reportText((results.samples ?? []) as FullSample[], { ...opts, dsf: results.meta.deviceScaleFactor, repeats: results.meta.repeats }, results.meta, results)))
    console.log(`wrote ${md}`)
    return
  }
  if (opts.controls) return runControls(opts)
  if (opts.build) buildBench()
  const progressFile = path.join(webRoot, "node_modules/.tmp/bench-progress.json")
  const shotDir = path.join(webRoot, "node_modules/.tmp/bench-shots")
  mkdirSync(shotDir, { recursive: true })

  const scenarios: Scenario[] = []
  for (const dataset of opts.datasets) {
    scenarios.push({ lib: "", dataset, connect: false, tuned: true, throttle: 0 })
    if (dataset === "M") scenarios.push({ lib: "", dataset, connect: true, tuned: true, throttle: 0 })
  }
  if (opts.production) for (const dataset of opts.datasets.filter((d) => d === "S" || d === "M")) scenarios.push({ lib: "", dataset, connect: false, tuned: false, throttle: 0 })

  const plan: Scenario[][] = []
  for (let repeat = 1; repeat <= opts.repeats; repeat++)
    plan.push(opts.throttles.flatMap((throttle) => scenarios.flatMap((sc) => opts.libs.map((lib) => ({ ...sc, lib, throttle })))))
  const { samples, failures } = await measurePlan(plan, opts.dsf, progressFile)

  const mismatches = countMismatches(samples)
  if (mismatches.length) {
    console.error(`Rendered counts differ across libraries (raw samples in ${progressFile}):\n${mismatches.join("\n")}`)
    process.exit(1)
  }

  const csp: CspResult[] = []
  if (opts.csp) {
    let port = 4190
    for (const mode of ["inline", "strict"] as const) for (const lib of opts.libs) csp.push(await cspRun(lib, mode, port++, shotDir))
  }
  const bundle: BundleResult = opts.bundle ? await measureBundles() : { perLibrary: {}, appManifest: [], libraryOnly: {} }

  const browser = await launch()
  const chromeVersion = browser.version()
  await browser.close()
  const summaries = summarize(samples)
  const meta = {
    generatedAt: new Date().toISOString(),
    gitCommit: sh("git", ["-C", repoRoot, "rev-parse", "--short", "HEAD"]),
    machine: {
      model: sh("sysctl", ["-n", "hw.model"]),
      cpu: os.cpus()[0]?.model ?? "unknown",
      cores: os.cpus().length,
      ramGB: Math.round(os.totalmem() / 1024 ** 3),
      os: `${sh("sw_vers", ["-productName"])} ${sh("sw_vers", ["-productVersion"])} (${sh("sw_vers", ["-buildVersion"])})`,
      arch: os.arch(),
    },
    browser: { name: "Google Chrome (Playwright channel 'chrome', headed)", version: chromeVersion },
    node: process.version,
    playwright: "1.65.2",
    viewport: VIEWPORT,
    deviceScaleFactor: opts.dsf,
    reducedMotion: "reduce",
    cap: CAP,
    repeats: opts.repeats,
    throttles: opts.throttles,
    windowsMs: { pan: PAN_MS, zoom: ZOOM_MS, drag: DRAG_MS },
    failures,
  }
  const results: BenchResults = {
    meta,
    scenarios: summaries.filter((s) => s.tuned),
    production: summaries.filter((s) => !s.tuned),
    csp,
    bundle,
    samples,
  }

  mkdirSync(path.dirname(opts.out), { recursive: true })
  writeFileSync(`${opts.out}.json`, `${JSON.stringify(results, null, 1)}\n`)
  writeFileSync(`${opts.out}.md`, renderReport(results, reportText(samples, opts, meta, results)))
  console.log(`wrote ${opts.out}.md and ${opts.out}.json${failures.length ? ` (${failures.length} failed attempts)` : ""}`)
}

/** Median zoom band [min, max] seen in the zoom windows at S and M, default settings. */
function zoomBandOf(samples: FullSample[], lib: string): string {
  const xs = samples.filter((s) => s.lib === lib && (s.dataset === "S" || s.dataset === "M") && s.tuned && !s.connect && s.validity.zoomRange)
  if (!xs.length) return "n/a"
  const lo = xs.map((s) => s.validity.zoomRange![0]).sort((a, b) => a - b)[Math.floor(xs.length / 2)]
  const hi = xs.map((s) => s.validity.zoomRange![1]).sort((a, b) => a - b)[Math.floor(xs.length / 2)]
  return `${lo.toFixed(2)}–${hi.toFixed(2)}`
}

function reportText(samples: FullSample[], opts: Options, meta: Record<string, unknown> & { machine: Record<string, unknown>; browser: { version: string } }, results: BenchResults) {
  const zoomBand = (lib: string) => zoomBandOf(samples, lib)
  const vsync = samples.map((s) => s.vsyncMs).filter((v): v is number => v !== null)
  const refresh = vsync.length ? 1000 / (vsync.reduce((a, b) => a + b, 0) / vsync.length) : NaN
  const m = meta.machine
  const machine = [
    `- Machine: ${m.model}, ${m.cpu}, ${m.cores} cores, ${m.ramGB} GB RAM, ${m.os}, ${m.arch}.`,
    `- Browser: Google Chrome ${meta.browser.version}, headed, launched by Playwright 1.65.2 (channel "chrome"). Node ${process.version}.`,
    `- Display: built-in Retina display; frames observed at ${refresh.toFixed(0)} Hz (median BeginFrame interval in the traces), so fps is capped at ~${refresh.toFixed(0)}.`,
    `- Page: viewport ${VIEWPORT.width}×${VIEWPORT.height}, deviceScaleFactor ${opts.dsf}, \`reducedMotion: "reduce"\`, light theme. Generated ${String(meta.generatedAt)} at commit ${String(meta.gitCommit)}.`,
    "- This is a developer laptop, not the reference corporate laptop named in UI_DESIGN §5; the 4× CPU throttle run approximates a slower machine.",
  ].join("\n")
  const method = [
    "- **Build:** production-like bench build (`bench.html` + `vite.bench.config.ts`, mode `bench`: React production build, no StrictMode, bundled lazy chunks), served by Vite preview on 127.0.0.1. Not the dev server. The app build (`index.html`) contains no bench code (`bench/productionBuild.test.ts`).",
    `- **Scenarios:** both libraries × datasets S, M, L (cap ${CAP}), hub, parallel, labels with \`tuned=1\` and \`connect=0\`; plus M with \`connect=1\`. Production settings (\`tuned=0\`) for S and M as context. Each at 1× and with a 4× CPU throttle (CDP \`Emulation.setCPUThrottlingRate\`, set before navigation). ${opts.repeats} repeats per scenario, libraries interleaved within each repeat; tables show the median.`,
    "- **Each run:** fresh browser and context → load → `ready` → cold layout (`layoutMs().cold`: runToken change to two rAFs after layoutDone; animation off) → one `runLayout()` (warm) → rendered counts → Chrome trace (`disabled-by-default-devtools.timeline.frame`, `blink.user_timing`) of: 5 s pan (mouse drag from the grid point farthest from any node, Lissajous path, ±220×±130 px) → 5 s wheel zoom at the same point (direction flips every 10 events; per-event delta calibrated per library so 10 events ≈ ×1.6 zoom, keeping the zoom inside its limits) → 3 s drag of the node nearest the centre (two 100 px circles) → `addNodes(20)` displacement → forced GC → memory.",
    "- **fps:** from trace frame timings only: Chrome `PipelineReporter` frames with state `STATE_PRESENTED_ALL` whose begin timestamp lies inside the interaction window (between `performance.mark` events), divided by the window length. p95 frame time = 95th percentile of intervals between consecutive presented frames. Pan+zoom fps = frames in both windows / both window lengths (the gates use it); its p95 pools the frame intervals of both windows (fix round 1; the main-run pan+zoom p95 values were computed as the larger of the two windows' p95 before this fix and are kept as recorded, since traces are not stored; the control-run values use the pooled p95). Pointer moves are dispatched back to back as fast as the page acknowledges them (Cytoscape S pan reaches the display rate, so the harness is not the cap); wheel events go through CDP `Input.dispatchMouseEvent` with up to 3 in flight, because an awaited wheel is acknowledged only after ~2 frames and would cap zoom input at half the display rate. Input event counts per window are in the JSON (`inputEvents`).",
    "- **Selection/hover:** the selection is empty during the pan/zoom windows and the pointer stays on empty canvas; a MutationObserver flags any hover/selection card shown during them (see validity). The drag window necessarily hovers the dragged node, so its card is shown there; drag fps is reported but not used for a gate.",
    "- **Counts:** the runner fails the whole run if rendered node/edge counts (`visibleCounts()` nodes/edges, before `addNodes`) differ across libraries for any dataset and setting.",
    "- **Memory metric:** gate figure = physical footprint of the tab's renderer process (macOS `footprint -p <pid>`, `phys_footprint`, the metric behind Chrome Task Manager's \"Memory footprint\" on macOS), after a forced GC (CDP `HeapProfiler.collectGarbage`). The renderer pid comes from CDP `SystemInfo.getProcessInfo` (one page per browser; the largest renderer); it includes the React Flow layout worker and excludes the GPU and browser processes. Also reported: renderer resident set size (`ps -o rss`, includes shared mappings, so it is larger), CDP `Performance.getMetrics` `JSHeapUsedSize` (main-thread JS heap) and CDP `Memory.getDOMCounters` DOM nodes.",
    "- **Displacement:** `addNodes(20)` → largest movement of any pre-existing node, in model coordinates (px at zoom 1). Gate: < 0.5 px (i.e. 0 px when rounded).",
    "- **Bundle:** gzip level 9 of minified production output. Gate figure: a production build of an entry importing only that implementation (`CytoscapeCanvas` or `ReactFlowCanvas`), React external, all emitted JS + CSS + the React Flow worker. Library-only builds and the app build's Vite manifest chunks are shown for context.",
  ].join("\n")

  const flagged = [...samples, ...((results.controls?.samples ?? []) as FullSample[])].filter((s) => s.validity.cardShownDuringPanZoom || !s.validity.panned || !s.validity.zoomed)
  const rfCompute = (t: number) => {
    const xs = samples.filter((s) => s.lib === "reactflow" && s.dataset === "M" && !s.connect && s.tuned && s.throttle === t).map((s) => s.layoutComputeMs ?? NaN)
    return xs.length ? xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN
  }
  const cyCompute = (t: number) => {
    const xs = samples.filter((s) => s.lib === "cytoscape" && s.dataset === "M" && !s.connect && s.tuned && s.throttle === t).map((s) => s.layoutComputeMs ?? NaN)
    return xs.length ? xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN
  }
  const vsyncOff = samples.filter((s) => s.vsyncMs !== null && Math.abs(s.vsyncMs - (1000 / refresh)) > 1)
  const validity = [
    `- Rendered counts equal across libraries for every dataset and setting: yes (the run fails otherwise).`,
    `- Runs with a card shown during pan/zoom, no pan detected or no zoom change: ${flagged.length ? flagged.map((s) => `${scenarioKey(s)} #${s.repeat} (${[s.validity.cardShownDuringPanZoom && "card", !s.validity.panned && "no pan", !s.validity.zoomed && "no zoom"].filter(Boolean).join(", ")})`).join("; ") : "none"}.`,
    `- Runs whose frame source deviated from the display refresh by > 1 ms: ${vsyncOff.length ? vsyncOff.map((s) => `${scenarioKey(s)} #${s.repeat} (${s.vsyncMs?.toFixed(2)} ms)`).join("; ") : "none"}.`,
    `- Layout compute time at M, 1× → 4× (does the CPU throttle reach the layout?): Cytoscape (main thread) ${cyCompute(1)} → ${cyCompute(4)} ms; React Flow (worker) ${rfCompute(1)} → ${rfCompute(4)} ms.`,
    `- Spread over the repeats (min–max), S and M, tuned, connect=0: ${["cytoscape", "reactflow"]
      .flatMap((lib) =>
        [1, 4].flatMap((t) =>
          ["S", "M"].map((d) => {
            const xs = samples.filter((x) => x.lib === lib && x.dataset === d && x.throttle === t && x.tuned && !x.connect)
            if (!xs.length) return null
            const lay = xs.map((x) => x.layoutColdMs)
            const fps = xs.map((x) => x.panZoom.fps)
            return `${lib} ${d} ${t}×: layout ${Math.min(...lay)}–${Math.max(...lay)} ms, pan+zoom ${Math.min(...fps).toFixed(1)}–${Math.max(...fps).toFixed(1)} fps`
          }),
        ),
      )
      .filter(Boolean)
      .join("; ")}. Repeat 1 was the slowest run in most scenarios (first launches after the build); the tables use medians.`,
    `- Failed attempts (retried once): ${(meta.failures as string[]).length ? (meta.failures as string[]).join("; ") : "none"}.`,
  ].join("\n")

  const caveats = [
    "- One developer laptop with a 120 Hz-class display; absolute numbers will differ on the reference corporate laptop (typically 60 Hz, slower CPU). The gates compare against fixed thresholds, so a high-refresh display gives fps headroom a 60 Hz display cannot show; read p95 frame time (≤ 16.7 ms ≈ 60 fps) alongside fps.",
    "- Chrome auto-updates on this machine: development smoke runs used 158.0.8127.89; the version above is read when the report is written. Repeat 1 ran slower in most scenarios (see validity), possibly first-launch effects after the update and the build; medians absorb it but borderline values (React Flow S layout at 1×) straddle the gate across repeats.",
    "- `Emulation.setCPUThrottlingRate` slows the page's main thread; the validity section shows how much it slowed the worker-based layout, which affects how comparable the 4× layout times are.",
    "- Cytoscape renders pan/zoom frames from its layered texture cache (bitmaps of the node/edge layers, redrawn at full quality when motion stops); this is the library's normal behaviour and the frames do move every frame, but visual quality during motion is a Task 6 judgement.",
    `- Label level of detail (corrected in fix round 1): both canvases hide labels below zoom 0.4 (\`lod.labelZoomThreshold\`), and each library fits the same graph to a different zoom. In the zoom window React Flow's zoom band (${zoomBand("reactflow")}) crosses 0.4 on every burst, so its labels toggle on and off throughout the window (a restyle each time), while Cytoscape's band (${zoomBand("cytoscape")}) stays above 0.4, so Cytoscape draws labels on every frame. The two libraries therefore did not draw comparable content with the default LOD; the \`lod=0\` control rows (labels always on, both libraries) are the like-for-like comparison.`,
    "- Cytoscape injects one `<style id=\"__________cytoscape_stylesheet\">` (`.__________cytoscape_container { position: relative; }`) on mount; without `'unsafe-inline'` it is blocked. The canvas still renders and lays out because the adapter's container is already positioned. A pre-existing element with that id (e.g. a same-origin `<link id=\"__________cytoscape_stylesheet\">`) would stop the injection.",
    "- Fonts: the app's Vite build inlines one small woff2 subset as a `data:` URI, which the §4.9 `font-src 'self'` blocks (seen in the first CSP smoke run, identical for both libraries). The bench build sets `assetsInlineLimit` to emit fonts as files so the CSP results isolate library behaviour; the app build still needs the same fix (not changed here). *Superseded by commit f7a41ba: `apps/web/vite.config.ts` now emits fonts as files, and the bench build inherits that setting.*",
    "- Cytoscape draws to canvas, so its DOM counts are not comparable with React Flow's (which culls off-screen nodes above 150 nodes).",
    "- The subjective criteria (UX quality, card richness, keyboard/a11y, dev ergonomics) are not measured here; they are Task 6.",
  ].join("\n")

  const reproduce = [
    "```sh",
    "cd apps/web",
    "pnpm install",
    "pnpm bench:run                      # full matrix (≈1–2 h), writes docs/benchmarks/2026-12-graph-spike.{md,json}",
    "pnpm bench:run --lib reactflow --dataset M --throttle 4 --repeats 1   # one scenario, writes node_modules/.tmp/bench-partial.*",
    "pnpm bench:run --from-json ../../docs/benchmarks/2026-12-graph-spike.json   # re-render the markdown only",
    "pnpm bench:csp --csp strict         # serve the bench build with the §4.9 CSP (or --csp inline / none)",
    "```",
    "",
    "Keep the laptop awake and plugged in (the full run was wrapped in `caffeinate -dims`), close other heavy apps, and let the headed Chrome windows stay on screen. Bench URL parameters: `lib`, `dataset`, `cap`, `connect=1`, `tuned=1`, `theme`, `lod`, `cull` (0 or 1, forces React Flow culling off or on), `ontology=strict`.",
  ].join("\n")
  return { machine, method, validity, caveats, reproduce }
}

await main()
