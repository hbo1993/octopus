import { useId } from "react"

import type { Claim } from "@/api/types"
import { Badge } from "@/components/ui/badge"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { internalOnlyText } from "@/features/claims/labels"

/** UI_DESIGN §1.3. Copy states the distribution effect only; it never claims access protection (ADR-0002). */
export const INTERNAL_ONLY_EXPLANATION = "Visible to all workspace members. Excluded from exports, client handovers and templates."

/**
 * Compact Internal Only marker: the "outbound blocked" glyph ⊘ with "Internal only", never a padlock.
 * Internal Only is a distribution classification, not access control. The explanation is the tooltip and
 * the tag's accessible description, so keyboard and screen-reader users get it too. The description lives
 * outside the badge in a hidden element (aria-describedby still reads it), so it is announced once, not
 * also as part of the badge's text. `reasons` (the server's `effective_reasons`) add "(from evidence)" and the like
 * when the classification comes from somewhere other than the record itself (UI_DESIGN §1.3).
 */
export function InternalOnlyTag({ reasons }: { reasons?: Claim["effective_reasons"] } = {}) {
  const descriptionId = useId()
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge variant="outline" tabIndex={0} data-slot="internal-only-tag" aria-describedby={descriptionId} className="cursor-default">
            <span aria-hidden>⊘</span>
            <span>{internalOnlyText(reasons)}</span>
          </Badge>
        </TooltipTrigger>
        <TooltipContent>{INTERNAL_ONLY_EXPLANATION}</TooltipContent>
      </Tooltip>
      <span id={descriptionId} hidden>
        {INTERNAL_ONLY_EXPLANATION}
      </span>
    </>
  )
}
