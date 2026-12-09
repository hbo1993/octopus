/**
 * Organic layout worker. Loaded with `new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" })`,
 * which Vite emits as a same-origin file, so it runs under `default-src 'self'` without `blob:` (UI_DESIGN §4.9).
 * It receives only ids, edge endpoints and positions — never labels or other graph content.
 */
import { runLayoutRequest, type LayoutRequest } from "./layout"

const scope = self as unknown as {
  addEventListener(type: "message", listener: (event: MessageEvent<LayoutRequest>) => void): void
  postMessage(message: unknown): void
}

scope.addEventListener("message", (event) => {
  scope.postMessage(runLayoutRequest(event.data))
})
