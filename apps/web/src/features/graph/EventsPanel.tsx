import { useQueryClient } from "@tanstack/react-query"
import { CalendarDays, Pencil, Plus, Trash2, X } from "lucide-react"
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

import type { components } from "@/api/schema"
import { TypeIcon } from "@/components/TypeIcon"
import { Button } from "@/components/ui/button"
import { channelName, useChannelMap } from "@/features/channels/api"
import { DeleteEntityDialog } from "@/features/entities/DeleteEntityDialog"
import { useNode } from "@/features/entities/api"
import { useNodeTypes } from "@/features/ontology/api"
import { taskKey } from "@/features/tasks/api"
import { useWorkspace } from "@/features/workspaces/api"
import { cn } from "@/lib/utils"

import { graphKeys, useLinkedEvents, useWorkspaceEvents } from "./api"
import { EditEventForm, EventCreateForm, ImportantStar, StatusText } from "./EventsSection"
import type { EventsPanelTarget } from "./eventsPanelContext"

type LinkedEvent = components["schemas"]["LinkedEvent"]
type Filter = "all" | "upcoming" | "past" | "important"

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "upcoming", label: "Upcoming" },
  { key: "past", label: "Past" },
  { key: "important", label: "Important" },
]

const monthTitle = (day: string) =>
  new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" })
const dayNumber = (day: string) => new Date(`${day}T00:00:00`).getDate()
const weekday = (day: string) => new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { weekday: "short" })

/** Events grouped by month, latest first; undated ones last. Upcoming plans keep their own group on top. */
function groupByMonth(events: readonly LinkedEvent[]) {
  const upcoming = events.filter((e) => e.upcoming).sort((a, b) => (a.starts_on ?? "").localeCompare(b.starts_on ?? ""))
  const rest = events.filter((e) => !e.upcoming).sort((a, b) => (b.starts_on ?? "").localeCompare(a.starts_on ?? ""))
  const groups: { title: string; items: LinkedEvent[] }[] = []
  if (upcoming.length) groups.push({ title: "Coming up", items: upcoming })
  for (const event of rest) {
    const title = event.starts_on ? monthTitle(event.starts_on) : "No date"
    const last = groups[groups.length - 1]
    if (last && last.title === title && last.title !== "Coming up") last.items.push(event)
    else groups.push({ title, items: [event] })
  }
  return groups
}

/**
 * Every event a record is involved in, with room to read them: a timeline grouped by month, each event's
 * subject, date, channel, status, description and the other records involved. Editors edit or delete an
 * event in place and add new ones. Opens in place of Octopilot from the inspector's Events list.
 */
export function EventsPanel({ workspaceId, target, onClose }: {
  workspaceId: string
  target: EventsPanelTarget
  onClose: () => void
}) {
  const record = useNode(workspaceId, target.nodeId)
  const events = useLinkedEvents(workspaceId, target.nodeId, { all: true })
  return <EventsTimeline workspaceId={workspaceId} target={target} record={record.data} events={events} onClose={onClose} />
}

/**
 * Every event of the workspace, the side panel shown by default on the Graph and Client tabs while Octopilot
 * is closed. Each event lists everyone it involves.
 */
export function WorkspaceEventsPanel({ workspaceId, onClose }: { workspaceId: string; onClose: () => void }) {
  const events = useWorkspaceEvents(workspaceId)
  return <EventsTimeline workspaceId={workspaceId} events={events} onClose={onClose} />
}

