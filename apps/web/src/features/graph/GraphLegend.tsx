import { ChevronDown, Star } from "lucide-react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { ReactNode } from "react"

import { OPPORTUNITY_COLOR, OPPORTUNITY_ICON, OPPORTUNITY_KEY } from "@/features/opportunities/style"
import { iconUrl } from "@/graph/cytoscape/elements"
import { typeBadgeStyle } from "@/graph/iconSet"
import { isKnownIcon } from "@/lib/iconLabels"
import { cn } from "@/lib/utils"

import type { NeighbourhoodNode } from "./api"
import { eventShowMode, setEventShowMode, toggleNodeType, toggleSet, type EventShowMode, type GraphFilters } from "./view"

type RelationshipEntry = { key: string; label: string; symmetric: boolean; color: string }

export function LegendPill({ label, shown, onClick, children, title }: {
  label: string
  shown: boolean
  onClick: () => void
  children: ReactNode
  title?: string
}) {
  return (
    <button type="button" aria-pressed={shown} title={title} onClick={onClick}
      className={cn(
        "inline-flex min-h-6 items-center gap-1.5 rounded-full border bg-card px-2.5 dark:border-white/25 dark:bg-white/10 py-0.5 text-left text-xs leading-tight transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        !shown && "border-dashed bg-muted text-muted-foreground dark:bg-transparent",
      )}>
      {children}
      <span className={cn(!shown && "line-through")}>{label}</span>
    </button>
  )
}

const EVENT_MODES: { mode: EventShowMode; label: string; short: string }[] = [
  { mode: "channel", label: "With a channel (meetings, calls…)", short: "with a channel" },
  { mode: "important", label: "Important only", short: "important only" },
  { mode: "all", label: "All events", short: "all" },
  { mode: "none", label: "No events", short: "none" },
]

/** The Event pill: one menu choosing which events show (all, with a channel, important only, none). */
function EventFilter({ label, typeId, typeIds, filters, onChange, children }: {
  label: string
  typeId: string
  typeIds: string[]
  filters: GraphFilters
  onChange: (filters: GraphFilters) => void
  children: ReactNode
}) {
  const mode = eventShowMode(filters, typeId)
  const current = EVENT_MODES.find((m) => m.mode === mode)!
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`${label}s: ${current.short}`} title={`Which ${label.toLowerCase()}s show on the graph`}
          className={cn(
            "inline-flex min-h-6 items-center gap-1.5 rounded-full border bg-card px-2.5 py-0.5 text-left text-xs leading-tight transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/25 dark:bg-white/10",
            mode === "none" && "border-dashed bg-muted text-muted-foreground dark:bg-transparent",
          )}>
          {children}
          <span className={cn(mode === "none" && "line-through")}>{label}</span>
          {mode === "important" ? <Star aria-hidden className="size-3 fill-amber-400 text-amber-500" /> : null}
          {mode === "channel" || mode === "important" ? <span className="text-muted-foreground">· {current.short}</span> : null}
          <ChevronDown aria-hidden className="size-3 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup value={mode} onValueChange={(next) => onChange(setEventShowMode(filters, typeIds, next as EventShowMode))}>
          {EVENT_MODES.map((m) => (
            <DropdownMenuRadioItem key={m.mode} value={m.mode}>
              {m.mode === "important" ? <Star aria-hidden className="size-3.5 fill-amber-400 text-amber-500" /> : null}
              {m.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export type LaneEntry = { key: string; label: string; count: number }

export function GraphLegend({ nodes, relationships, icons, filters, onChange, lanes, hiddenLanes, onToggleLane, onShowAllLanes, eventTypeIds, children }: {
  nodes: NeighbourhoodNode["type"][]
  /** Event types: the "Important only" filter sits next to their pill. */
  eventTypeIds?: ReadonlySet<string>
  relationships: RelationshipEntry[]
  icons: ReadonlyMap<string, string | null>
  filters: GraphFilters
  onChange: (filters: GraphFilters) => void
  /** Columns of the current column layout, which the user can hide whole. */
  lanes?: LaneEntry[]
  hiddenLanes?: ReadonlySet<string>
  onToggleLane?: (key: string) => void
  onShowAllLanes?: () => void
  children?: ReactNode
}) {
  return (
    <aside aria-label="Legend" tabIndex={0}
      className="grid max-h-[26svh] shrink-0 gap-1.5 overflow-auto border-b bg-muted/35 px-3 py-2 focus-visible:outline-2 focus-visible:outline-ring">
      <div aria-label="Node types" role="group" className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs font-semibold text-muted-foreground">Nodes</span>
        {nodes.map((type) => {
          const opportunity = type.key === OPPORTUNITY_KEY
          const icon = opportunity ? OPPORTUNITY_ICON : icons.get(type.id)
          const color = opportunity ? OPPORTUNITY_COLOR : type.color
          const dot = (
            <span aria-hidden className="grid size-3.5 shrink-0 place-items-center rounded-full"
              style={typeBadgeStyle(color)}>
              {isKnownIcon(icon) ? <img src={iconUrl(icon, color ?? null)} alt="" className="size-2.5" /> : null}
            </span>
          )
          if (eventTypeIds?.has(type.id)) {
            return <EventFilter key={type.id} label={type.label} filters={filters} typeIds={[...eventTypeIds]}
              typeId={type.id} onChange={onChange}>{dot}</EventFilter>
          }
          return (
            <LegendPill key={type.id} label={type.label} shown={!filters.nodeTypes.has(type.id)}
              onClick={() => onChange(toggleNodeType(filters, type.id))}>
              {dot}
            </LegendPill>
          )
        })}
        {filters.nodeTypes.size + filters.relationshipTypes.size > 0 || filters.importantEventsOnly ? (
          <button type="button" className="ml-1 rounded px-1 text-xs underline underline-offset-2"
            onClick={() => onChange({ nodeTypes: new Set(), relationshipTypes: new Set() })}>Clear filters</button>
        ) : null}
      </div>
      {lanes && lanes.length > 0 && onToggleLane ? (
        <div aria-label="Columns" role="group" className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs font-semibold text-muted-foreground">Columns</span>
          {lanes.map((lane) => (
            <LegendPill key={lane.key || "(blank)"} label={`${lane.label} (${lane.count})`} shown={!hiddenLanes?.has(lane.key)}
              title={hiddenLanes?.has(lane.key) ? `Show ${lane.label}` : `Hide ${lane.label}`}
              onClick={() => onToggleLane(lane.key)}>{null}</LegendPill>
          ))}
          {hiddenLanes?.size && onShowAllLanes ? (
            <button type="button" className="ml-1 rounded px-1 text-xs underline underline-offset-2" onClick={onShowAllLanes}>Show all columns</button>
          ) : null}
        </div>
      ) : null}
      {relationships.length > 0 ? (
        <div aria-label="Relationship types" role="group" className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs font-semibold text-muted-foreground">Relationships</span>
          {relationships.map((edge) => (
            <LegendPill key={edge.key} label={edge.label}
              title={edge.symmetric ? "Symmetric relationship" : "Directed relationship"}
              shown={!filters.relationshipTypes.has(edge.key)}
              onClick={() => onChange({ ...filters, relationshipTypes: toggleSet(filters.relationshipTypes, edge.key) })}>
              <span aria-hidden className="h-0.5 w-4 shrink-0 rounded-full" style={{ backgroundColor: edge.color }} />
            </LegendPill>
          ))}
        </div>
      ) : null}
      {children ? <div className="flex flex-wrap gap-x-4 text-xs text-muted-foreground">{children}</div> : null}
    </aside>
  )
}
