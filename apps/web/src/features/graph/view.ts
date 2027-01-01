import type { PropertyDef } from "@/api/types"
import { formatDateValue } from "@/features/entities/dates"
import { propertyText } from "@/features/entities/propertyText"
import { isDefaultAppearance, nodeGeometry, type NodeAppearance } from "@/graph/appearance"
import { OPPORTUNITY_COLOR, OPPORTUNITY_ICON, OPPORTUNITY_KEY } from "@/features/opportunities/style"
import type { GraphElements } from "@/graph/GraphCanvas"
import { seedFromString } from "@/graph/seed"
import { isKnownIcon } from "@/lib/iconLabels"

import { NODE_LIMIT, type Neighbourhood, type NeighbourhoodEdge, type NeighbourhoodNode } from "./api"
import { POWER_INTEREST, powerInterestBadgeUrl, powerInterestLabel } from "./powerInterest"

/** Centred layout: manage closely innermost, then keep satisfied, keep informed, monitor (POWER_INTEREST order). */
const POWER_INTEREST_RANK = new Map(POWER_INTEREST.map((entry, index) => [entry.key, index]))

const relationshipPalette = [
  "#2563eb", "#bb4141", "#168068", "#a35715", "#8351ba",
  "#087e9e", "#ae3f81", "#587a26", "#5a5cb2", "#a24927",
]

export function relationshipColorFor(types: readonly { key: string; color: string | null }[]) {
  const sorted = [...types].sort((a, b) => a.key.localeCompare(b.key))
  const byKey = new Map(sorted.map((type, index) => [
    type.key, type.color ?? relationshipPalette[index % relationshipPalette.length],
  ]))
  byKey.set("medpicc:champion", "#0F766E")
  byKey.set("medpicc:economic_buyer", "#B45309")
  return (key: string) => byKey.get(key) ?? relationshipPalette[seedFromString(key) % relationshipPalette.length]
}

export interface GraphView {
  nodes: Map<string, NeighbourhoodNode>
  edges: Map<string, NeighbourhoodEdge>
  /** True when merging hit the visible-node cap. */
  capped: boolean
  /** Distinct nodes offered by all parts before the cap. */
  total: number
}

export interface GraphFilters {
  nodeTypes: ReadonlySet<string>
  relationshipTypes: ReadonlySet<string>
  /**
   * Event types hidden through `nodeTypes` whose events WITH a channel still show: the view's default for
   * events (channel events visible, the rest hidden). Toggling the type in the legend drops it from here, so
   * the type then shows or hides all its events.
   */
  channelEvents?: ReadonlySet<string>
  /** Events: show only those marked important (every other event hidden, whatever its type's toggle). */
  importantEventsOnly?: boolean
  /**
   * Hidden group values: `groupFilterKey("group", value)` for a group value (e.g. a company) and
   * `groupFilterKey("power", key)` for a power / interest value. A record with any hidden value is hidden.
   */
  hiddenGroups?: ReadonlySet<string>
  /** Hide records with no relationship shown in the view (on by default; `keep` ids always stay). */
  hideUnlinked?: boolean
}

/** The key a group value has in `GraphFilters.hiddenGroups` (group names compare case-insensitively). */
export function groupFilterKey(kind: "group" | "power", value: string): string {
  return kind === "group" ? `group:${value.toLowerCase()}` : `power:${value}`
}

/** True when the group filter hides this record. */
export function hiddenByGroup(filters: GraphFilters, node: Pick<NeighbourhoodNode, "groups" | "power_interest">): boolean {
  const hidden = filters.hiddenGroups
  if (!hidden?.size) return false
  if (node.power_interest && hidden.has(groupFilterKey("power", node.power_interest))) return true
  return (node.groups ?? []).some((g) => hidden.has(groupFilterKey("group", g)))
}

/** Channel fields the graph needs to draw an event (a subset of EventChannelOut). */
export interface ChannelRef {
  name: string
  icon_key: string
}

/** The view default: every event type hidden, except the events that have a channel. */
export function withEventDefault(filters: GraphFilters, eventTypeIds: readonly string[]): GraphFilters {
  if (!eventTypeIds.length) return filters
  return {
    ...filters,
    nodeTypes: new Set([...filters.nodeTypes, ...eventTypeIds]),
    channelEvents: new Set([...(filters.channelEvents ?? []), ...eventTypeIds]),
  }
}

