import { ChevronDown, type LucideIcon } from "lucide-react"
import { useId, useState, type ReactNode } from "react"

import { cn } from "@/lib/utils"

/**
 * One inspector section: a small line icon, a 14px title (the region's accessible name), a subtle count,
 * actions on the right and an optional collapse chevron. Sections are separated by the panel's dividers,
 * never boxed in a card.
 */
export function InspectorSection({ title, icon: Icon, count, actions, collapsible = false, children, className }: {
  title: string
  icon: LucideIcon
  count?: number
  actions?: ReactNode
  collapsible?: boolean
  children?: ReactNode
  className?: string
}) {
  const id = useId()
  const [open, setOpen] = useState(true)
  return (
    <section aria-labelledby={`${id}-title`} className={cn("flex flex-col gap-2", className)}>
      <div className="flex min-h-7 items-center gap-2">
        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={2} />
        <h3 id={`${id}-title`} className="text-sm leading-5 font-semibold tracking-tight">{title}</h3>
        {count ? <span className="text-xs tabular-nums text-fg-faint">{count}</span> : null}
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          {open ? actions : null}
          {collapsible ? (
            <button type="button" aria-expanded={open} aria-controls={`${id}-body`} aria-label={`${open ? "Collapse" : "Expand"} ${title}`}
              onClick={() => setOpen((v) => !v)}
              className="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40">
              <ChevronDown aria-hidden className={cn("size-3.5 transition-transform duration-150", !open && "-rotate-90")} />
            </button>
          ) : null}
        </span>
      </div>
      <div id={`${id}-body`} hidden={!open} className="flex flex-col gap-2 [&[hidden]]:hidden">{children}</div>
    </section>
  )
}

/** A compact one-line empty state: a muted icon and a short sentence, no reserved space. */
export function InspectorEmpty({ icon: Icon, children }: { icon?: LucideIcon; children: ReactNode }) {
  return (
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
      {Icon ? <Icon aria-hidden className="size-3.5 shrink-0 text-fg-faint" /> : null}
      {children}
    </p>
  )
}
