import { spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const webRoot = path.resolve(import.meta.dirname, "..")
const outDir = mkdtempSync(path.join(tmpdir(), "octopus-prod-build-"))

afterAll(() => rmSync(outDir, { recursive: true, force: true }))

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : [path.join(dir, d.name)]))
}

describe("production build", () => {
  let all: string[] = []

  beforeAll(() => {
    // A real `vite build` with NODE_ENV=production (vitest itself runs with NODE_ENV=test, which
    // would make import.meta.env.DEV true and hide a leak).
    const result = spawnSync(process.execPath, [path.join(webRoot, "node_modules/vite/bin/vite.js"), "build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "error"], {
      cwd: webRoot,
      env: { ...process.env, NODE_ENV: "production" },
      encoding: "utf8",
    })
    expect(result.status, result.stderr).toBe(0)
    all = files(outDir)
  }, 120_000)

  it("bench route and React Flow prototype absent in production: no bench code, hooks, fixtures, React Flow chunk or worker in dist", () => {
    expect(all.some((f) => /GraphPage-.*\.js$/.test(f))).toBe(true)
    expect(all.filter((f) => /ReactFlowCanvas|layout\.worker|xyflow|bench/i.test(path.basename(f)))).toEqual([])
    expect(all.filter((f) => /\.json$/.test(f))).toEqual([])
    for (const file of all.filter((f) => /\.(js|css|html|map)$/.test(f))) {
      const text = readFileSync(file, "utf8")
      for (const needle of ["__octopusBench", "__bench", "graph-bench", "BenchPage", "Demo Org 0", "xyflow", "ReactFlowCanvas", "layout.worker", "benchMain", "bench.html", "__octopusCanvas"]) {
        expect(text.includes(needle), `${path.basename(file)} contains ${needle}`).toBe(false)
      }
    }
  })

  it("pre-empts Cytoscape's injected stylesheet: a linked same-origin file replaces its inline <style> (§4.9 strict style-src)", () => {
    const html = readFileSync(path.join(outDir, "index.html"), "utf8")
    expect(html).toContain('id="__________cytoscape_stylesheet"')
    expect(all).toContain(path.join(outDir, "cytoscape-container.css"))
    expect(readFileSync(path.join(outDir, "cytoscape-container.css"), "utf8")).toMatch(/\.__________cytoscape_container\s*\{\s*position:\s*relative;?\s*\}/)
  })

  it("fonts are emitted as same-origin files, never inlined as data: URIs (§4.9 CSP font-src 'self')", () => {
    const css = all.filter((f) => /\.css$/.test(f))
    expect(css.length).toBeGreaterThan(0)
    for (const file of css) {
      const text = readFileSync(file, "utf8")
      expect(/data:(font\/|application\/(x-)?font)/i.test(text), `${path.basename(file)} inlines a font as a data: URI`).toBe(false)
    }
    expect(all.some((f) => /\.woff2?$/.test(f))).toBe(true)
  })
})
