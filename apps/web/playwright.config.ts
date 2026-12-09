import { defineConfig, devices } from "@playwright/test"

// Requires the local stack: `make up && make migrate && make dev` (API :8000, web :5173, mock IdP :8080).
export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  fullyParallel: false,
  reporter: [["list"]],
  use: {
    baseURL: process.env.OCTOPUS_WEB_URL ?? "http://localhost:5173",
    trace: "retain-on-failure",
    // Fixed locale so formatted numbers and money (e.g. "1,250,000.00 CHF") are deterministic.
    locale: "en-US",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
})
