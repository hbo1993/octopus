import type { RelationshipType } from "@/api/types"

/** A node taking part in a connection. `id`/`name` are optional: ids enable the self-loop rule, names fill the sentence. */
export interface ChoiceEndpoint {
  nodeTypeId: string
  id?: string
  name?: string
}

export interface Choice {
  typeKey: string
  /** forward: the "from" node is the relationship source; inverse: it is the target. */
  direction: "forward" | "inverse"
  /** Reads from the "from" node's point of view, e.g. { subject: "Demo PM", verb: "leads", object: "Education Ontology" }. */
  sentence: { subject: string; verb: string; object: string }
  /** Stored direction to POST (empty string when the endpoint had no id). */
  sourceId: string
  targetId: string
}

type Endpoints = RelationshipType["source_types"]

/** null means "any node type". */
function accepts(allowed: Endpoints, nodeTypeId: string) {
  return allowed === null || allowed.some((t) => t.id === nodeTypeId)
}

function fits(type: RelationshipType, source: ChoiceEndpoint, target: ChoiceEndpoint) {
  if (!accepts(type.source_types, source.nodeTypeId) || !accepts(type.target_types, target.nodeTypeId)) return false
  const sameNode = Boolean(source.id) && source.id === target.id
  return !sameNode || type.allow_self_loop
}

/**
 * Relationship types that may connect `from` to `to`, in both directions, one entry per distinct meaning.
 * Pure (no I/O): reused by the graph's drag-to-connect picker. Archived types are excluded; symmetric types appear once.
 */
export function relationshipChoices(from: ChoiceEndpoint, to: ChoiceEndpoint, types: RelationshipType[]): Choice[] {
  const subject = from.name ?? ""
  const object = to.name ?? ""
  const fromId = from.id ?? ""
  const toId = to.id ?? ""
  const choices: Choice[] = []
  for (const type of types) {
    if (type.archived_at !== null) continue
    if (type.is_symmetric) {
      const straight = fits(type, from, to)
      if (straight || fits(type, to, from)) {
        choices.push({
          typeKey: type.key,
          direction: "forward",
          sentence: { subject, verb: type.forward_label, object },
          // Defensive: when only the swapped order fits, post that so the direction is always allowed.
          sourceId: straight ? fromId : toId,
          targetId: straight ? toId : fromId,
        })
      }
      continue
    }
    if (fits(type, from, to)) {
      choices.push({
        typeKey: type.key,
        direction: "forward",
        sentence: { subject, verb: type.forward_label, object },
        sourceId: fromId,
        targetId: toId,
      })
    }
    if (fits(type, to, from)) {
      choices.push({
        typeKey: type.key,
        direction: "inverse",
        sentence: { subject, verb: type.inverse_label, object },
        sourceId: toId,
        targetId: fromId,
      })
    }
  }
  return choices
}
