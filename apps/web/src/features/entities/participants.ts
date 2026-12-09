import type { Node, NodeType, ParticipantDef, ParticipantInput } from "@/api/types"

/** The chosen participant of one role (enough to show it without another request). */
export interface ParticipantChoice {
  id: string
  display_name: string
  type: { id: string; label: string }
  /** Record distribution of the chosen entity (to predict the derived name's classification). */
  distribution?: "standard" | "internal_only"
}

/** Chosen participants by role key; null or absent = none chosen. */
export type ParticipantValue = Record<string, ParticipantChoice | null>

/** The request's `participants`, in role order (one per chosen role). */
export function participantsBody(nodeType: NodeType, value: ParticipantValue): ParticipantInput[] {
  return nodeType.participants.flatMap((role) => {
    const chosen = value[role.role_key]
    return chosen ? [{ role_key: role.role_key, node_id: chosen.id }] : []
  })
}

/** "Incomplete — missing: Assignee": required roles without an active participant (computed by the server at read time). */
export function incompleteParticipantsText(node: Pick<Node, "missing_participants">, roles: ParticipantDef[]): string {
  const labels = node.missing_participants.map((key) => roles.find((r) => r.role_key === key)?.label ?? key)
  return `Incomplete — missing: ${labels.join(", ")}`
}


export const DERIVED_INTERNAL_ONLY_HINT =
  "This entity will be Internal Only because its name comes from an Internal Only participant."

/**
 * Client prediction of the server's no-laundering rule (plan M1.4 decision 10): with a blank name, the name is derived
 * from the end 1 and end 2 participants, and the record becomes Internal Only when either is. The server decides.
 */
export function derivedNameIsInternalOnly(nodeType: NodeType, value: ParticipantValue, displayName: string): boolean {
  if (!nodeType.is_association || displayName.trim()) return false
  return nodeType.participants.some(
    (role) => (role.display_slot === 1 || role.display_slot === 2) && value[role.role_key]?.distribution === "internal_only",
  )
}
