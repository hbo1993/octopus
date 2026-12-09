import { runLayoutRequest, type LayoutRequest, type LayoutResponse } from "./layout"

export type LayoutRunner = ReturnType<typeof createLayoutRunner>

/**
 * Runs the organic layout in a module Web Worker. `new Worker(new URL(...), { type: "module" })` makes
 * Vite emit the worker as a same-origin file, so it works under `default-src 'self'` without `blob:`
 * (UI_DESIGN §4.9). Falls back to the main thread where workers are unavailable (jsdom) or fail to load.
 */
/** A worker booted ahead of the canvas (prewarmLayoutWorker), adopted by the first runner. */
let prewarmed: Worker | null = null
/**
 * Ids on the wire are unique per page (not per canvas), so a parked worker's late answer to a previous
 * runner can never be mistaken for a current request.
 */
let wireSeq = 0

const spawn = () => new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" })

/**
 * Boot the layout worker before the canvas mounts (M1.1 tuning: on chunk load), and JIT-warm it with a
 * tiny layout, so the first real layout does not pay for worker start-up. No-op without Worker support.
 */
export function prewarmLayoutWorker() {
  if (prewarmed || typeof Worker === "undefined") return
  try {
    prewarmed = spawn()
  } catch {
    return
  }
  const ids = Array.from({ length: 40 }, (_, i) => `w${i}`)
  prewarmed.postMessage({ requestId: 0, nodeIds: ids, edges: ids.slice(1).map((id, i) => [ids[i], id]), fixed: {}, seed: 1 } satisfies LayoutRequest)
}

/** Terminate a booted-but-unadopted (prewarmed or parked) worker, e.g. when the bench page goes away. */
export function terminateParkedLayoutWorker() {
  prewarmed?.terminate()
  prewarmed = null
}

export function createLayoutRunner() {
  let worker: Worker | null = null
  let broken = false
  const waiting = new Map<number, { request: LayoutRequest; resolve(r: LayoutResponse): void }>() // keyed by wire id
  const fallback = (request: LayoutRequest) => Promise.resolve().then(() => runLayoutRequest(request))
  const start = () => {
    if (worker || broken || typeof Worker === "undefined") return
    try {
      worker = prewarmed ?? spawn()
      prewarmed = null
    } catch {
      broken = true
      return
    }
    worker.onmessage = (event: MessageEvent<LayoutResponse>) => {
      // Unknown wire ids (the prewarm layout, a previous runner's answer) are ignored.
      const entry = waiting.get(event.data.requestId)
      waiting.delete(event.data.requestId)
      entry?.resolve({ ...event.data, requestId: entry.request.requestId })
    }
    worker.onerror = () => {
      broken = true
      worker?.terminate()
      worker = null
      for (const { request, resolve } of waiting.values()) void fallback(request).then(resolve)
      waiting.clear()
    }
  }
  return {
    /** Boot the worker ahead of the first layout (like loading the library chunk). */
    start,
    /** True when layouts run in the worker (false = main-thread fallback). */
    usesWorker: () => worker !== null,
    run(request: LayoutRequest): Promise<LayoutResponse> {
      start()
      if (!worker) return fallback(request)
      const w = worker
      const wireId = ++wireSeq
      return new Promise((resolve) => {
        waiting.set(wireId, { request, resolve })
        w.postMessage({ ...request, requestId: wireId })
      })
    },
    /**
     * `park`: hand the healthy worker back for the next runner instead of terminating it (tuned profile:
     * keeps the warm worker across StrictMode's dev remount and later canvas mounts). Answers still in
     * flight are dropped (unique wire ids).
     */
    dispose(options: { park?: boolean } = {}) {
      if (options.park && worker && !prewarmed) {
        worker.onmessage = null
        worker.onerror = null
        prewarmed = worker
      } else worker?.terminate()
      worker = null
      waiting.clear()
    },
  }
}