/** True when the type filter hides this node (a channel event of a defaulted event type stays). */
export function hiddenByType(
  filters: GraphFilters,
  node: Pick<NeighbourhoodNode, "type" | "event_channel_id" | "event_status" | "is_important">,
): boolean {
  // event_status is set only on events.
  if (filters.importantEventsOnly && node.event_status) return !node.is_important
  if (!filters.nodeTypes.has(node.type.id)) return false
  return !(node.event_channel_id && filters.channelEvents?.has(node.type.id))
}

/** What the legend's Event menu shows: every event, those with a channel (the default), important ones, or none. */
export type EventShowMode = "all" | "channel" | "important" | "none"

export function eventShowMode(filters: GraphFilters, typeId: string): EventShowMode {
  if (filters.importantEventsOnly) return "important"
  if (!filters.nodeTypes.has(typeId)) return "all"
  return filters.channelEvents?.has(typeId) ? "channel" : "none"
}

export function setEventShowMode(filters: GraphFilters, typeIds: readonly string[], mode: EventShowMode): GraphFilters {
  const nodeTypes = new Set(filters.nodeTypes)
  const channelEvents = new Set(filters.channelEvents ?? [])
  for (const id of typeIds) {
    if (mode === "all") nodeTypes.delete(id)
    else nodeTypes.add(id)
    if (mode === "channel") channelEvents.add(id)
    else channelEvents.delete(id)
  }
  return { ...filters, nodeTypes, channelEvents, importantEventsOnly: mode === "important" }
}

/** The legend's type toggle: the type shows or hides whole, ending the channel-events default for it. */
export function toggleNodeType(filters: GraphFilters, typeId: string): GraphFilters {
  const channelEvents = new Set(filters.channelEvents ?? [])
  const defaulted = channelEvents.delete(typeId)
  // From the default (hidden, channel events shown) one click shows every event of the type.
  const nodeTypes = defaulted ? new Set([...filters.nodeTypes].filter((id) => id !== typeId)) : toggleSet(filters.nodeTypes, typeId)
  return { ...filters, nodeTypes, channelEvents }
}

export function toggleSet(values: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(values)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}

export function filterView(
  view: GraphView,
  filters: GraphFilters,
  visibility?: { hidden: ReadonlySet<string>; allowed: ReadonlySet<string> | null },
  keep?: ReadonlySet<string>,
): GraphView {
  if (!filters.nodeTypes.size && !filters.relationshipTypes.size && !filters.hiddenGroups?.size && !filters.hideUnlinked && !visibility?.hidden.size && !visibility?.allowed) return view
  const nodes = new Map([...view.nodes].filter(([id, node]) =>
    !hiddenByType(filters, node) && !hiddenByGroup(filters, node) && !visibility?.hidden.has(id) && (!visibility?.allowed || visibility.allowed.has(id)),
  ))
  const edges = new Map([...view.edges].filter(([, edge]) =>
    nodes.has(edge.source_id) && nodes.has(edge.target_id) && !filters.relationshipTypes.has(edge.type_key),
  ))
  if (filters.hideUnlinked) {
    const linked = new Set<string>()
    for (const edge of edges.values()) linked.add(edge.source_id).add(edge.target_id)
    for (const id of [...nodes.keys()]) if (!linked.has(id) && !keep?.has(id)) nodes.delete(id)
  }
  // A collapsed association represents its participant edges. Show the node itself
  // if a filter removes one of those edges so the hidden relationship stays hidden.
  for (const [id, node] of nodes) {
    if (node.collapse?.edge_ids.some((edgeId) => view.edges.has(edgeId) && !edges.has(edgeId))) {
      nodes.set(id, { ...node, collapse: null })
    }
  }
  return { ...view, nodes, edges }
}

/**
 * One server neighbourhood merged into the view. "all": every node (focus, expansions).
 * "self": only the part's focus node — used to keep an entity that was connected from the
 * graph in view without pulling in its other neighbours.
 */
export interface ViewPart {
  data: Neighbourhood | undefined
  mode: "all" | "self"
}

