import { describe, expect, it, vi } from "vitest"

const runner = vi.hoisted(() => ({ prewarmLayoutWorker: vi.fn(), terminateParkedLayoutWorker: vi.fn() }))
vi.mock("./reactflow/layoutRunner", () => runner)
vi.mock("./reactflow/ReactFlowCanvas", () => ({ ReactFlowCanvas: () => null }))

const { holdGraphImplementation } = await import("./preload")
const settle = () => new Promise((r) => setTimeout(r, 5))

describe("holdGraphImplementation", () => {
  it("prewarms, survives a release-then-acquire (StrictMode), and terminates the parked worker on final release", async () => {
    const first = holdGraphImplementation("reactflow", { warmLayout: true })
    await settle()
    expect(runner.prewarmLayoutWorker).toHaveBeenCalled()
    first()
    const second = holdGraphImplementation("reactflow", { warmLayout: true })
    await settle()
    expect(runner.terminateParkedLayoutWorker).not.toHaveBeenCalled()
    second()
    second()
    await settle()
    expect(runner.terminateParkedLayoutWorker).toHaveBeenCalledTimes(1)
  })
})
