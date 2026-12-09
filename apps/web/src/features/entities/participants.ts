import type { Node, NodeType, ParticipantDef, ParticipantInput } from "@/api/types"

/** The chosen participant of one role (enough to show it without another request). */
export interface ParticipantChoice {
  id: string
  display_name: string
  type: { id: string; label: string }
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

