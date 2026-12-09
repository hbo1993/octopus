import type { GraphCanvasImplementation } from "./GraphCanvas"

/**
 * Start loading a lazy graph implementation before it renders (M1.1 tuning, bench `&tuned=1`).
 * `warmLayout` also boots and JIT-warms the React Flow layout worker as soon as its chunk arrives.
 */
export function preloadGraphImplementation(implementation: GraphCanvasImplementation, options: { warmLayout?: boolean } = {}): Promise<void> {
  if (implementation !== "reactflow") return Promise.resolve()
  return Promise.all([import("./reactflow/ReactFlowCanvas"), import("./reactflow/layoutRunner")]).then(([, runner]) => {
    if (options.warmLayout) runner.prewarmLayoutWorker()
  })
}