/** Optimistic additions shown until the server data has been refetched. */
export interface ViewExtras {
  nodes: NeighbourhoodNode[]
  edges: NeighbourhoodEdge[]
}

export interface MergeOptions {
  cap?: number
  /**
   * Server edge set among the view's nodes (GET /graph/edges). When given it replaces the parts'
   * own edges, so links between nodes from different parts are shown; extras are still added.
   */
  edges?: NeighbourhoodEdge[]
}

/** Union of the parts and optimistic extras; existing nodes keep their first-seen order. */
export function mergeView(parts: ViewPart[], extras: ViewExtras = { nodes: [], edges: [] }, options: MergeOptions = {}): GraphView {
  const cap = options.cap ?? NODE_LIMIT
  const nodes = new Map<string, NeighbourhoodNode>()
  const edges = new Map<string, NeighbourhoodEdge>()
  const offered = new Set<string>()
  let capped = false
  const offer = (n: NeighbourhoodNode) => {
    offered.add(n.id)
    if (nodes.has(n.id)) return
    if (nodes.size >= cap) {
      capped = true
      return
    }
    nodes.set(n.id, n)
  }
  for (const { data, mode } of parts) {
    if (!data) continue
    for (const n of data.nodes) if (mode === "all" || n.id === data.focus_id) offer(n)
  }
  for (const n of extras.nodes) offer(n)
  const base = options.edges ?? parts.flatMap((p) => p.data?.edges ?? [])
  for (const e of [...base, ...extras.edges]) {
    if (nodes.has(e.source_id) && nodes.has(e.target_id) && !edges.has(e.id)) edges.set(e.id, e)
  }
  return { nodes, edges, capped, total: offered.size }
}

/** The team look: the node itself is the Unit8 mark, two white dots on a black disc (public/graph-badges/team.svg). */
export const TEAM_COLOR = "#000000"
/** Kept so the node carries an icon; the canvas draws the Unit8 dots in its place (TEAM_MARK_URL in elements.ts). */
export const TEAM_ICON = "user-cog"
/** The full mark, for the legend. */
export const TEAM_BADGE_URL = `${import.meta.env.BASE_URL}graph-badges/team.svg`

export interface CanvasOptions {
  relationshipColor?: (typeKey: string) => string
  secondaryProperties?: ReadonlyMap<string, PropertyDef>
  /** Draw associations with a server collapse reference as one edge (default true). */
  collapseAssociations?: boolean
  /** The view's focus node: never collapsed, so the focus always stays a visible node. */
  focusId?: string
  /** Keep cited nodes and relationship endpoints visible in their original form. */
  keepVisible?: ReadonlySet<string>
  /** Draw power / interest badges over node icons (a view preference; default false). */
  powerInterest?: boolean
  /** Event channels by id: channel events draw with the channel icon, as an edge (2 participants) or a hub. */
  channels?: ReadonlyMap<string, ChannelRef>
  /** Merge events between the same records with the same channel into one marker with a count. */
  mergeEvents?: boolean
  /** Each node type's configured appearance (shape, size, border, fill, labels), by type id. */
  appearance?: ReadonlyMap<string, NodeAppearance>
  /** The team's own people (see teamMember.ts): drawn in the team look. */
  teamIds?: ReadonlySet<string>
  /** Values (lower case) of the group category the default layout clusters by, e.g. Company. */
  layoutGroups?: ReadonlySet<string>
}

function layoutGroupOf(n: NeighbourhoodNode, values: ReadonlySet<string> | undefined): { layoutGroup?: string } {
  const group = values ? n.groups?.find((g) => values.has(g.toLowerCase())) : undefined
  return group ? { layoutGroup: group.toLowerCase() } : {}
}

/**
 * Events that merge into one marker: same channel (or both none) and the same records linked in view.
 * Returns the latest event's id → every id of its group, latest first (by date, then name). Groups of one
 * are left out, as are the focus and kept-visible events (they stay on their own).
 */
