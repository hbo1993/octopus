import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { associationEdgeData, nodeData } from "@/graph/cytoscape/elements"

import type { NeighbourhoodEdge, NeighbourhoodNode } from "./api"
import { FiltersPanel as GraphLegend } from "./GraphLegend"
import { describeNode, eventGroups, filterView, hiddenByType, toCanvasElements, toggleNodeType, withEventDefault, type GraphFilters, type GraphView } from "./view"

const EVENT_TYPE = "71717171-7171-4171-8171-717171717171"
const PERSON_TYPE = "72727272-7272-4272-8272-727272727272"
const CALL = "73737373-7373-4373-8373-737373737373"
const MEETING = "74747474-7474-4474-8474-747474747474"
const channels = new Map([
  [CALL, { name: "Call", icon_key: "phone" }],
  [MEETING, { name: "Meeting", icon_key: "users" }],
])

function node(id: string, typeId: string, extra: Partial<NeighbourhoodNode> = {}): NeighbourhoodNode {
  return {
    id, display_name: `Synthetic ${id}`, depth: 1, expandable: false, is_draft: false,
    neighbour_count: 0, cross_group_neighbour_count: 0,
    type: { id: typeId, key: typeId === EVENT_TYPE ? "event" : "person", label: typeId === EVENT_TYPE ? "Event" : "Person", color: null },
    ...extra,
  }
}
const link = (id: string, source: string, target: string): NeighbourhoodEdge => ({
  id, type_key: "attended", source_id: source, target_id: target, label: "attended", inverse_label: "attended by", is_symmetric: false,
})
function viewOf(nodes: NeighbourhoodNode[], edges: NeighbourhoodEdge[]): GraphView {
  return { nodes: new Map(nodes.map((n) => [n.id, n])), edges: new Map(edges.map((e) => [e.id, e])), capped: false, total: nodes.length }
}

const people = ["p1", "p2", "p3"].map((id) => node(id, PERSON_TYPE))
const call = node("call", EVENT_TYPE, { event_channel_id: CALL, event_status: "confirmed", starts_on: "2026-03-03", display_name: "Kickoff" })
const meeting = node("meeting", EVENT_TYPE, { event_channel_id: MEETING, event_status: "planned", starts_on: "2026-04-01", display_name: "Steering" })
const plain = node("plain", EVENT_TYPE, { event_status: "confirmed", starts_on: "2026-02-01" })
const full = viewOf([...people, call, meeting, plain], [
  link("c1", "p1", "call"), link("c2", "call", "p2"),
  link("m1", "p1", "meeting"), link("m2", "p2", "meeting"), link("m3", "p3", "meeting"),
  link("x1", "p1", "plain"),
])
const empty: GraphFilters = { nodeTypes: new Set(), relationshipTypes: new Set() }

describe("channel events on the graph", () => {
  it("by default shows events with a channel and hides the others", () => {
    const shown = filterView(full, withEventDefault(empty, [EVENT_TYPE]))
    expect([...shown.nodes.keys()].sort()).toEqual(["call", "meeting", "p1", "p2", "p3"])
    expect(shown.edges.has("x1")).toBe(false)
  })

  it("the Event toggle shows every event from the default, then hides them all", () => {
    const defaulted = withEventDefault(empty, [EVENT_TYPE])
    const all = toggleNodeType(defaulted, EVENT_TYPE)
    expect(filterView(full, all).nodes.has("plain")).toBe(true)
    const none = toggleNodeType(all, EVENT_TYPE)
    const shown = filterView(full, none)
    expect(["call", "meeting", "plain"].some((id) => shown.nodes.has(id))).toBe(false)
  })

  it("draws an event with two participants like an association: one line with ○ and the channel icon", () => {
    const { nodes, edges } = toCanvasElements(full, new Map(), { channels })
    const callNode = nodes.find((n) => n.id === "call")!
    expect(callNode).toMatchObject({ iconKey: "phone", association: { sourceId: "p1", targetId: "p2", title: "Call · Kickoff · 3 Mar 2026" } })
    expect(edges.map((e) => e.id)).not.toContain("c1")
    const data = associationEdgeData(callNode as typeof callNode & { association: NonNullable<typeof callNode.association> })
    expect(data).toMatchObject({ association: true, badgeIcon: expect.stringContaining("phone") })
  })

  it("draws a channel event with three participants as a hub with the channel icon and dotted links while planned", () => {
    const { nodes, edges } = toCanvasElements(full, new Map(), { channels })
    const hub = nodes.find((n) => n.id === "meeting")!
    expect(hub.association).toBeUndefined()
    expect(hub).toMatchObject({ hub: true, iconKey: "users", secondaryLabel: "Meeting · 1 Apr 2026" })
    expect(nodeData(hub)).toMatchObject({ hub: true, icon: "users" })
    expect(edges.filter((e) => e.id.startsWith("m")).every((e) => e.planned)).toBe(true)
    expect(describeNode(full, "meeting", false, channels)).toMatch(/^Meeting · Steering · 1 Apr 2026, Event/)
  })

  it("shows an event as a smaller node with its subject when collapsing is off, and as its icon when it is the focus", () => {
    const expanded = toCanvasElements(full, new Map(), { channels, collapseAssociations: false }).nodes.find((n) => n.id === "call")
    expect(expanded?.eventNode).toBe(true)
    expect(expanded?.hub).toBeUndefined()
    expect(expanded?.association).toBeUndefined()
    expect(toCanvasElements(full, new Map(), { channels, focusId: "call" }).nodes.find((n) => n.id === "call")?.hub).toBe(true)
  })
})

