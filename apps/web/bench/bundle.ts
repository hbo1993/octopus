/**
 * Bundle size measurement for the M1.1 spike (UI_DESIGN §5 "Bundle size added (gz) ≤ 200 KB lazy chunk").
 * gzip = Node zlib level 9 over the minified production output.
 *
 * 1. Gate figure, per implementation: a production build of a one-line entry that imports only that
 *    implementation (CytoscapeCanvas or ReactFlowCanvas), with React external (it is in the app's initial
 *    bundle already). Everything emitted (JS, CSS, the React Flow worker) is library + adapter code.
 * 2. Library packages only (no adapter code): the same, importing only the packages and names the adapter uses.
 * 3. Context: the real app build's lazy chunks from its Vite manifest. In the app today Cytoscape sits inside
 *    the GraphPage route chunk (it is the default implementation) and React Flow is its own lazy chunk.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { gzipSync } from "node:zlib"

import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { build } from "vite"

import type { BundleFile, BundleResult } from "./metrics.ts"

const webRoot = path.resolve(import.meta.dirname, "..")
const REACT_EXTERNAL = [/^react($|\/)/, /^react-dom($|\/)/, /^scheduler($|\/)/]

const gzKB = (file: string) => gzipSync(readFileSync(file), { level: 9 }).length / 1024

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}

async function buildEntry(name: string, source: string): Promise<BundleFile[]> {
  // Entries live under node_modules/.tmp so bare imports resolve from apps/web/node_modules.
  const entryDir = path.join(webRoot, "node_modules/.tmp/bench-bundle")
  mkdirSync(entryDir, { recursive: true })
  const entry = path.join(entryDir, `${name}.tsx`)
  writeFileSync(entry, source)
  const outDir = mkdtempSync(path.join(tmpdir(), `octopus-bundle-${name}-`))
  try {
    await build({
      configFile: false,
      root: webRoot,
      logLevel: "error",
      mode: "production",
      plugins: [react(), tailwindcss()],
      resolve: { alias: { "@": path.join(webRoot, "src") } },
      build: { outDir, emptyOutDir: true, write: true, rollupOptions: { input: { [name]: entry }, external: REACT_EXTERNAL } },
    })
    return walk(outDir)
      .filter((f) => /\.(js|css)$/.test(f))
      .map((f) => ({ file: path.basename(f).replace(/-[A-Za-z0-9_-]{8}\./, "."), gzKB: gzKB(f) }))
  } finally {
    rmSync(outDir, { recursive: true, force: true })
    rmSync(entry, { force: true })
  }
}

const sum = (files: BundleFile[]) => files.reduce((a, f) => a + f.gzKB, 0)

interface ManifestChunk {
  file: string
  src?: string
  isEntry?: boolean
  isDynamicEntry?: boolean
  imports?: string[]
  css?: string[]
  assets?: string[]
}

/** Real app build (index.html only) with a manifest: added gz per graph lazy chunk. */
async function appManifestChunks(): Promise<BundleResult["appManifest"]> {
  const outDir = mkdtempSync(path.join(tmpdir(), "octopus-app-manifest-"))
  try {
    await build({ root: webRoot, configFile: path.join(webRoot, "vite.config.ts"), logLevel: "error", mode: "production", build: { outDir, emptyOutDir: true, manifest: true } })
    const manifest = JSON.parse(readFileSync(path.join(outDir, ".vite/manifest.json"), "utf8")) as Record<string, ManifestChunk>
    const initial = new Set<string>()
    const visit = (key: string) => {
      if (initial.has(key)) return
      initial.add(key)
      for (const i of manifest[key]?.imports ?? []) visit(i)
    }
    for (const [k, c] of Object.entries(manifest)) if (c.isEntry) visit(k)
    // Files a lazy chunk adds on top of the initial bundle: its own JS + CSS + static imports not already loaded.
    const added = (key: string, alreadyLoaded: Set<string>) => {
      const files = new Set<string>()
      const go = (k: string) => {
        const c = manifest[k]
        if (!c || alreadyLoaded.has(k) || files.has(c.file)) return
        files.add(c.file)
        for (const css of c.css ?? []) files.add(css)
        for (const i of c.imports ?? []) go(i)
      }
      go(key)
      return [...files]
    }
    const keyOf = (re: RegExp) => Object.keys(manifest).find((k) => re.test(k))
    const out: BundleResult["appManifest"] = []
    const graphPage = keyOf(/features\/graph\/GraphPage\.tsx$/)
    const rf = keyOf(/graph\/reactflow\/ReactFlowCanvas\.tsx$/)
    const toFiles = (files: string[]) => files.map((f) => ({ file: path.basename(f).replace(/-[A-Za-z0-9_-]{8}\./, "."), gzKB: gzKB(path.join(outDir, f)) }))
    if (graphPage) {
      const files = toFiles(added(graphPage, initial))
      out.push({ chunk: "GraphPage route chunk", note: "includes Cytoscape.js + fcose + edgehandles (default implementation) and the graph page code", gzKB: sum(files), files })
    }
    if (rf) {
      const afterPage = new Set(initial)
      if (graphPage) for (const k of Object.keys(manifest)) if (added(graphPage, initial).includes(manifest[k].file)) afterPage.add(k)
      const workerFiles = readdirSync(path.join(outDir, "assets")).filter((f) => /^layout\.worker-.*\.js$/.test(f))
      const files = toFiles([...added(rf, afterPage), ...workerFiles.map((f) => `assets/${f}`)])
      out.push({ chunk: "ReactFlowCanvas lazy chunk (+ layout worker)", note: "loaded on top of the GraphPage chunk", gzKB: sum(files), files })
    }
    return out
  } finally {
    rmSync(outDir, { recursive: true, force: true })
  }
}

export async function measureBundles(): Promise<BundleResult> {
  const cy = await buildEntry("cytoscape-impl", `import { CytoscapeCanvas } from "@/graph/cytoscape/CytoscapeCanvas"\nconsole.log(CytoscapeCanvas)\n`)
  const rf = await buildEntry("reactflow-impl", `import { ReactFlowCanvas } from "@/graph/reactflow/ReactFlowCanvas"\nconsole.log(ReactFlowCanvas)\n`)
  const cyLib = await buildEntry(
    "cytoscape-lib",
    `import cytoscape from "cytoscape"\nimport edgehandles from "cytoscape-edgehandles"\nimport fcose from "cytoscape-fcose"\nconsole.log(cytoscape, edgehandles, fcose)\n`,
  )
  const rfLib = await buildEntry(
    "reactflow-lib",
    `import "@xyflow/react/dist/base.css"\nimport { EdgeLabelRenderer, Handle, Position, ReactFlow, ReactFlowProvider, useConnection, useReactFlow } from "@xyflow/react"\nimport { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force"\nconsole.log(EdgeLabelRenderer, Handle, Position, ReactFlow, ReactFlowProvider, useConnection, useReactFlow, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY)\n`,
  )
  return {
    perLibrary: { cytoscape: { gzKB: sum(cy), files: cy }, reactflow: { gzKB: sum(rf), files: rf } },
    libraryOnly: {
      cytoscape: { gzKB: sum(cyLib), packages: ["cytoscape", "cytoscape-fcose (+ cose-base, layout-base)", "cytoscape-edgehandles"] },
      reactflow: { gzKB: sum(rfLib), packages: ["@xyflow/react (+ @xyflow/system, zustand, d3-zoom/drag/selection)", "@xyflow/react/dist/base.css", "d3-force"] },
    },
    appManifest: await appManifestChunks(),
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(await measureBundles(), null, 2))
}