export function eventGroups(view: GraphView, options: { focusId?: string; keepVisible?: ReadonlySet<string> } = {}): Map<string, string[]> {
  const byKey = new Map<string, NeighbourhoodNode[]>()
  for (const n of view.nodes.values()) {
    if (!n.event_status || n.id === options.focusId || options.keepVisible?.has(n.id)) continue
    const partners = new Set<string>()
    for (const e of view.edges.values()) {
      if (e.source_id === n.id && e.target_id !== n.id) partners.add(e.target_id)
      else if (e.target_id === n.id && e.source_id !== n.id) partners.add(e.source_id)
    }
    if (!partners.size) continue
    const key = `${n.event_channel_id ?? "-"}|${[...partners].sort().join(",")}`
    byKey.set(key, [...(byKey.get(key) ?? []), n])
  }
  const out = new Map<string, string[]>()
  for (const group of byKey.values()) {
    if (group.length < 2) continue
    group.sort((a, b) => (b.starts_on ?? "").localeCompare(a.starts_on ?? "") || a.display_name.localeCompare(b.display_name))
    out.set(group[0]!.id, group.map((n) => n.id))
  }
  return out
}

/** The view without the events merged into another one (and their links). */
function withoutMerged(view: GraphView, groups: ReadonlyMap<string, string[]>): GraphView {
  const merged = new Set([...groups.values()].flatMap((ids) => ids.slice(1)))
  if (!merged.size) return view
  return {
    ...view,
    nodes: new Map([...view.nodes].filter(([id]) => !merged.has(id))),
    edges: new Map([...view.edges].filter(([, e]) => !merged.has(e.source_id) && !merged.has(e.target_id))),
  }
}

/** "Call · Kickoff · 3 Mar 2026": a channel event's hover text and accessible name. */
export function channelEventTitle(node: NeighbourhoodNode, channel: ChannelRef): string {
  return [channel.name, node.display_name, ...(node.starts_on ? [formatDateValue(node.starts_on, "day")] : [])].join(" · ")
}


/**
 * Association nodes drawn collapsed (plan M1.4 decision 10): the server's `collapse` reference is
 * used only when both participants are in view and the node has no other relationship in view
 * (collapsing would hide it), and never for the focus node. Returns node id → collapse reference.
 */
export function collapsible(view: GraphView, focusId?: string): Map<string, NonNullable<NeighbourhoodNode["collapse"]>> {
  const out = new Map<string, NonNullable<NeighbourhoodNode["collapse"]>>()
  for (const n of view.nodes.values()) {
    if (n.id === focusId) continue
    const c = n.collapse ?? eventCollapse(view, n)
    if (!c || !view.nodes.has(c.source_id) || !view.nodes.has(c.target_id)) continue
    const own = new Set(c.edge_ids)
    const shown = [...view.edges.values()].filter((e) => e.source_id === n.id || e.target_id === n.id)
    if (shown.every((e) => own.has(e.id))) out.set(n.id, c)
  }
  return out
}

/**
 * An event is a dated association: when its links in view join exactly two records (both shown), it can
 * be drawn as one line between them, like an association. event_status is set only on events.
 */
function eventCollapse(view: GraphView, n: NeighbourhoodNode): NonNullable<NeighbourhoodNode["collapse"]> | null {
  if (!isDated(n)) return null
  const links = [...view.edges.values()].filter((e) => e.source_id === n.id || e.target_id === n.id)
  const partners = [...new Set(links.map((e) => (e.source_id === n.id ? e.target_id : e.source_id)))]
  if (partners.length !== 2 || partners.some((id) => id === n.id || !view.nodes.has(id))) return null
  return { source_id: partners[0]!, target_id: partners[1]!, edge_ids: links.map((e) => e.id) }
}

/**
 * Display elements for the canvas. `iconByTypeId`: node type id → ontology icon key (from the node
 * types list; neighbourhood nodes carry no icon). A null or unrecognised icon gives no `iconKey`.
 * Collapsed associations get `CanvasNode.association` and their participant edges are dropped.
 */
