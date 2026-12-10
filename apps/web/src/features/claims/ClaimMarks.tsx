import type { Claim } from "@/api/types"
import { InternalOnlyTag } from "@/components/InternalOnlyTag"
import { Badge } from "@/components/ui/badge"

import { CLAIM_TYPE_LABEL, LIFECYCLE_LABEL, ORIGIN_LABEL, VERIFICATION_LABEL } from "./labels"

const CLAIM_TYPE_MARK: Partial<Record<Claim["claim_type"], string>> = {
  observation: "◔ Obs",
  assumption: "◇ Assumption",
  proposal: "◈ Proposal",
  assessment: "◎ Assessment",
}
const VERIFICATION_MARK: Partial<Record<Claim["verification"], string>> = {
  verified: "✓ Verified",
  disputed: "⚠ Disputed",
}

interface Mark {
  key: string
  text: string
  name: string
}

/** The notable marks of a claim, in display order (UI_DESIGN §1.3). Fact, unverified, manual and active show nothing. */
function claimMarks(claim: Claim): Mark[] {
  const marks: Mark[] = []
  const type = CLAIM_TYPE_MARK[claim.claim_type]
  if (type) marks.push({ key: "type", text: type, name: `Claim type: ${CLAIM_TYPE_LABEL[claim.claim_type]}` })
  const verification = VERIFICATION_MARK[claim.verification]
  if (verification) marks.push({ key: "verification", text: verification, name: `Verification: ${VERIFICATION_LABEL[claim.verification]}` })
  if (claim.origin === "ai_extracted" || claim.origin === "ai_inferred")
    marks.push({ key: "origin", text: "✦ AI", name: `Origin: ${ORIGIN_LABEL[claim.origin]}` })
  // Archived records already carry an "Archived" tag where they are listed.
  if (claim.lifecycle === "superseded") marks.push({ key: "lifecycle", text: LIFECYCLE_LABEL.superseded, name: `Lifecycle: ${LIFECYCLE_LABEL.superseded}` })
  return marks
}

/**
 * Compact claim marks (UI_DESIGN §1.3): glyph + short label for notable values only; the accessible name is the full
 * "<Dimension>: <Value>" label. The Internal only tag follows the effective classification, with its reasons.
 * `distribution={false}` where the row already shows its own Internal only tag.
 */
export function ClaimMarks({ claim, distribution = true }: { claim: Claim; density: "compact"; distribution?: boolean }) {
  const marks = claimMarks(claim)
  const internal = distribution && claim.effective_distribution === "internal_only"
  if (marks.length === 0 && !internal) return null
  return (
    <span className="inline-flex flex-wrap items-center gap-1" data-slot="claim-marks">
      {marks.map((m) => (
        <Badge key={m.key} variant="outline" role="img" aria-label={m.name} title={m.name} className="font-normal">
          {m.text}
        </Badge>
      ))}
      {internal ? <InternalOnlyTag reasons={claim.effective_reasons} /> : null}
    </span>
  )
}
