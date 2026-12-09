import type { GraphCanvasImplementation } from "./GraphCanvas"

/**
 * Start loading a lazy graph implementation before it renders (M1.1 tuning, bench `&tuned=1`).
 * `warmLayout` also boots and JIT-warms the React Flow layout worker as soon as its chunk arrives.
 */
export function preloadGraphImplementation(implementation: GraphCanvasImplementation, options: { warmLayout?: boolean } = {}): Promise<void> {
  // Dev/bench only: statically false in the app build, so these imports emit no chunks into dist/.
  if (!(import.meta.env.DEV || import.meta.env.MODE === "bench") || implementation !== "reactflow") return Promise.resolve()
  return Promise.all([import("./reactflow/ReactFlowCanvas"), import("./reactflow/layoutRunner")]).then(([, runner]) => {
    if (options.warmLayout) runner.prewarmLayoutWorker()
  })
}

let holders = 0

/**
 * Hold the preloaded implementation for the lifetime of a page (bench `&tuned=1`). The returned release
 * terminates the parked React Flow layout worker once nobody holds it. It is deferred a task, so a canvas
 * that parks its worker during the same unmount is cleaned up too, and StrictMode's dev remount (release
 * then acquire) keeps it.
 */
export function holdGraphImplementation(implementation: GraphCanvasImplementation, options: { warmLayout?: boolean } = {}): () => void {
  holders++
  void preloadGraphImplementation(implementation, options)
  let released = false
  return () => {
    if (released) return
    released = true
    holders--
    setTimeout(() => {
      if (!(import.meta.env.DEV || import.meta.env.MODE === "bench") || holders > 0 || implementation !== "reactflow") return
      void import("./reactflow/layoutRunner").then((runner) => {
        if (holders === 0) runner.terminateParkedLayoutWorker()
      })
    }, 0)
  }
}