export function toCanvasElements(
  view: GraphView,
  iconByTypeId: ReadonlyMap<string, string | null> = new Map(),
  options: CanvasOptions = {},
): GraphElements {
  const groups = options.mergeEvents ? eventGroups(view, { focusId: options.focusId, keepVisible: options.keepVisible }) : new Map<string, string[]>()
  view = withoutMerged(view, groups)
  const collapsed = options.collapseAssociations === false ? new Map<string, NonNullable<NeighbourhoodNode["collapse"]>>() : collapsible(view, options.focusId)
  const keepVisible = options.keepVisible
  if (keepVisible?.size) {
    for (const [id, association] of collapsed) {
      if (keepVisible.has(id) || association.edge_ids.some((edge) => keepVisible.has(edge))) {
        collapsed.delete(id)
      }
    }
  }
  const dropped = new Set([...collapsed.values()].flatMap((c) => c.edge_ids))
  return {
    nodes: [...view.nodes.values()].map((n) => {
      const opportunity = n.type.key === OPPORTUNITY_KEY
      // The type's configured icon and colour; the built-in Opportunity's are only fallbacks.
      const configuredIcon = iconByTypeId.get(n.type.id)
      const icon = configuredIcon ?? (opportunity ? OPPORTUNITY_ICON : undefined)
      const c = collapsed.get(n.id)
      const channel = n.event_channel_id ? options.channels?.get(n.event_channel_id) : undefined
      if (isDated(n)) {
        // An event is a dated association: one line with ○ and its icon between two participants, otherwise
        // a small node showing its icon. Its title and date show on hover or selection.
        // Events show their channel's icon; milestones (and events without a channel) their type's.
        const eventIcon = channel && isKnownIcon(channel.icon_key) ? channel.icon_key : isKnownIcon(icon) ? icon : undefined
        const count = groups.get(n.id)?.length
        const title = [
          ...(count ? [`${count} ${channel ? channel.name.toLowerCase() : "event"}s, latest`] : channel ? [channel.name] : []),
          n.display_name, ...(n.starts_on ? [`${n.milestone_status ? "target " : ""}${formatDateValue(n.starts_on, "day")}`] : []),
          ...(n.milestone_status ? [MILESTONE_STATUS_TEXT[n.milestone_status]] : []),
        ].join(" · ")
        return {
          id: n.id,
          label: n.display_name,
          secondaryLabel: [...(channel ? [channel.name] : []), ...(n.starts_on ? [formatDateValue(n.starts_on, "day")] : [])].join(" · ") || n.type.label,
          typeKey: n.type.key,
          color: n.type.color ?? null,
          isDraft: n.is_draft,
          ...(eventIcon ? { iconKey: eventIcon } : {}),
          ...(count ? { mergedCount: count } : {}),
          // Expanded (Filters → associations not collapsed): a regular, slightly smaller node showing its subject.
          // Collapsed (the default): only its icon in a hexagon, on the line between its two records or, when it
          // links one or several others, on its own; the details show on hover.
          ...(options.collapseAssociations === false ? { eventNode: true } : c ? {
            association: {
              sourceId: c.source_id, targetId: c.target_id, title,
              ...(n.event_status === "planned" ? { planned: true } : {}),
            },
          } : { hub: true }),
        }
      }
      const secondary = n.secondary_display
      const property = secondary && options.secondaryProperties?.get(secondary.property_id)
      const secondaryLabel = property && secondary ? propertyText(property, secondary.value).replace(/\s+/g, " ").trim() : ""
      const look = options.appearance?.get(n.type.id)
      const geometry = look ? nodeGeometry(look) : undefined
      return {
        id: n.id,
        label: n.display_name,
        ...(look?.show_secondary_label === false ? {} : { secondaryLabel: secondaryLabel || n.type.label }),
        typeKey: n.type.key,
        color: n.type.color ?? (opportunity ? OPPORTUNITY_COLOR : null),
        ...(look && geometry && !isDefaultAppearance(look) ? {
          shape: geometry.shape,
          look: {
            width: geometry.width, height: geometry.height, iconPx: geometry.iconPx, border: look.border, fill: look.fill,
            ...(look.show_label ? {} : { hideLabel: true }),
          },
        } : {}),
        isDraft: n.is_draft,
        ...(n.id === options.focusId ? { focus: true } : {}),
        ...(isKnownIcon(icon) ? { iconKey: icon } : {}),
        ...(c ? { association: { sourceId: c.source_id, targetId: c.target_id } } : {}),
        ...(options.powerInterest && n.power_interest && !options.teamIds?.has(n.id) ? { cornerBadgeUrl: powerInterestBadgeUrl(n.power_interest) } : {}),
        // The team's own people: the node is drawn as the Unit8 mark, with no stakeholder badge.
        ...(!c && options.teamIds?.has(n.id) ? { team: true, color: TEAM_COLOR, iconKey: TEAM_ICON } : {}),
        ...(n.power_interest && POWER_INTEREST_RANK.has(n.power_interest) ? { layoutRank: POWER_INTEREST_RANK.get(n.power_interest) } : {}),
        ...layoutGroupOf(n, options.layoutGroups),
      }
    }),
    edges: [...view.edges.values()]
      .filter((e) => !dropped.has(e.id))
      .map((e) => ({
        id: e.id,
        source: e.source_id,
        target: e.target_id,
        label: e.label,
        symmetric: e.is_symmetric,
        ...(options.relationshipColor ? { color: options.relationshipColor(e.type_key) } : {}),
        ...(isPlanned(view, e.source_id) || isPlanned(view, e.target_id) ? { planned: true } : {}),
        ...(isEvent(view, e.source_id) || isEvent(view, e.target_id) ? { eventLink: true } : {}),
      })),
  }
}