function EventsTimeline({ workspaceId, target, record, events, onClose }: {
  workspaceId: string
  target?: EventsPanelTarget
  record?: { display_name: string; type: { id: string } }
  events: ReturnType<typeof useWorkspaceEvents>
  onClose: () => void
}) {
  const channels = useChannelMap(workspaceId)
  const nodeTypes = useNodeTypes(workspaceId)
  const workspace = useWorkspace(workspaceId)
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const queryClient = useQueryClient()
  const [filter, setFilter] = useState<Filter>("all")
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<{ id: string; display_name: string } | null>(null)
  const [highlight, setHighlight] = useState(target?.focusEventId)
  const list = useRef<HTMLDivElement>(null)
  const iconByType = useMemo(() => new Map((nodeTypes.data ?? []).map((t) => [t.id, t.icon])), [nodeTypes.data])
  const nodeTypeId = target ? target.nodeTypeId ?? record?.type.id : undefined

  const items = events.data?.items ?? []
  const shown = items.filter((e) =>
    filter === "all" ? true : filter === "upcoming" ? e.upcoming : filter === "past" ? !e.upcoming : e.is_important)
  const groups = groupByMonth(shown)
  const counts: Record<Filter, number> = {
    all: items.length,
    upcoming: items.filter((e) => e.upcoming).length,
    past: items.filter((e) => !e.upcoming).length,
    important: items.filter((e) => e.is_important).length,
  }

  // Bring the clicked event into view once the list is there, and highlight it briefly (the panel is
  // keyed by record and event, so a new click starts fresh).
  useEffect(() => {
    if (!highlight || !events.data) return
    const row = list.current?.querySelector<HTMLElement>(`[data-event-id="${highlight}"]`)
    row?.scrollIntoView({ block: "center", behavior: "smooth" })
    const timer = window.setTimeout(() => setHighlight(undefined), 2400)
    return () => window.clearTimeout(timer)
  }, [highlight, events.data])

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: target ? graphKeys.events(workspaceId, target.nodeId) : graphKeys.allEvents(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: taskKey(workspaceId) })
  }

  return (
    <aside id="events-panel" aria-labelledby="events-panel-title"
      className="absolute inset-y-0 right-0 z-20 flex w-full max-w-[34rem] min-w-0 shrink-0 flex-col border-l bg-card shadow-menu lg:relative lg:w-[clamp(22rem,34vw,34rem)] lg:shadow-none motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-right-2 motion-safe:duration-200"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation()
          onClose()
        }
      }}>
      <header className="flex items-start gap-3 border-b px-4 pt-3.5 pb-3">
        <span aria-hidden className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
          <CalendarDays className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="events-panel-title" tabIndex={-1} className="truncate text-[15px] leading-5 font-semibold focus-visible:outline-none">
            Events
          </h2>
          <p className="truncate text-xs text-muted-foreground">
            {!target ? "Everything that happened in this workspace" : record ? <>Involving <span className="font-medium text-foreground">{record.display_name}</span></> : "Loading…"}
            {events.data ? ` · ${events.data.total} ${events.data.total === 1 ? "event" : "events"}` : null}
          </p>
        </div>
        {canEdit && target && nodeTypeId && !adding ? (
          <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={() => setAdding(true)}>
            <Plus aria-hidden className="size-3.5" /> Event
          </Button>
        ) : null}
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Close events" title="Close events" onClick={onClose}>
          <X aria-hidden />
        </Button>
      </header>

      <div role="radiogroup" aria-label="Show" className="flex flex-wrap gap-1 border-b px-4 py-2">
        {FILTERS.map(({ key, label }) => (
          <button key={key} type="button" role="radio" aria-checked={filter === key}
            className={cn("inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs transition-colors",
              filter === key ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground")}
            onClick={() => setFilter(key)}>
            {label}
            <span className={cn("tabular-nums", filter === key ? "opacity-70" : "text-fg-faint")}>{counts[key]}</span>
          </button>
        ))}
      </div>

      <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
        {adding && target && nodeTypeId ? (
          <div className="mt-3">
            <EventCreateForm workspaceId={workspaceId} targets={[{ id: target.nodeId, nodeTypeId }]}
              onDone={() => { setAdding(false); refresh() }} className="rounded-lg border bg-muted/40 p-3" />
          </div>
        ) : null}
        {events.isPending ? <p role="status" className="py-6 text-sm text-muted-foreground">Loading events…</p> : null}
        {events.isError ? <p role="alert" className="py-6 text-sm text-destructive">Couldn't load the events.</p> : null}
        {events.data && shown.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {items.length === 0 ? (target ? "No events involve this record yet." : "No events yet. Add one from a record, or ask Octopilot.") : "No events match this filter."}
          </p>
        ) : null}
        {groups.map((group) => (
          <section key={group.title} aria-label={group.title} className="mt-4">
            <h3 className="sticky top-0 z-[1] -mx-4 bg-card/95 px-4 py-1.5 text-xs font-semibold text-muted-foreground backdrop-blur-sm">
              {group.title}
            </h3>
            <ol className="relative mt-1 flex flex-col gap-2 pl-14">
              {/* The timeline rail behind the date column. */}
              <span aria-hidden className="absolute top-2 bottom-2 left-[1.375rem] w-px bg-border" />
              {group.items.map((event) => {
                const channel = event.event_channel_id ? channels.get(event.event_channel_id) : undefined
                const planned = event.event_status === "planned"
                return (
                  <li key={event.id} data-event-id={event.id} className="relative">
                    <span aria-hidden className={cn("absolute top-2 -left-14 flex w-11 flex-col items-center rounded-md bg-card py-0.5 leading-none",
                      planned ? "text-fg-faint" : "text-foreground")}>
                      {event.starts_on ? (
                        <>
                          <span className="text-lg font-semibold tabular-nums">{dayNumber(event.starts_on)}</span>
                          <span className="mt-0.5 text-[10px] text-muted-foreground">{weekday(event.starts_on)}</span>
                        </>
                      ) : <span className="text-[10px] text-muted-foreground">—</span>}
                    </span>
                    {editingId === event.id ? (
                      <div className="rounded-lg border bg-muted/40 p-1">
                        <EditEventForm workspaceId={workspaceId} eventId={event.id} linkedTo={target?.nodeId}
                          onDone={() => { setEditingId(null); refresh() }} />
                      </div>
                    ) : (
                      <article className={cn("group/card rounded-lg border bg-card px-3 py-2.5 transition-[box-shadow,border-color] duration-300",
                        planned ? "border-dashed" : "",
                        highlight === event.id ? "border-primary ring-2 ring-primary/25" : "hover:border-foreground/20")}>
                        <div className="flex items-start gap-2">
                          <span aria-hidden className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                            {channel ? <TypeIcon iconKey={channel.icon_key} className="size-3.5" /> : <CalendarDays className="size-3.5" />}
                          </span>
                          <div className="min-w-0 flex-1">
                            <h4 className="flex items-start gap-1 text-[13px] leading-5 font-semibold">
                              {event.is_important ? <ImportantStar className="mt-0.5" /> : null}
                              <span className="min-w-0">{event.display_name}</span>
                            </h4>
                            <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                              {channel ? <span>{channelName(channel)}</span> : null}
                              <StatusText status={event.event_status} upcoming={event.upcoming} />
                            </p>
                          </div>
                          {canEdit ? (
                            <span className="flex shrink-0 gap-0.5 opacity-60 transition-opacity group-hover/card:opacity-100 focus-within:opacity-100">
                              <Button type="button" size="icon-sm" variant="ghost" className="size-7 text-muted-foreground"
                                aria-label={`Edit the event "${event.display_name}"`} title="Edit event" onClick={() => setEditingId(event.id)}>
                                <Pencil aria-hidden />
                              </Button>
                              <Button type="button" size="icon-sm" variant="ghost" className="size-7 text-muted-foreground hover:text-destructive"
                                aria-label={`Delete the event "${event.display_name}"`} title="Delete event"
                                onClick={() => setDeleting({ id: event.id, display_name: event.display_name })}>
                                <Trash2 aria-hidden />
                              </Button>
                            </span>
                          ) : null}
                        </div>
                        {event.description ? <ClampedDescription text={event.description} /> : null}
                        {event.participants?.length ? (
                          <div className="mt-2 flex flex-wrap items-center gap-1">
                            <span className="text-xs text-muted-foreground">With</span>
                            {(event.participants ?? []).map((person) => (
                              <span key={person.id} className="inline-flex max-w-full items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs">
                                <TypeIcon iconKey={iconByType.get(person.node_type_id)} className="size-3 shrink-0 text-muted-foreground" />
                                <span className="truncate">{person.display_name}</span>
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </article>
                    )}
                  </li>
                )
              })}
            </ol>
          </section>
        ))}
      </div>

      {deleting ? (
        <DeleteEntityDialog workspaceId={workspaceId} node={deleting} open
          onOpenChange={(next) => { if (!next) setDeleting(null) }}
          onDeleted={() => { setDeleting(null); refresh() }} />
      ) : null}
    </aside>
  )
}

/** A description cut to 3 lines, with Show more / Show less when it is longer, so more events fit on screen. */
function ClampedDescription({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || expanded) return
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [text, expanded])
  return (
    <div className="mt-2">
      <p ref={ref} className={cn("text-[13px] leading-5 whitespace-pre-line text-foreground/85", expanded ? "" : "line-clamp-3")}>{text}</p>
      {overflows || expanded ? (
        <button type="button" aria-expanded={expanded}
          className="mt-0.5 text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          onClick={() => setExpanded((open) => !open)}>
          {expanded ? "Show less" : "Show more"}
        </button>
      ) : null}
    </div>
  )
}
