/// <reference types="vitest/config" />
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, searchForWorkspaceRoot } from 'vite'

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
    css: false,
  },
})
