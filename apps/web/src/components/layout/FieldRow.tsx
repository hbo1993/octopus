import type { LucideIcon } from "lucide-react"
import type { ReactNode } from "react"

import { cn } from "@/lib/utils"

/**
 * A read-only field row of the inspector: muted label (with a small type icon) on the left and the value on
 * the right; label above value when the panel (an `@container/inspector`) is narrow. An editor's action sits
 * at the end. Only editable rows react to hover, so a read-only row never looks editable.
 */
export function FieldRow({ label, labelId, ariaLabel, icon: Icon, action, editable = false, children, className }: {
  label: ReactNode
  /** Id of the label element, when the group is named by it. */
  labelId?: string
  /** Accessible name of the group, when not named by `labelId`. */
  ariaLabel?: string
  icon?: LucideIcon
  action?: ReactNode
  editable?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <div role="group" aria-labelledby={labelId} aria-label={labelId ? undefined : ariaLabel}
      className={cn(
        "group/prop -mx-2 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-0.5 rounded-md px-2 py-1.5 text-[13px] leading-5 transition-colors duration-100",
        "@min-[20rem]/inspector:grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)_auto]",
        editable && "hover:bg-muted/60 focus-within:bg-muted/60",
        className,
      )}>
      <span id={labelId} className="col-start-1 row-start-1 flex min-w-0 items-center gap-1.5 text-xs leading-5 text-muted-foreground">
        {Icon ? <Icon aria-hidden className="size-3.5 shrink-0 text-fg-faint" /> : null}
        <span className="min-w-0 break-words">{label}</span>
      </span>
      <div className="col-start-1 row-start-2 min-w-0 @min-[20rem]/inspector:col-start-2 @min-[20rem]/inspector:row-start-1">{children}</div>
      {action ? (
        <div className="col-start-2 row-span-2 row-start-1 -my-0.5 flex items-start @min-[20rem]/inspector:col-start-3 @min-[20rem]/inspector:row-span-1">{action}</div>
      ) : null}
    </div>
  )
}
