import type { GroupValue } from "@/features/groups/api"
import { MEDPICC, type MedpiccAssignment } from "@/features/opportunities/medpicc"
import { OPPORTUNITY_KEY } from "@/features/opportunities/style"

import type { NeighbourhoodNode } from "./api"
import { powerInterestLabel } from "./powerInterest"

type LaneDefinition = Pick<GroupValue, "name" | "orientation">

export type ColumnLayout = "group" | "type" | "medpicc" | "power_interest"

/**
 * The column a record belongs to in a column layout. For "group", `definitions` holds the values of the
 * category being shown (by lower-case name). Returns its key ("" for Ungrouped, Not set or Untagged) and label.
 */
export function laneOf(record: NeighbourhoodNode, layout: ColumnLayout, medpicc?: Readonly<Record<string, MedpiccAssignment | undefined>>,
  definitions?: ReadonlyMap<string, LaneDefinition>): { key: string; label: string } {
  if (layout === "medpicc") {
    if (record.type.key === OPPORTUNITY_KEY) return { key: "opportunities", label: "Opportunities" }
    const tag = medpicc?.[record.id]?.tags[0]
    return tag ? { key: tag, label: MEDPICC[tag] } : { key: "", label: "Untagged" }
  }
  if (layout === "power_interest") {
    const value = record.power_interest ?? undefined
    return value ? { key: value, label: powerInterestLabel(value) } : { key: "", label: "Not set" }
  }
  if (layout === "type") return { key: record.type.id, label: record.type.label }
  // With the chosen category's values, the record's value in that category; otherwise its first group.
  const first = definitions ? record.groups?.find((group) => definitions.has(group.toLowerCase())) : record.groups?.[0]
  if (!first) return { key: "", label: "Ungrouped" }
  return { key: first.toLowerCase(), label: definitions?.get(first.toLowerCase())?.name ?? first }
}

