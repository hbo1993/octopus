import { BookOpen, Check, ChevronDown, ChevronRight, ChevronUp, ListFilter, Minus, Star } from "lucide-react"
import { useId, useState } from "react"

import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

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

/** One filter row: a check, the type's marker, its name. Pressed = shown on the graph. */
export function LegendPill({ label, shown, onClick, children, title }: {
  label: string
  shown: boolean
  onClick: () => void
  children: ReactNode
  title?: string
}) {
  return (
    <button type="button" aria-pressed={shown} title={title} onClick={onClick}
      className="group/row flex min-h-8 w-full items-center gap-2.5 rounded-[7px] px-2 text-left text-[13px] leading-tight transition-colors duration-120 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40">
      <span aria-hidden className={cn(
        "grid size-4 shrink-0 place-items-center rounded-[4px] border transition-colors duration-120",
        shown ? "border-primary bg-primary text-primary-foreground" : "border-input bg-card",
      )}>
        {shown ? <Check className="size-3" strokeWidth={3} /> : null}
      </span>
      {children}
      <span className={cn("min-w-0 flex-1 truncate", !shown && "text-muted-foreground")}>{label}</span>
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
          className="flex min-h-8 w-full items-center gap-2.5 rounded-[7px] px-2 text-left text-[13px] leading-tight transition-colors duration-120 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 aria-expanded:bg-muted">
          <span aria-hidden className={cn(
            "grid size-4 shrink-0 place-items-center rounded-[4px] border",
            mode === "none" ? "border-input bg-card" : mode === "all" ? "border-primary bg-primary text-primary-foreground" : "border-primary bg-ink-soft text-ink-text",
          )}>
            {mode === "all" ? <Check className="size-3" strokeWidth={3} /> : mode === "none" ? null : <Minus className="size-3" strokeWidth={3} />}
          </span>
          {children}
          <span className={cn("min-w-0 flex-1 truncate", mode === "none" && "text-muted-foreground")}>{label}</span>
          {mode === "important" ? <Star aria-hidden className="size-3 fill-amber-400 text-amber-500" /> : null}
          <span className="shrink-0 text-xs text-muted-foreground">{current.short}</span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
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
/** One group category (Company, Power & interest...) whose values can be hidden; keys as in `groupFilterKey`. */
export type GroupFilterSection = { title: string; values: LaneEntry[] }

type FilterProps = {
  nodes: NeighbourhoodNode["type"][]
  /** Event types: one menu chooses which events show. */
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
  /** Group categories present on the graph; hiding a value hides every record that has it. */
  groupSections?: GroupFilterSection[]
}

/** The node type's marker: its colour and icon, as on the canvas. */
function TypeDot({ type, icons }: { type: NeighbourhoodNode["type"]; icons: ReadonlyMap<string, string | null> }) {
  const opportunity = type.key === OPPORTUNITY_KEY
  const icon = icons.get(type.id) ?? (opportunity ? OPPORTUNITY_ICON : undefined)
  const color = type.color ?? (opportunity ? OPPORTUNITY_COLOR : null)
  return (
    <span aria-hidden className="grid size-[18px] shrink-0 place-items-center rounded-full" style={typeBadgeStyle(color)}>
      {isKnownIcon(icon) ? <img src={iconUrl(icon, color ?? null)} alt="" className="size-3" /> : null}
    </span>
  )
}

function Section({ title, count, action, children }: { title: string; count?: number; action?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(true)
  const id = useId()
  return (
    <section aria-label={title} role="group" className="border-t px-1.5 py-1.5 first:border-t-0">
      <div className="flex h-7 items-center gap-1 pr-1">
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
          className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded-md px-1.5 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40">
          <ChevronRight aria-hidden className={cn("size-3.5 transition-transform duration-150", open && "rotate-90")} />
          {title}
          {count ? <span className="tabular-nums text-fg-faint">{count}</span> : null}
        </button>
        {action}
      </div>
      <div id={id} hidden={!open} className="grid gap-px">{children}</div>
    </section>
  )
}

const linkButton = "h-6 shrink-0 rounded-md px-1.5 text-xs font-medium text-ink-text hover:bg-ink-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"

/** How many filters are on: hidden node types, relationship types and columns, and a non-default event choice. */
function activeFilterCount(filters: GraphFilters, eventTypeIds?: ReadonlySet<string>, hiddenLanes?: ReadonlySet<string>) {
  const events = [...(eventTypeIds ?? [])]
  const typeCount = [...filters.nodeTypes].filter((id) => !eventTypeIds?.has(id)).length
  const eventChanged = events.length > 0 && eventShowMode(filters, events[0]!) !== "channel" ? 1 : 0
  return typeCount + filters.relationshipTypes.size + (hiddenLanes?.size ?? 0) + (filters.hiddenGroups?.size ?? 0) + eventChanged + (filters.hideUnlinked ? 0 : 1)
}

/** Every filter in one panel: node types, columns, relationship types. Changes apply at once. */
export function FiltersPanel({ nodes, relationships, icons, filters, onChange, lanes, hiddenLanes, onToggleLane, onShowAllLanes, eventTypeIds, groupSections }: FilterProps) {
  const hiddenTypes = nodes.filter((type) => filters.nodeTypes.has(type.id) && !eventTypeIds?.has(type.id)).length
  const anyFilter = activeFilterCount(filters, eventTypeIds, hiddenLanes) > 0
  return (
    <aside aria-label="Filters" className="flex max-h-[inherit] flex-col">
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b pr-2 pl-3.5">
        <h2 className="text-sm font-semibold">Filters</h2>
        {anyFilter ? (
          <button type="button" className={linkButton}
            onClick={() => onChange({ nodeTypes: new Set(), relationshipTypes: new Set(), hideUnlinked: true })}>Clear filters</button>
        ) : null}
      </header>
      <div className="min-h-0 overflow-y-auto">
        <Section title="Records">
          <LegendPill label="Records with no links" shown={!filters.hideUnlinked}
            title={filters.hideUnlinked ? "Show records that have no relationship on the graph" : "Hide records that have no relationship on the graph"}
            onClick={() => onChange({ ...filters, hideUnlinked: !filters.hideUnlinked })}>{null}</LegendPill>
        </Section>
        {nodes.length ? (
          <Section title="Node types" count={nodes.length}
            action={hiddenTypes ? <button type="button" className={linkButton}
              onClick={() => onChange({ ...filters, nodeTypes: new Set([...filters.nodeTypes].filter((id) => eventTypeIds?.has(id))) })}>Show all</button> : null}>
            {nodes.map((type) => eventTypeIds?.has(type.id) ? (
              <EventFilter key={type.id} label={type.label} filters={filters} typeIds={[...eventTypeIds]}
                typeId={type.id} onChange={onChange}><TypeDot type={type} icons={icons} /></EventFilter>
            ) : (
              <LegendPill key={type.id} label={type.label} shown={!filters.nodeTypes.has(type.id)}
                onClick={() => onChange(toggleNodeType(filters, type.id))}>
                <TypeDot type={type} icons={icons} />
              </LegendPill>
            ))}
          </Section>
        ) : null}
        {lanes && lanes.length > 0 && onToggleLane ? (
          <Section title="Columns" count={lanes.length}
            action={hiddenLanes?.size && onShowAllLanes ? <button type="button" className={linkButton} onClick={onShowAllLanes}>Show all columns</button> : null}>
            {lanes.map((lane) => (
              <LegendPill key={lane.key || "(blank)"} label={lane.label} shown={!hiddenLanes?.has(lane.key)}
                title={hiddenLanes?.has(lane.key) ? `Show ${lane.label}` : `Hide ${lane.label}`}
                onClick={() => onToggleLane(lane.key)}>{null}</LegendPill>
            ))}
          </Section>
        ) : null}
        {(groupSections ?? []).filter((section) => section.values.length > 0).map((section) => {
          const hiddenHere = section.values.filter((value) => filters.hiddenGroups?.has(value.key))
          return (
            <Section key={section.title} title={section.title} count={section.values.length}
              action={hiddenHere.length ? <button type="button" className={linkButton}
                onClick={() => onChange({ ...filters, hiddenGroups: new Set([...(filters.hiddenGroups ?? [])].filter((key) => !hiddenHere.some((v) => v.key === key))) })}>Show all</button> : null}>
              {section.values.map((value) => {
                const shown = !filters.hiddenGroups?.has(value.key)
                return (
                  <LegendPill key={value.key} label={value.label} shown={shown}
                    title={shown ? `Hide ${value.label} (${value.count})` : `Show ${value.label} (${value.count})`}
                    onClick={() => onChange({ ...filters, hiddenGroups: toggleSet(filters.hiddenGroups ?? new Set<string>(), value.key) })}>{null}</LegendPill>
                )
              })}
            </Section>
          )
        })}
        {relationships.length > 0 ? (
          <Section title="Relationship types" count={relationships.length}
            action={filters.relationshipTypes.size ? <button type="button" className={linkButton}
              onClick={() => onChange({ ...filters, relationshipTypes: new Set() })}>Show all</button> : null}>
            {relationships.map((edge) => (
              <LegendPill key={edge.key} label={edge.label}
                title={edge.symmetric ? "Symmetric relationship" : "Directed relationship"}
                shown={!filters.relationshipTypes.has(edge.key)}
                onClick={() => onChange({ ...filters, relationshipTypes: toggleSet(filters.relationshipTypes, edge.key) })}>
                <RelationshipLine color={edge.color} symmetric={edge.symmetric} />
              </LegendPill>
            ))}
          </Section>
        ) : null}
        {!nodes.length && !relationships.length ? <p className="px-3.5 py-3 text-sm text-muted-foreground">Nothing to filter yet.</p> : null}
      </div>
    </aside>
  )
}

function RelationshipLine({ color, symmetric }: { color: string; symmetric: boolean }) {
  return (
    <svg aria-hidden viewBox="0 0 22 8" className="h-2 w-[22px] shrink-0" style={{ color }}>
      <line x1="1" y1="4" x2={symmetric ? 21 : 16} y2="4" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      {symmetric ? null : <path d="M15 1 L21 4 L15 7 Z" fill="currentColor" />}
    </svg>
  )
}

/** The Filters button: opens the panel; its count says how many filters are on while it is closed. */
export function FiltersButton(props: FilterProps & { className?: string }) {
  const count = activeFilterCount(props.filters, props.eventTypeIds, props.hiddenLanes)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant="ghost" aria-label={count ? `Filters, ${count} on` : "Filters"}
          className={cn("h-8 gap-1.5 px-2 text-[13px] font-medium text-muted-foreground hover:text-foreground aria-expanded:text-foreground", count > 0 && "text-foreground", props.className)}>
          <ListFilter aria-hidden />
          Filters
          {count ? <span className="grid h-[18px] min-w-[18px] place-items-center rounded-full bg-primary px-1 text-[11px] font-semibold tabular-nums text-primary-foreground">{count}</span> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[18.5rem] p-0">
        <FiltersPanel {...props} />
      </PopoverContent>
    </Popover>
  )
}

/**
 * Compact legend in the canvas's bottom-left corner: a small button by default; open, it shows notes about the current
 * view (associations, power / interest, path) and the colour key for node and relationship types in view.
 */
export function GraphKey({ nodes, relationships, icons, notes, footer }: {
  nodes: NeighbourhoodNode["type"][]
  relationships: RelationshipEntry[]
  icons: ReadonlyMap<string, string | null>
  notes?: ReactNode
  footer?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <aside aria-label="Legend" className="float-surface pointer-events-auto flex max-h-[min(60%,26rem)] w-max max-w-[min(22rem,calc(100%-1.5rem))] flex-col overflow-hidden text-xs">
      {open ? (
        <div id={id} className="grid min-h-0 gap-2.5 overflow-y-auto border-b px-3 py-2.5">
          {notes ? <div className="flex flex-wrap gap-x-3 gap-y-1.5 text-muted-foreground">{notes}</div> : null}
          {nodes.length ? <ul aria-label="Node types" className="grid gap-1.5">
            {nodes.map((type) => <li key={type.id} className="flex items-center gap-2"><TypeDot type={type} icons={icons} />{type.label}</li>)}
          </ul> : null}
          {relationships.length ? <ul aria-label="Relationship types" className="grid gap-1.5">
            {relationships.map((edge) => <li key={edge.key} className="flex items-center gap-2"><RelationshipLine color={edge.color} symmetric={edge.symmetric} /><span>{edge.label}</span></li>)}
          </ul> : null}
        </div>
      ) : null}
      <div className="flex h-8 items-center gap-0.5 px-1">
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
          className="flex h-6 items-center gap-1.5 rounded-md px-1.5 font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 aria-expanded:text-foreground">
          <BookOpen aria-hidden className="size-3.5" />
          Legend
          <ChevronUp aria-hidden className={cn("size-3.5 transition-transform duration-150", open ? "rotate-0" : "rotate-180")} />
        </button>
        {footer}
      </div>
    </aside>
  )
}
