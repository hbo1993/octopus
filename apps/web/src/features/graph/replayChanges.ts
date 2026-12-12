import type { components } from "@/api/schema"

export type Snapshot = components["schemas"]["ReplaySnapshot"]
export type ReplayCategory = "entities" | "relationships" | "attributes"
export type ReplayChange = {
  id: string
  category: ReplayCategory
  action: "Added" | "Updated" | "Removed"
  label: string
  detail?: string
  medpicc?: boolean
}

export const emptySnapshot: Snapshot = { nodes: [], edges: [], attributes: {}, truncated: false }

const list = new Intl.ListFormat("en", { style: "long", type: "conjunction" })
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function valueText(value: unknown) {
  if (value == null) return "empty"
  const text = typeof value === "string" ? value : JSON.stringify(value)
  return text.length > 100 ? `${text.slice(0, 97)}…` : text
}

export function compareSnapshots(before: Snapshot, after: Snapshot): ReplayChange[] {
  const changes: ReplayChange[] = []
  const oldNodes = new Map(before.nodes.map((node) => [node.id, node]))
  for (const node of after.nodes) {
    const prior = oldNodes.get(node.id)
    if (!prior) {
      changes.push({ id: node.id, category: "entities", action: "Added", label: node.display_name })
      continue
    }
    oldNodes.delete(node.id)
    const details = [
      prior.display_name === node.display_name ? "" : `${prior.display_name} → ${node.display_name}`,
      same(prior.groups, node.groups) ? "" : `Groups: ${valueText(prior.groups)} → ${valueText(node.groups)}`,
      prior.is_draft === node.is_draft ? "" : node.is_draft ? "Moved to draft" : "Activated",
    ].filter(Boolean)
    if (details.length) {
      changes.push({ id: node.id, category: "entities", action: "Updated", label: node.display_name, detail: details.join(" · ") })
    }

    const oldValues = before.attributes[node.id] ?? {}
    const newValues = after.attributes[node.id] ?? {}
    for (const key of new Set([...Object.keys(oldValues), ...Object.keys(newValues)])) {
      if (!same(oldValues[key], newValues[key])) {
        changes.push({
          id: node.id, category: "attributes", action: "Updated", label: node.display_name,
          detail: `${key.replaceAll("_", " ")}: ${valueText(oldValues[key])} → ${valueText(newValues[key])}`,
        })
      }
    }
  }
  for (const node of oldNodes.values()) {
    changes.push({ id: node.id, category: "entities", action: "Removed", label: node.display_name })
  }

  const oldEdges = new Map(before.edges.map((edge) => [edge.id, edge]))
  const names = new Map([...before.nodes, ...after.nodes].map((node) => [node.id, node.display_name]))
  const edgeLabel = (edge: Snapshot["edges"][number]) =>
    `${names.get(edge.source_id)} → ${edge.label} → ${names.get(edge.target_id)}`
  for (const edge of after.edges) {
    const prior = oldEdges.get(edge.id)
    if (!same(prior, edge)) {
      changes.push({ id: edge.id, category: "relationships", action: prior ? "Updated" : "Added", label: edgeLabel(edge), medpicc: !!edge.stakeholder_role })
    }
    oldEdges.delete(edge.id)
  }
  for (const edge of oldEdges.values()) {
    changes.push({ id: edge.id, category: "relationships", action: "Removed", label: edgeLabel(edge), medpicc: !!edge.stakeholder_role })
  }
  return changes
}

export function summarizeChanges(changes: ReplayChange[]): string[] {
  const sentences: string[] = []
  const groups = [
    ["entities", "Added", "New entities"],
    ["entities", "Removed", "Entities removed from view"],
    ["entities", "Updated", "Entity updates"],
    ["relationships", "Added", "New relationships"],
    ["relationships", "Removed", "Relationships removed from view"],
    ["relationships", "Updated", "Relationship updates"],
    ["attributes", "Updated", "Attribute and MEDPICC updates"],
  ] as const
  for (const [category, action, label] of groups) {
    const matching = changes.filter((change) => change.category === category && change.action === action)
    if (!matching.length) continue
    const highlights = matching.slice(0, 3).map((change) => change.detail
      ? `${change.label} (${change.detail})` : change.label)
    if (matching.length > highlights.length) highlights.push(`${matching.length - highlights.length} more`)
    sentences.push(`${label} — ${list.format(highlights)}.`)
  }
  return sentences
}

export function endOfPreviousDay(day: string): string {
  const previousDay = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().split("T")[0]
  return `${previousDay}T23:59:59.999999Z`
}
