import { Badge } from "@/components/ui/badge"
import { formatDateValue } from "@/features/entities/dates"

import type { Validity } from "./validity"

type AnyBound = Validity["from"] | Validity["to"]

function boundText(bound: AnyBound): string {
  if ("date" in bound) return formatDateValue(bound.date, bound.precision)
  return bound.status === "open" ? "open" : "Unknown"
}

/** "Mar 2026 → open", "Unknown → open", "1 Mar 2026 → 30 Jun 2026". Unknown is always the word "Unknown". */
export function ValidityText({ validity, ended = false }: { validity: Validity; ended?: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <span>
        {boundText(validity.from)} → {boundText(validity.to)}
      </span>
      {ended ? <Badge variant="outline">Ended</Badge> : null}
    </span>
  )
}
