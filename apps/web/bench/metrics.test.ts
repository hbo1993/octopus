import { describe, expect, it } from "vitest"

import { fpsFromTrace, gateTable, median, percentile, type BenchResults, type ScenarioSummary, type TraceEvent } from "./metrics.ts"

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

describe("gateTable", () => {
  it("table renders gate failures as FAIL", () => {
    const scenarios: ScenarioSummary[] = []
    for (const throttle of [1, 4]) {
      for (const dataset of ["S", "M", "L"]) {
        scenarios.push(summary("cytoscape", dataset, throttle, 100))
        // React Flow misses the M gate (≥ 50 fps) at 4×.
        scenarios.push(summary("reactflow", dataset, throttle, dataset === "M" && throttle === 4 ? 31.5 : 100))
      }
    }
    const results: BenchResults = {
      scenarios,
      production: [],
      csp: [
        { lib: "cytoscape", mode: "inline", violations: [], ready: true, rendered: true, laidOut: true, layoutCompute: "n/a", errors: [] },
        { lib: "reactflow", mode: "inline", violations: [], ready: true, rendered: true, laidOut: true, layoutCompute: "worker", errors: [] },
      ],
      bundle: { perLibrary: { cytoscape: { gzKB: 150, files: [] }, reactflow: { gzKB: 120, files: [] } }, appManifest: [], libraryOnly: {} },
    }
    const md = gateTable(results)
    const row = md.split("\n").find((l) => l.startsWith("| Pan/zoom fps at 1k visible elements (M)"))!
    expect(row).toBeDefined()
    const cells = row.split("|").map((c) => c.trim())
    // | criterion | gate | cy 1× | cy 4× | rf 1× | rf 4× |
    expect(cells[3]).toMatch(/^PASS/)
    expect(cells[6]).toMatch(/^FAIL \(31\.5 fps\)/)
    expect(md).toContain("FAIL")
  })
})
