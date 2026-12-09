import type { NodeType, RelationshipType } from "@/api/types"

/**
 * Relationship types a new role may use (plan M1.4 decision 10): active, directed (not symmetric),
 * whose source is any type or includes this association type, and not already bound to a role.
 */
export function participantTypeChoices(types: RelationshipType[], nodeType: NodeType): RelationshipType[] {
  const used = new Set(nodeType.participants.map((p) => p.relationship_type.id))
  return types.filter(
    (t) =>
      t.archived_at === null &&
      !t.is_symmetric &&
      !used.has(t.id) &&
      (t.source_types === null || t.source_types.some((s) => s.id === nodeType.id)),
  )
}
