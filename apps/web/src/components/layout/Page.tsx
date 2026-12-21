import type { ReactNode } from "react"

import { cn } from "cn"

/**
 * The frame every workspace tab uses: one width, one padding, one rhythm between sections.
 * `narrow` is for settings-style pages (forms and lists of types).
 */
export function Page({ width = "default", className, children }: {
  width?: "default" | "narrow"
  className?: string
  children: ReactNode
}) {
  return (
    <div className={cn("mx-auto flex w-full flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8", width === "narrow" ? "max-w-4xl" : "max-w-6xl", className)}>
      {children}
    </div>
  )
}

/** One title style for every page (UI_DESIGN §1.2: 20 px, weight 600), with optional count, description and actions. */
export function PageHeader({ title, count, description, actions, icon }: {
  title: ReactNode
  count?: number
  description?: ReactNode
  actions?: ReactNode
  icon?: ReactNode
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="flex min-w-0 items-center gap-2.5 text-[20px] leading-7 font-semibold tracking-tight">
          {icon}
          <span className="min-w-0 break-words">{title}</span>
          {count !== undefined ? <span className="tabular-nums text-sm font-normal text-muted-foreground">{count}</span> : null}
        </h1>
        {description ? <p className="max-w-prose text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  )
}
