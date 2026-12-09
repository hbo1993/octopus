import { runLayoutRequest, type LayoutRequest, type LayoutResponse } from "./layout"

export type LayoutRunner = ReturnType<typeof createLayoutRunner>

/**
 * Runs the organic layout in a module Web Worker. `new Worker(new URL(...), { type: "module" })` makes
 * Vite emit the worker as a same-origin file, so it works under `default-src 'self'` without `blob:`
 * (UI_DESIGN §4.9). Falls back to the main thread where workers are unavailable (jsdom) or fail to load.
 */
export function createLayoutRunner() {
  let worker: Worker | null = null
  let broken = false
  const waiting = new Map<number, { request: LayoutRequest; resolve(r: LayoutResponse): void }>()
  const fallback = (request: LayoutRequest) => Promise.resolve().then(() => runLayoutRequest(request))
  const start = () => {
    if (worker || broken || typeof Worker === "undefined") return
    try {
      worker = new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" })
    } catch {
      broken = true
      return
    }
    worker.onmessage = (event: MessageEvent<LayoutResponse>) => {
      const entry = waiting.get(event.data.requestId)
      waiting.delete(event.data.requestId)
      entry?.resolve(event.data)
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
      return new Promise((resolve) => {
        waiting.set(request.requestId, { request, resolve })
        w.postMessage(request)
      })
    },
    dispose() {
      worker?.terminate()
      worker = null
      waiting.clear()
    },
  }
}
