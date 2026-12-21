import type { Claim, SourceType } from "@/api/types"

/** Where a record came from, in plain words (shown in filters, marks and claim details). */
export const ORIGIN_LABEL: Record<Claim["origin"], string> = {
  manual: "Added by hand",
  import: "Imported",
  ai_extracted: "From an imported file",
  ai_inferred: "Suggested by Octopilot",
}

/** The origins a user can filter by. `import` is reserved: nothing records it today. */
export const ORIGIN_FILTERS: Claim["origin"][] = ["manual", "ai_extracted", "ai_inferred"]

export const LIFECYCLE_LABEL: Record<Claim["lifecycle"], string> = {
  active: "Active",
  archived: "Archived",
  superseded: "Superseded",
}

export const SOURCE_TYPE_LABEL: Record<SourceType, string> = {
  note: "Note",
  document_ref: "Document reference",
  meeting_record: "Meeting record",
  link: "Link",
}

export const SOURCE_TYPES = Object.keys(SOURCE_TYPE_LABEL) as SourceType[]

/** Spec §9: shown on every evidence form. */
export const EVIDENCE_GUIDANCE =
  "Write anything useful, including personal information, but nothing harmful (that could endanger, discriminate against or expose a person) or disrespectful. Mark hearsay as unverified."