/**
 * Events and milestones are dated records drawn like associations: a marker on the line between the two
 * records they link, or a small node otherwise. event_status is set only on events, milestone_status only
 * on milestones.
 */
function isDated(n: NeighbourhoodNode): boolean {
  return Boolean(n.event_status || n.milestone_status)
}

const MILESTONE_STATUS_TEXT: Record<NonNullable<NeighbourhoodNode["milestone_status"]>, string> = {
  not_started: "not started", in_progress: "in progress", at_risk: "at risk", achieved: "achieved",
}

function isEvent(view: GraphView, nodeId: string): boolean {
  const node = view.nodes.get(nodeId)
  return Boolean(node && isDated(node))
}

function isPlanned(view: GraphView, nodeId: string): boolean {
  return view.nodes.get(nodeId)?.event_status === "planned"
}

export interface Incident {
  edge: NeighbourhoodEdge
  /** Label read from `nodeId`'s point of view ("leads" / "is led by"). */
  label: string
  other: NeighbourhoodNode
}

/** Relationships of a node within the view, from its point of view, sorted by label then other name. */
export function incidentEdges(view: GraphView, nodeId: string): Incident[] {
  const out: Incident[] = []
  for (const edge of view.edges.values()) {
    const outgoing = edge.source_id === nodeId
    if (!outgoing && edge.target_id !== nodeId) continue
    const otherId = outgoing ? edge.target_id : edge.source_id
    const other = view.nodes.get(otherId)
    if (!other) continue
    const label = edge.is_symmetric || outgoing ? edge.label : edge.inverse_label
    out.push({ edge, label, other })
  }
  return out.sort(
    (a, b) => a.label.localeCompare(b.label) || a.other.display_name.localeCompare(b.other.display_name) || a.edge.id.localeCompare(b.edge.id),
  )
}

export function groupByLabel(incidents: Incident[]): [string, Incident[]][] {
  const map = new Map<string, Incident[]>()
  for (const i of incidents) map.set(i.label, [...(map.get(i.label) ?? []), i])
  return [...map.entries()]
}

/** Live-region text, e.g. "Demo PM, Person, 6 relationships in view, selected". */
export function describeNode(view: GraphView, nodeId: string, selected: boolean, channels?: ReadonlyMap<string, ChannelRef>): string {
  const node = view.nodes.get(nodeId)
  if (!node) return ""
  const count = incidentEdges(view, nodeId).length
  const channel = node.event_channel_id ? channels?.get(node.event_channel_id) : undefined
  const parts = [channel ? channelEventTitle(node, channel) : node.display_name, node.type.label, `${count} ${count === 1 ? "relationship" : "relationships"} in view`]
  if (node.power_interest) parts.push(`power / interest: ${powerInterestLabel(node.power_interest)}`)
  if (node.event_status) parts.push(`${node.event_status} event${node.starts_on ? ` on ${node.starts_on}` : ""}`)
  if (node.milestone_status) parts.push(`milestone, ${node.milestone_status.replace("_", " ")}${node.starts_on ? `, target ${node.starts_on}` : ""}`)
  if (node.is_draft) parts.push("incomplete")
  if (selected) parts.push("selected")
  return parts.join(", ")
}
