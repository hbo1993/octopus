import type { ReactNode } from "react"

import { Brand } from "./Brand"

export function SkipLink() {
  return (
    <a
      href="#main"
      className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
    >
      Skip to main content
    </a>
  )
}

export function TopBar({ center, nav, right }: { center?: ReactNode; nav?: ReactNode; right?: ReactNode }) {
  return (
    <header className="flex h-13 shrink-0 items-center gap-2.5 bg-header pr-3 pl-3.5 text-header-fg">
      <Brand />
      <span aria-hidden className="h-4 w-px bg-white/20" />
      {/* Workspace switcher, then the workspace's pages, left-aligned right after it. */}
      <div className="flex min-w-0 shrink items-center gap-2 [&>*]:max-w-[14rem]">{center}</div>
      {nav ? <span aria-hidden className="h-4 w-px shrink-0 bg-white/15" /> : null}
      {nav ?? <div className="flex-1" />}
      {/* The current page's own header tools (the graph puts About and Octopilot here). */}
      <div id="topbar-tools" className="flex items-center gap-0.5 empty:hidden" />
      <span aria-hidden className="h-4 w-px bg-white/15 [#topbar-tools:empty+&]:hidden" />
      <div className="flex items-center gap-1">{right}</div>
    </header>
  )
}
