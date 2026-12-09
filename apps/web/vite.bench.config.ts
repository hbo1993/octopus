import path from "node:path"
import { defineConfig, mergeConfig } from "vite"

import base from "./vite.config.ts"

/**
 * Production-like build of the graph bench (UI_DESIGN §5), separate from the app build: its only input is
 * bench.html and it writes to dist-bench/, never dist/. Mode "bench" keeps `import.meta.env.DEV` false
 * (React production build, no StrictMode double effects) while enabling the `window.__octopusBench` hooks.
 *   build:   vite build --config vite.bench.config.ts
 *   serve:   node bench/csp-preview.ts (optionally with the §4.9 CSP header)
 */
export default mergeConfig(
  base,
  defineConfig({
    mode: "bench",
    build: {
      outDir: "dist-bench",
      emptyOutDir: true,
      manifest: true,
      // Never inline fonts as data: URIs: the §4.9 CSP has `font-src 'self'`, so an inlined woff2 subset is
      // blocked. The app build has the same issue (reported in the spike results); here it would mask the
      // library-specific CSP findings, so the bench build emits every font as a same-origin file.
      assetsInlineLimit: (file: string) => (/\.(woff2?|ttf|otf)$/.test(file) ? false : undefined),
      rollupOptions: { input: { bench: path.resolve(import.meta.dirname, "bench.html") } },
    },
  }),
)