describe("GraphLegend Event toggle", () => {
  it("one Event menu chooses all, with a channel, important only or no events", async () => {
    const onChange = vi.fn()
    const filters = withEventDefault(empty, [EVENT_TYPE])
    render(<GraphLegend nodes={[call.type, people[0]!.type]} relationships={[]} icons={new Map()} filters={filters}
      onChange={onChange} eventTypeIds={new Set([EVENT_TYPE])} />)
    const open = async () => userEvent.click(screen.getByRole("button", { name: "Events: with a channel" }))
    await open()
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "All events" }))
    const all = onChange.mock.calls[0]![0] as GraphFilters
    expect(all.nodeTypes.has(EVENT_TYPE)).toBe(false)
    expect(all.channelEvents?.has(EVENT_TYPE)).toBe(false)
    expect(all.importantEventsOnly).toBe(false)
    await open()
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Important only" }))
    expect((onChange.mock.calls[1]![0] as GraphFilters).importantEventsOnly).toBe(true)
    await open()
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "No events" }))
    const none = onChange.mock.calls[2]![0] as GraphFilters
    expect(none.nodeTypes.has(EVENT_TYPE)).toBe(true)
    expect(none.channelEvents?.has(EVENT_TYPE)).toBe(false)
    expect(none.importantEventsOnly).toBe(false)
  })
})

describe("Important events only", () => {
  const type = { id: "t-event", key: "event", label: "Event" }
  const base = { nodeTypes: new Set<string>(), relationshipTypes: new Set<string>() }
  it("hides every event that is not important, whatever its channel or type toggle", () => {
    const filters = { ...base, importantEventsOnly: true }
    expect(hiddenByType(filters, { type, event_status: "confirmed", is_important: false, event_channel_id: "c" })).toBe(true)
    expect(hiddenByType(filters, { type, event_status: "planned", is_important: true, event_channel_id: null })).toBe(false)
    const typeHidden = { ...filters, nodeTypes: new Set(["t-event"]) }
    expect(hiddenByType(typeHidden, { type, event_status: "confirmed", is_important: true, event_channel_id: null })).toBe(false)
  })
  it("leaves other records alone", () => {
    const person = { id: "t-person", key: "person", label: "Person" }
    expect(hiddenByType({ ...base, importantEventsOnly: true }, { type: person, event_status: null, is_important: false, event_channel_id: null })).toBe(false)
  })
})

describe("Event links", () => {
  it("are marked so their label never shows", () => {
    const { edges } = toCanvasElements(full, new Map(), { channels, collapseAssociations: false })
    expect(edges.find((e) => e.id === "c1")?.eventLink).toBe(true)
  })
})

describe("Merge events", () => {
  const call2 = node("call2", EVENT_TYPE, { event_channel_id: CALL, event_status: "confirmed", starts_on: "2026-05-10", display_name: "Follow-up" })
  const call3 = node("call3", EVENT_TYPE, { event_channel_id: CALL, event_status: "confirmed", starts_on: "2026-01-15", display_name: "Intro" })
  const meet2 = node("meet2", EVENT_TYPE, { event_channel_id: MEETING, event_status: "confirmed", starts_on: "2026-06-01", display_name: "Review" })
  const many = viewOf([...people, call, call2, call3, meet2], [
    link("c1", "p1", "call"), link("c2", "call", "p2"),
    link("d1", "p2", "call2"), link("d2", "call2", "p1"),
    link("e1", "p1", "call3"), link("e2", "call3", "p2"),
    link("f1", "p1", "meet2"), link("f2", "meet2", "p2"),
  ])

  it("groups events between the same people with the same channel, latest first", () => {
    expect([...eventGroups(many).entries()]).toEqual([["call2", ["call2", "call", "call3"]]])
  })

  it("draws one marker with the count, and keeps events with another channel apart", () => {
    const { nodes, edges } = toCanvasElements(many, new Map(), { channels, mergeEvents: true })
    const ids = nodes.map((n) => n.id)
    expect(ids).toContain("call2")
    expect(ids).not.toContain("call")
    expect(ids).not.toContain("call3")
    expect(ids).toContain("meet2")
    expect(nodes.find((n) => n.id === "call2")).toMatchObject({ mergedCount: 3, association: { sourceId: "p2", targetId: "p1" } })
    expect(edges.map((e) => e.id).filter((id) => /^[ce]\d$/.test(id))).toEqual([])
  })

  it("shows each event on its own when merging is off", () => {
    const ids = toCanvasElements(many, new Map(), { channels }).nodes.map((n) => n.id)
    expect(ids).toEqual(expect.arrayContaining(["call", "call2", "call3"]))
  })
})
