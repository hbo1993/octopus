import type { Claim, SourceType } from "@/api/types"

/** Display labels for the claim dimensions (spec §5.3). The UI uses these exact terms. */
export const CLAIM_TYPE_LABEL: Record<Claim["claim_type"], string> = {
  fact: "Fact",
  observation: "Observation",
  assessment: "Assessment",
  assumption: "Assumption",
  proposal: "Proposal",
}

export const VERIFICATION_LABEL: Record<Claim["verification"], string> = {
  unverified: "Unverified",
  verified: "Verified",
  disputed: "Disputed",
}

export const ORIGIN_LABEL: Record<Claim["origin"], string> = {
  manual: "Manual",
  import: "Import",
  ai_extracted: "AI extracted",
  ai_inferred: "AI inferred",
}

export const LIFECYCLE_LABEL: Record<Claim["lifecycle"], string> = {
  active: "Active",
  archived: "Archived",
  superseded: "Superseded",
}

export const DISTRIBUTION_LABEL: Record<Claim["distribution"], string> = {
  standard: "Standard",
  internal_only: "Internal only",
}

/**
 * Claim types a user may choose, with their one-line meaning (spec §5.3). Assessment is deliberately absent: it is
 * recorded through the governed assessment feature, never as a claim type (the server rejects it).
 */
export const CHOOSABLE_CLAIM_TYPES = [
  { value: "fact", description: "Established and documented, such as an org chart or a signed decision." },
  { value: "observation", description: "Something a person saw or heard, such as a remark in a steering committee." },
  { value: "assumption", description: "Believed for planning but not confirmed." },
  { value: "proposal", description: "A suggested or intended state that is not yet agreed." },
] as const satisfies readonly { value: Exclude<Claim["claim_type"], "assessment">; description: string }[]

export const ASSESSMENT_NOTE = "Assessments are recorded separately and are not available here."

export const SOURCE_TYPE_LABEL: Record<SourceType, string> = {
  note: "Note",
  document_ref: "Document reference",
  meeting_record: "Meeting record",
  link: "Link",
}

export const SOURCE_TYPES = Object.keys(SOURCE_TYPE_LABEL) as SourceType[]

/** Spec §9: shown on every evidence form. */
export const EVIDENCE_GUIDANCE =
  "Write as if the person will read it. Don't record gossip, health, family, political, religious or union details, private life or personality judgments."

/** Why a claim is effectively Internal only (server `effective_reasons`); `record` needs no suffix. */
export const EFFECTIVE_REASON_LABEL: Record<Claim["effective_reasons"][number], string | null> = {
  record: null,
  type_default: "from the type default",
  evidence: "from evidence",
  owner: "from the entity",
  endpoint: "from a connected entity",
  context: "from its context",
  participant: "from a participant",
}

/** "Internal only", with "(from evidence, from a participant)" when sources other than the record contribute. */
export function internalOnlyText(reasons: readonly Claim["effective_reasons"][number][] = []): string {
  const from = reasons.map((r) => EFFECTIVE_REASON_LABEL[r]).filter((label): label is string => label !== null)
  return from.length > 0 ? `Internal only (${from.join(", ")})` : "Internal only"
}
