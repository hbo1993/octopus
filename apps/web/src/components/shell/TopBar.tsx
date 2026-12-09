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

export function TopBar({ center, right }: { center?: ReactNode; right?: ReactNode }) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-3 bg-header px-4 text-header-fg">
      <Brand />
      <span aria-hidden className="h-5 w-px bg-white/25" />
      <div className="flex min-w-0 flex-1 items-center gap-2">{center}</div>
      <div className="flex items-center gap-1">{right}</div>
    </header>
  )
}
