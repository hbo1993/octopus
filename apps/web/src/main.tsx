import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

// Sonner also injects these styles inline, which the production CSP (style-src 'self') blocks.
import "sonner/dist/styles.css"
import "./index.css"
import { App } from "./app/App"
import { applyInitialTheme } from "./app/theme"

// Dev only: the mock IdP redirects back to localhost, and the sign-in state cookie is per host,
// so a session started on 127.0.0.1 fails at /auth/callback. Move to localhost before anything loads.
if (import.meta.env.DEV && window.location.hostname === "127.0.0.1") {
  window.location.replace(window.location.href.replace("//127.0.0.1", "//localhost"))
}

applyInitialTheme()

const root = document.getElementById("root")
if (!root) throw new Error("Root element missing")

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
