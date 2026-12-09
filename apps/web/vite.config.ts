import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, searchForWorkspaceRoot } from 'vite'
import { configDefaults } from 'vitest/config'

const apiTarget = process.env.OCTOPUS_API_URL ?? 'http://localhost:8000'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  build: {
    // Never inline fonts as data: URIs: the §4.9 CSP has `font-src 'self'`, which blocks an inlined woff2
    // subset. Fonts are always emitted as same-origin files; other assets keep Vite's default inline limit.
    // Checked by bench/productionBuild.test.ts. vite.bench.config.ts inherits this.
    assetsInlineLimit: (file: string) => (/\.(woff2?|ttf|otf|eot)$/.test(file) ? false : undefined),
  },
  server: {
    // Listen on IPv4 loopback like the API (:8000). Vite's default "localhost" can bind only ::1 on
    // macOS, and browsers that resolve localhost to 127.0.0.1 then see nothing.
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    // The dev-only graph bench (/__bench) lazy-loads the synthetic fixtures from the repo root.
    fs: {
      allow: [searchForWorkspaceRoot(process.cwd()), path.resolve(import.meta.dirname, '../../fixtures/synthetic/graph-bench')],
    },
    proxy: {
      '/api': { target: apiTarget, changeOrigin: false },
      '/auth': { target: apiTarget, changeOrigin: false },
    },
  },
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'bench/**/*.test.ts'],
    // The production build guard runs a full `vite build`; it is kept out of the default `pnpm test` and
    // runs via `pnpm test:build` (also a step in scripts/ci.sh).
    exclude: process.env.OCTOPUS_TEST_BUILD === '1' ? configDefaults.exclude : [...configDefaults.exclude, 'bench/productionBuild.test.ts'],
    css: false,
  },
})
