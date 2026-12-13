import type { components } from "@/api/schema"

import { compareSnapshots, endOfPreviousDay, summarizeChanges } from "./replayChanges"

type Snapshot = components["schemas"]["ReplaySnapshot"]
type Step = components["schemas"]["ReplayStep"]

const project = { id: "demo-project", key: "project", label: "Project", color: "#2563eb" }
const person = { id: "demo-person", key: "person", label: "Person", color: "#0f766e" }
const opportunity = { id: "demo-opportunity", key: "opportunity", label: "Opportunity", color: "#B8860B" }

const nodeDefaults = {
  is_draft: false, depth: 0, expandable: false, neighbour_count: 0, cross_group_neighbour_count: 0,
}
const nodes: Snapshot["nodes"] = [
  { id: "atlas", display_name: "Project Atlas", type: project, ...nodeDefaults },
  { id: "maya", display_name: "Maya Chen", type: person, ...nodeDefaults },
  { id: "samir", display_name: "Samir Haddad", type: person, ...nodeDefaults },
  { id: "pilot", display_name: "Atlas pilot", type: opportunity, ...nodeDefaults },
  { id: "lena", display_name: "Lena Ortiz", type: person, ...nodeDefaults },
]

const leads = {
  id: "leads", source_id: "maya", target_id: "atlas", type_key: "leads",
  label: "leads", inverse_label: "is led by", is_symmetric: false,
}
const contributes = {
  id: "contributes", source_id: "samir", target_id: "atlas", type_key: "contributes",
  label: "contributes to", inverse_label: "has contributor", is_symmetric: false,
}
const coordinates = {
  id: "coordinates", source_id: "samir", target_id: "maya", type_key: "coordinates",
  label: "coordinates with", inverse_label: "coordinates with", is_symmetric: true,
}
const champions = {
  id: "champions", source_id: "pilot", target_id: "maya", type_key: "medpicc:champion",
  label: "has champion", inverse_label: "champions", is_symmetric: false,
}
const sponsors = {
  id: "sponsors", source_id: "lena", target_id: "pilot", type_key: "sponsors",
  label: "sponsors", inverse_label: "is sponsored by", is_symmetric: false,
}

const frames = [
  { at: "2026-04-06T09:00:00Z", count: 1, edges: [], nodeEvents: 1, edgeEvents: 0, otherEvents: 0 },
  { at: "2026-04-07T10:00:00Z", count: 2, edges: [leads], nodeEvents: 1, edgeEvents: 1, otherEvents: 0 },
  { at: "2026-04-08T09:00:00Z", count: 3, edges: [leads, contributes, coordinates], nodeEvents: 1, edgeEvents: 2, otherEvents: 0 },
  { at: "2026-04-08T15:00:00Z", count: 4, edges: [leads, contributes, champions], nodeEvents: 1, edgeEvents: 2, otherEvents: 0 },
  { at: "2026-04-10T11:00:00Z", count: 5, edges: [leads, contributes, champions, sponsors], nodeEvents: 1, edgeEvents: 1, otherEvents: 0 },
  { at: "2026-04-13T09:00:00Z", count: 5, edges: [leads, contributes, champions, sponsors], nodeEvents: 0, edgeEvents: 0, otherEvents: 1, stage: "Approved" },
  { at: "2026-04-14T16:00:00Z", count: 5, edges: [leads, champions, sponsors], nodeEvents: 0, edgeEvents: 1, otherEvents: 0, stage: "Approved" },
]

export const replayDemoSteps: Step[] = frames.map((frame) => {
  const day = frame.at.slice(0, 10)
  const dayFrames = frames.filter((other) => other.at.startsWith(day))
  return {
    at: frame.at,
    day,
    changes: frame.nodeEvents + frame.edgeEvents + frame.otherEvents,
    daily_nodes: dayFrames.reduce((sum, other) => sum + other.nodeEvents, 0),
    daily_relationships: dayFrames.reduce((sum, other) => sum + other.edgeEvents, 0),
    daily_other: dayFrames.reduce((sum, other) => sum + other.otherEvents, 0),
  }
})

export function replayDemoSnapshot(at: string): Snapshot {
  const frame = frames.findLast((candidate) => Date.parse(candidate.at) <= Date.parse(at))
  return {
    nodes: nodes.slice(0, frame?.count ?? 0),
    edges: frame?.edges ?? [],
    attributes: frame && frame.count >= 4 ? { pilot: { Stage: frame.stage ?? "Discovery" } } : {},
    truncated: false,
  }
}


export function replayDemoRecap(day: string): components["schemas"]["ChatTimeline"] {
  const moments = replayDemoSteps.filter((step) => step.day === day)
  let priorAt = endOfPreviousDay(day)
  let before = replayDemoSnapshot(priorAt)
  const steps = moments.flatMap(({ at }) => {
    const after = replayDemoSnapshot(at)
    const changes = compareSnapshots(before, after).map((change) => ({
      change, at, viewAt: change.action === "Removed" ? priorAt : at,
    }))
    before = after
    priorAt = at
    return changes
  })
  const action = { Added: "added", Updated: "updated", Removed: "removed" } as const
  const added = new Set<string>()
  let hasTemporary = false
  for (const { change } of steps) {
    if (change.action === "Added") added.add(change.id)
    if (change.action === "Removed" && added.has(change.id)) hasTemporary = true
  }
  const recap = summarizeChanges(steps.map(({ change }) => change))
  return {
    kind: "timeline",
    truncated: false,
    title: `Changes on ${day}`,
    message: hasTemporary ? `A temporary relationship appeared and was removed the same day. ${recap}` :
      recap || "I found no visible graph changes on that day.",
    changes: steps.map(({ change, at, viewAt }) => ({
      at,
      view_at: viewAt,
      id: change.id,
      kind: change.category === "relationships" ? "relationship" : "node",
      action: action[change.action],
      label: change.label,
      detail: change.values?.map(({ field, before, after }) => `${field} changed from ${before} to ${after}.`).join(" "),
    })),
  }
}
