/**
 * Serves the production-like bench build (dist-bench/, from `vite.bench.config.ts`) with Vite preview,
 * optionally with the UI_DESIGN §4.9 Content-Security-Policy header (M1.1 spike, Task 5). Synthetic data only.
 *
 *   pnpm --dir apps/web bench:csp [--csp inline|strict|none] [--port 4174] [--no-build]
 *
 * `inline` = the brief's policy with `style-src 'self' 'unsafe-inline'`; `strict` = the same policy without
 * `'unsafe-inline'`. Neither allows `unsafe-eval`. Workers fall back to `default-src 'self'` (same-origin only).
 */
import { spawnSync } from "node:child_process"
import path from "node:path"
import { preview, type PreviewServer } from "vite"

export type CspMode = "none" | "inline" | "strict"

const webRoot = path.resolve(import.meta.dirname, "..")
const configFile = path.join(webRoot, "vite.bench.config.ts")

const BASE_POLICY = "default-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'"

/** The exact policy strings used by the spike (brief, Task 5). */
export function cspHeader(mode: Exclude<CspMode, "none">): string {
  return mode === "inline" ? `${BASE_POLICY}; style-src 'self' 'unsafe-inline'` : `${BASE_POLICY}; style-src 'self'`
}

/** Production build of bench.html into dist-bench/ (never dist/). */
export function buildBench(): void {
  const result = spawnSync(process.execPath, [path.join(webRoot, "node_modules/vite/bin/vite.js"), "build", "--config", configFile, "--logLevel", "error"], {
    cwd: webRoot,
    env: { ...process.env, NODE_ENV: "production" },
    stdio: "inherit",
  })
  if (result.status !== 0) throw new Error("bench build failed")
}

export async function startBenchPreview(options: { csp: CspMode; port: number }): Promise<{ url: string; close(): Promise<void> }> {
  const headers: Record<string, string> = options.csp === "none" ? {} : { "Content-Security-Policy": cspHeader(options.csp) }
  const server: PreviewServer = await preview({
    configFile,
    root: webRoot,
    logLevel: "error",
    preview: { port: options.port, strictPort: true, host: "127.0.0.1", headers },
  })
  return { url: `http://127.0.0.1:${options.port}/bench.html`, close: () => server.close() }
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const csp = (arg("csp") ?? "strict") as CspMode
  if (!["none", "inline", "strict"].includes(csp)) throw new Error(`--csp must be none, inline or strict (got ${csp})`)
  const port = Number(arg("port") ?? 4174)
  if (!process.argv.includes("--no-build")) buildBench()
  const server = await startBenchPreview({ csp, port })
  console.log(`bench preview (${csp === "none" ? "no CSP" : cspHeader(csp)}): ${server.url}?lib=cytoscape&dataset=S`)
}
