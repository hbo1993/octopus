import type { components } from "@/api/schema"

export type Snapshot = components["schemas"]["ReplaySnapshot"]
export type ReplayCategory = "entities" | "relationships" | "attributes"
type ValueEdit = { field: string; before: string; after: string }
type Relationship = { source: string; target: string; name: string }
export type ReplayChange = {
  id: string
  category: ReplayCategory
  action: "Added" | "Updated" | "Removed"
  label: string
  values?: ValueEdit[]
  relationship?: Relationship
  medpicc?: boolean
}

export const emptySnapshot: Snapshot = { nodes: [], edges: [], attributes: {}, truncated: false }

const list = new Intl.ListFormat("en", { style: "long", type: "conjunction" })
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function valueText(value: unknown): string {
  if (value == null || value === "" || (Array.isArray(value) && !value.length)) return "empty"
  const text = Array.isArray(value) && value.every((entry) => typeof entry === "string")
    ? list.format(value) : typeof value === "string" ? value : JSON.stringify(value)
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
    const values: ValueEdit[] = []
    if (prior.display_name !== node.display_name) {
      values.push({ field: "Name", before: prior.display_name, after: node.display_name })
    }
    if (!same(prior.groups ?? [], node.groups ?? [])) {
      values.push({ field: "Groups", before: valueText(prior.groups), after: valueText(node.groups) })
    }
    if (prior.is_draft !== node.is_draft) {
      values.push({ field: "Status", before: prior.is_draft ? "Draft" : "Active", after: node.is_draft ? "Draft" : "Active" })
    }
    if (values.length) {
      changes.push({ id: node.id, category: "entities", action: "Updated", label: node.display_name, values })
    }

    const oldValues = before.attributes[node.id] ?? {}
    const newValues = after.attributes[node.id] ?? {}
    const attributes: ValueEdit[] = []
    for (const key of new Set([...Object.keys(oldValues), ...Object.keys(newValues)])) {
      if (!same(oldValues[key], newValues[key])) {
        attributes.push({
          field: key.replaceAll("_", " "),
          before: valueText(oldValues[key]),
          after: valueText(newValues[key]),
        })
      }
    }
    if (attributes.length) {
      changes.push({ id: node.id, category: "attributes", action: "Updated", label: node.display_name, values: attributes })
    }
  }
  for (const node of oldNodes.values()) {
    changes.push({ id: node.id, category: "entities", action: "Removed", label: node.display_name })
  }

  const oldEdges = new Map(before.edges.map((edge) => [edge.id, edge]))
  const names = new Map([...before.nodes, ...after.nodes].map((node) => [node.id, node.display_name]))
  function relationshipOf(edge: Snapshot["edges"][number]): Relationship {
    return { source: names.get(edge.source_id) ?? edge.source_id, target: names.get(edge.target_id) ?? edge.target_id, name: edge.label }
  }
  const edgeLabel = ({ source, target, name }: Relationship) => `${source} → ${name} → ${target}`
  for (const edge of after.edges) {
    const prior = oldEdges.get(edge.id)
    const relationship = relationshipOf(edge)
    if (!same(prior, edge)) {
      const values: ValueEdit[] = []
      if (prior) {
        const previous = edgeLabel(relationshipOf(prior))
        const next = edgeLabel(relationship)
        if (previous !== next) values.push({ field: "Relationship", before: previous, after: next })
        if (prior.inverse_label !== edge.inverse_label) values.push({ field: "Inverse label", before: prior.inverse_label, after: edge.inverse_label })
        if (prior.is_symmetric !== edge.is_symmetric) values.push({ field: "Direction", before: prior.is_symmetric ? "Both ways" : "One way", after: edge.is_symmetric ? "Both ways" : "One way" })
      }
      changes.push({
        id: edge.id, category: "relationships", action: prior ? "Updated" : "Added",
        label: edgeLabel(relationship), values, relationship, medpicc: !!edge.stakeholder_role,
      })
    }
    oldEdges.delete(edge.id)
  }
  for (const edge of oldEdges.values()) {
    const relationship = relationshipOf(edge)
    changes.push({
      id: edge.id, category: "relationships", action: "Removed", label: edgeLabel(relationship),
      relationship, medpicc: !!edge.stakeholder_role,
    })
  }
  return changes
}

export function summarizeChanges(changes: ReplayChange[]): string {
  const sentences: string[] = []
  for (const action of ["Added", "Removed"] as const) {
    const entities = changes.filter((change) => change.category === "entities" && change.action === action)
    const names = entities.slice(0, 3).map(({ label }) => label)
    if (entities.length > names.length) names.push(`${entities.length - names.length} more entities`)
    if (names.length) sentences.push(`${list.format(names)} ${action === "Added" ? "appeared in" : "dropped out of"} the graph.`)
  }
  const relationships = changes.filter((change) => change.relationship && change.action !== "Updated")
  for (const { action, relationship } of relationships.slice(0, 3)) {
    if (!relationship) continue
    const verb = action === "Added" ? "appeared" : "was removed from view"
    sentences.push(`The “${relationship.name}” link from ${relationship.source} to ${relationship.target} ${verb}.`)
  }
  if (relationships.length > 3) sentences.push(`There were ${relationships.length - 3} more relationship changes.`)

  const updates = changes.filter((change) => change.action === "Updated")
  for (const { label, relationship, values } of updates.slice(0, 3)) {
    const subject = relationship ? `the “${relationship.name}” link from ${relationship.source} to ${relationship.target}` : label
    const highlights = (values ?? []).slice(0, 3).map(({ field, before, after }) =>
      `the ${field.toLowerCase()} changed from “${before}” to “${after}”`)
    if (highlights.length) sentences.push(`For ${subject}, ${list.format(highlights)}.`)
    else sentences.push(`The recorded details for ${subject} changed.`)
    if (values && values.length > 3) sentences.push(`${values.length - 3} other fields changed for ${subject}.`)
  }
  if (updates.length > 3) sentences.push(`There were ${updates.length - 3} more updates.`)
  return sentences.join(" ")
}

export function endOfPreviousDay(day: string): string {
  const previousDay = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().split("T")[0]
  return `${previousDay}T23:59:59.999999Z`
}
