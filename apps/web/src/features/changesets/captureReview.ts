import { noteFields } from "@/features/opportunities/medpicc"

import type { ChangeItem, ChangeSet } from "./api"

export function differsFromGraph(proposal: ChangeSet, item: ChangeItem): boolean {
  if (proposal.source !== "capture_text") return false
  if (item.action === "set_node_role") {
    const previous = proposal.labels.role_values?.[item.node.id]
    return previous?.state === "value" && previous.value !== item.role
  }
  if (item.action === "update_opportunity") {
    const previous = proposal.labels.opportunities?.[item.node.id]
    if (!previous) return false
    return noteFields.some(([key]) => !!previous.notes[key] && previous.notes[key] !== item.notes?.[key])
      || (["champion", "economic_buyer"] as const).some((role) => {
        const current = previous[role]
        const proposed = item[role] ?? []
        return current.length > 0 && (current.length !== proposed.length
          || current.some((person) => !proposed.some((ref) => ref.kind === "node" && ref.id === person.id)))
      })
  }
  return false
}
