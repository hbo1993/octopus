import { AlertTriangle } from "lucide-react"

import type { DataFlag } from "@/api/types"
import { cn } from "@/lib/utils"

/** Data-flag tag: SYNTHETIC in neutral, REAL DATA in amber with an icon (UI_DESIGN §2.2). */
export function DataFlagChip({ flag, className }: { flag: DataFlag; className?: string }) {
  if (flag === "real") {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-sm border border-warn/40 bg-warn/10 px-1.5 py-px text-[11px] font-semibold uppercase tracking-wide text-warn",
          className,
        )}
      >
        <AlertTriangle aria-hidden className="size-3" />
        Real data
      </span>
    )
  }
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-sm border border-border bg-surface-2 px-1.5 py-px text-[11px] font-semibold uppercase tracking-wide text-muted-foreground",
        className,
      )}
    >
      Synthetic
    </span>
  )
}
