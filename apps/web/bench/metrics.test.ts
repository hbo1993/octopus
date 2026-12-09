import { describe, expect, it } from "vitest"

import { budgetTable, countMismatches, fpsFromTrace, fpsFromWindows, fpsVarianceVerdicts, hardGateTable, median, percentile, renderReport, type BenchResults, type RunSample, type ScenarioSummary, type TraceEvent } from "./metrics.ts"

/** A presented frame as Chrome's PipelineReporter reports it (async begin event). */
function frame(tsUs: number, seq: number, state = "STATE_PRESENTED_ALL"): TraceEvent {
  return { name: "PipelineReporter", ph: "b", ts: tsUs, pid: 1, args: { frame_reporter: { state, frame_sequence: seq, layer_tree_host_id: 1 } } }
}

describe("fpsFromTrace", () => {
  it("fps computed only inside interaction window", () => {
    const events: TraceEvent[] = []
    let seq = 0
    // 120 Hz before and after the window, 30 Hz inside it (1 s window).
    for (let t = 0; t < 1_000_000; t += 8_333) events.push(frame(t, seq++))
    for (let t = 1_000_000; t < 2_000_000; t += 33_334) events.push(frame(t, seq++))
    for (let t = 2_000_000; t < 3_000_000; t += 8_333) events.push(frame(t, seq++))
    const result = fpsFromTrace(events, { startUs: 1_000_000, endUs: 2_000_000 })
    expect(result.frames).toBe(30)
    expect(result.fps).toBeCloseTo(30, 0)
  })

  it("ignores frames that were not fully presented and duplicate reports of one frame", () => {
    const events = [frame(0, 1), frame(0, 1), frame(10_000, 2, "STATE_DROPPED"), frame(20_000, 3, "STATE_NO_UPDATE_DESIRED"), frame(30_000, 4, "STATE_PRESENTED_PARTIAL"), frame(40_000, 5)]
    expect(fpsFromTrace(events, { startUs: 0, endUs: 1_000_000 }).frames).toBe(2)
  })

  it("p95 frame time", () => {
    const events: TraceEvent[] = []
    // 100 intervals: 95 of 10 ms, 5 of 50 ms -> p95 lands on the boundary between them.
    let t = 0
    const intervals = [...Array(95).fill(10_000), ...Array(5).fill(50_000)]
    events.push(frame(t, 0))
    intervals.forEach((d, i) => {
      t += d
      events.push(frame(t, i + 1))
    })
    const result = fpsFromTrace(events, { startUs: 0, endUs: t + 1 })
    expect(result.frames).toBe(101)
    expect(result.p95FrameMs).toBeGreaterThanOrEqual(10)
    expect(result.p95FrameMs).toBeLessThanOrEqual(50)
    expect(fpsFromTrace(events.slice(0, 96), { startUs: 0, endUs: 950_000 }).p95FrameMs).toBeCloseTo(10, 5)
  })

  it("an empty window reports zero fps, not NaN", () => {
    expect(fpsFromTrace([frame(5, 1)], { startUs: 100, endUs: 200 })).toEqual({ fps: 0, p95FrameMs: 0, frames: 0 })
  })
})

describe("stats", () => {
  it("median and percentile", () => {
    expect(median([3, 1, 2])).toBe(2)
    expect(median([4, 1, 3, 2])).toBe(2.5)
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBeCloseTo(9.55, 5)
  })
})

function summary(lib: string, dataset: string, throttle: number, fps: number, extra: Partial<ScenarioSummary> = {}): ScenarioSummary {
  return {
    lib,
    dataset,
    throttle,
    connect: false,
    tuned: true,
    runs: 3,
    counts: { nodes: 1, edges: 1 },
    layoutColdMs: 100,
    layoutWarmMs: 90,
    layoutComputeMs: 50,
    layoutCompute: "main",
    panZoom: { fps, p95FrameMs: 10, frames: 100 },
    pan: { fps, p95FrameMs: 10, frames: 50 },
    zoom: { fps, p95FrameMs: 10, frames: 50 },
    drag: { fps, p95FrameMs: 10, frames: 30 },
    vsyncMs: 8.33,
    maxDisplacementPx: 0,
    memory: { jsHeapUsedMB: 50, jsHeapTotalMB: 60, rendererFootprintMB: 120, rendererRssMB: 150, domNodes: 100, jsEventListeners: 10 },
    ...extra,
  }
}

