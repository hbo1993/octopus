import { useId } from "react"

import { Badge } from "@/components/ui/badge"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

/** UI_DESIGN §1.3. Copy states the distribution effect only; it never claims access protection (ADR-0002). */
export const INTERNAL_ONLY_EXPLANATION = "Visible to all workspace members. Excluded from exports, client handovers and templates."

/**
 * Compact Internal Only marker: the "outbound blocked" glyph ⊘ with "Internal only", never a padlock.
 * Internal Only is a distribution classification, not access control. The explanation is the tooltip and
 * the tag's accessible description, so keyboard and screen-reader users get it too.
 */
export function InternalOnlyTag() {
  const descriptionId = useId()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge variant="outline" tabIndex={0} data-slot="internal-only-tag" aria-describedby={descriptionId} className="cursor-default">
          <span aria-hidden>⊘</span>
          <span>Internal only</span>
          <span id={descriptionId} className="sr-only">
            {INTERNAL_ONLY_EXPLANATION}
          </span>
        </Badge>
      </TooltipTrigger>
      <TooltipContent>{INTERNAL_ONLY_EXPLANATION}</TooltipContent>
    </Tooltip>
  )
}
