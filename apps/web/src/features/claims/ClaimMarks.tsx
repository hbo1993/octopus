import type { Claim } from "@/api/types"
import { Badge } from "@/components/ui/badge"

import { LIFECYCLE_LABEL, ORIGIN_LABEL } from "./labels"

interface Mark {
  key: string
  text: string
  name: string
}

/** The notable marks of a claim, in display order (UI_DESIGN §1.3). Fact, unverified, manual and active show nothing. */
function claimMarks(claim: Claim): Mark[] {
  const marks: Mark[] = []
  if (claim.origin === "ai_extracted" || claim.origin === "ai_inferred")
    marks.push({ key: "origin", text: ORIGIN_LABEL[claim.origin], name: `Origin: ${ORIGIN_LABEL[claim.origin]}` })
  // Archived records already carry an "Archived" tag where they are listed.
  if (claim.lifecycle === "superseded") marks.push({ key: "lifecycle", text: LIFECYCLE_LABEL.superseded, name: `Lifecycle: ${LIFECYCLE_LABEL.superseded}` })
  return marks
}

export function ClaimMarks({ claim }: { claim: Claim }) {
  const marks = claimMarks(claim)
  if (marks.length === 0) return null
  return (
    <span className="inline-flex flex-wrap items-center gap-1" data-slot="claim-marks">
      {marks.map((m) => (
        <Badge key={m.key} variant="outline" role="img" aria-label={m.name} title={m.name} className="font-normal">
          {m.text}
        </Badge>
      ))}
    </span>
  )
}
