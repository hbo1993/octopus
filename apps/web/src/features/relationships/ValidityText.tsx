import { Badge } from "@/components/ui/badge"

import { formatValidity, type Validity } from "./validity"

/** "Mar 2026 → open", "Unknown → open", "1 Mar 2026 → 30 Jun 2026". Unknown is always the word "Unknown". */
export function ValidityText({ validity, ended = false }: { validity: Validity; ended?: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <span>
        {formatValidity(validity)}
      </span>
      {ended ? <Badge variant="outline">Ended</Badge> : null}
    </span>
  )
}
