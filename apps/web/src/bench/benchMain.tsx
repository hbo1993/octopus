import { createRoot } from "react-dom/client"

import "@/index.css"
import { applyInitialTheme, ThemeProvider } from "@/app/theme"

import { BenchPage } from "./BenchPage"

/**
 * Production-like bench entry (`bench.html`, built with `vite.bench.config.ts`, mode "bench"). Used by the
 * Playwright runner (bench/run.ts) and the CSP check (bench/csp-preview.ts): React production build, no
 * StrictMode, bundled lazy chunks, same as the app. Never part of the app build (index.html is its only
 * input; bench/productionBuild.test.ts proves the app dist has no bench code). Synthetic data only.
 */
applyInitialTheme()

const root = document.getElementById("root")
if (!root) throw new Error("Root element missing")

createRoot(root).render(
  <ThemeProvider>
    <BenchPage />
  </ThemeProvider>,
)
