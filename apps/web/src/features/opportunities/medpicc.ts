import type { components } from "@/api/schema"

export type MedpiccTag = components["schemas"]["MedpiccTag"]
export type MedpiccAssignment = components["schemas"]["MedpiccAssignment"]

export const MEDPICC = {
  metrics: "Metrics",
  economic_buyer: "Economic Buyer",
  decision_criteria: "Decision Criteria",
  decision_process: "Decision Process",
  paper_process: "Paper Process",
  identify_pain: "Identify Pain",
  champion: "Champion",
  competition: "Competition",
} satisfies Record<MedpiccTag, string>

export const MEDPICC_ORDER = Object.keys(MEDPICC) as MedpiccTag[]

export const noteFields = [
  ["description", "Description"],
  ["identify_pain", "Customer pain"],
  ["metrics", "Metrics"],
  ["decision_criteria", "Decision criteria"],
  ["decision_process", "Decision process"],
  ["paper_process", "Paper process"],
  ["competition", "Competition"],
] as const