function results(): BenchResults {
  const scenarios: ScenarioSummary[] = []
  for (const throttle of [1, 4]) {
    for (const dataset of ["S", "M", "L"]) {
      scenarios.push(summary("cytoscape", dataset, throttle, 100))
      // React Flow misses the M gate (≥ 50 fps) at 1× and S layout budget.
      scenarios.push(summary("reactflow", dataset, throttle, dataset === "M" ? 31.5 : 100, dataset === "S" ? { layoutColdMs: 600 } : {}))
    }
  }
  return {
    scenarios,
    production: [],
    csp: [
      { lib: "cytoscape", mode: "inline", violations: [], ready: true, rendered: true, laidOut: true, layoutCompute: "n/a", errors: [] },
      { lib: "reactflow", mode: "inline", violations: [], ready: true, rendered: true, laidOut: true, layoutCompute: "worker", errors: [] },
    ],
    bundle: { perLibrary: { cytoscape: { gzKB: 150, files: [] }, reactflow: { gzKB: 120, files: [] } }, appManifest: [], libraryOnly: {} },
  }
}

const cellsOf = (md: string, prefix: string) =>
  md
    .split("\n")
    .find((l) => l.startsWith(prefix))!
    .split("|")
    .map((c) => c.trim())

describe("hardGateTable / budgetTable", () => {
  it("table renders gate failures as FAIL", () => {
    const md = hardGateTable(results(), 1)
    // | criterion | gate | Cytoscape | React Flow (adapter default) |
    const cells = cellsOf(md, "| Pan/zoom fps at 1k visible elements (M)")
    expect(cells[3]).toMatch(/^PASS/)
    expect(cells[4]).toMatch(/^FAIL \(31\.5 fps/)
  })

  it("budgets read within/over budget, never PASS/FAIL, and hard gates exclude budget rows", () => {
    const gates = hardGateTable(results(), 1)
    expect(gates).not.toContain("Initial layout")
    expect(gates).not.toContain("Bundle size")
    const budgets = budgetTable(results(), 1)
    const layout = cellsOf(budgets, "| Initial layout time S / M")
    expect(layout[4]).toMatch(/^within budget/)
    expect(layout[5]).toMatch(/^over budget \(0\.60 s/)
    expect(budgets).not.toMatch(/PASS|FAIL/)
  })

  it("adds the best React Flow control column, chosen by 1× M fps", () => {
    const r = results()
    r.controls = {
      meta: {},
      scenarios: [
        { ...summary("reactflow", "M", 1, 40), cull: true },
        { ...summary("reactflow", "M", 1, 70), cull: false },
        { ...summary("reactflow", "S", 1, 90), cull: false },
      ],
    }
    const md = hardGateTable(r, 1)
    expect(md).toContain("React Flow (best control: cull=0)")
    expect(cellsOf(md, "| Pan/zoom fps at 1k visible elements (M)")[5]).toMatch(/^PASS \(70\.0 fps/)
  })
})

describe("session variance wording", () => {
  // The committed 2026-12 shape: React Flow main run M 24.0 / S 42.4; control run M 30.3 (cull=1) and 31.7 (cull=0), S 51.4 (cull=0).
  function spike(): BenchResults {
    const r = results()
    r.scenarios = r.scenarios.map((s) => (s.lib === "reactflow" && s.throttle === 1 && (s.dataset === "M" || s.dataset === "S") ? summary("reactflow", s.dataset, 1, s.dataset === "M" ? 24 : 42.4) : s))
    r.controls = {
      meta: {},
      scenarios: [
        { ...summary("reactflow", "M", 1, 30.3), cull: true },
        { ...summary("reactflow", "M", 1, 31.7), cull: false },
        { ...summary("reactflow", "S", 1, 51.4), cull: false },
      ],
    }
    return r
  }
  const extra = { machine: "", method: "", reproduce: "", caveats: "", validity: "" }

  it("M fails robustly, the S verdict is within session variance, and the decision rests on M (matches bench.md and ADR-0014)", () => {
    const md = renderReport(spike(), extra)
    expect(md).toContain("a 26% difference")
    expect(md).toContain("**The M gate fails robustly:** React Flow measured 31.7 fps against ≥ 50, so it would need +58%. Even the 26% session variance only lifts it to about 40 fps.")
    expect(md).toContain("**The S verdict is within the observed session variance:** React Flow measured 51.4 fps against ≥ 60, so it needs +17%. A different session could plausibly pass S.")
    expect(md).toContain("The decision ([ADR-0014](../decisions/0014-graph-library-spike-result.md)) therefore rests on the M gate alone.")
    expect(md).not.toContain("No hard-gate fps verdict is close enough")
  })

  it("says no verdict can flip only when every fps verdict clears the variance", () => {
    expect(fpsVarianceVerdicts(spike(), 10)).toContain("No hard-gate fps verdict is close enough to its threshold for it to flip.")
    expect(fpsVarianceVerdicts(spike(), 10)).toContain("**The S gate fails robustly:**")
  })
})

function sample(lib: string, dataset: string, nodes: number, edges: number, extra: Partial<RunSample> = {}): RunSample {
  const s = summary(lib, dataset, 1, 100)
  return { ...s, repeat: 1, counts: { nodes, edges }, validity: { cardShownDuringPanZoom: false, panned: true, zoomed: true, zoomRange: null }, ...extra }
}

describe("countMismatches", () => {
  it("passes when both libraries render the same counts per dataset and settings", () => {
    expect(countMismatches([sample("cytoscape", "S", 273, 673), sample("reactflow", "S", 273, 673), sample("cytoscape", "M", 910, 2410), sample("reactflow", "M", 910, 2410)])).toEqual([])
  })

  it("reports a dataset whose rendered counts differ across libraries", () => {
    const out = countMismatches([sample("cytoscape", "S", 273, 673), sample("reactflow", "S", 300, 673)])
    expect(out).toHaveLength(1)
    expect(out[0]).toContain("S|connect=0|tuned=1")
  })

  it("compares control settings separately (a cull=0 run is not compared with a default run)", () => {
    expect(countMismatches([sample("reactflow", "S", 273, 673, { cull: false }), sample("cytoscape", "S", 270, 673)])).toEqual([])
  })
})

describe("fpsFromWindows", () => {
  it("pools frames and intervals over windows and never counts the gap between them", () => {
    const events: TraceEvent[] = []
    let seq = 0
    // Window A: 0..1 s at 100 fps (10 ms); window B: 2..3 s at 50 fps (20 ms). Gap frames are ignored.
    for (let t = 0; t < 1_000_000; t += 10_000) events.push(frame(t, seq++))
    for (let t = 1_000_000; t < 2_000_000; t += 5_000) events.push(frame(t, seq++))
    for (let t = 2_000_000; t < 3_000_000; t += 20_000) events.push(frame(t, seq++))
    const r = fpsFromWindows(events, [
      { startUs: 0, endUs: 1_000_000 },
      { startUs: 2_000_000, endUs: 3_000_000 },
    ])
    expect(r.frames).toBe(150)
    expect(r.fps).toBeCloseTo(75, 5)
    // Pooled intervals: 99 × 10 ms and 49 × 20 ms -> p95 is 20 ms; the 1 s gap is not an interval.
    expect(r.p95FrameMs).toBeCloseTo(20, 5)
  })
})
