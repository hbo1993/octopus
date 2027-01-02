import { useQueryClient } from "@tanstack/react-query"
import { localTodayIso } from "@/features/relationships/validity"
import { CalendarCheck, CalendarClock, CalendarDays, ChevronDown, CircleDot, Pencil, Plus, Radio, Star, Trash2 } from "lucide-react"
import { useId, useState } from "react"

import type { Node } from "@/api/types"
import { errorMessage } from "@/api/problem"
import { FieldRow } from "@/components/layout/FieldRow"
import { InlineChoice } from "@/components/layout/InlineChoice"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { EventRewriteButton } from "@/features/ai/RewriteButton"
import { TypeIcon } from "@/components/TypeIcon"
import { channelName, useChannelMap, useEventChannels } from "@/features/channels/api"
import { ChannelLabel, ChannelSelect } from "@/features/channels/ChannelParts"
import { DeleteEntityDialog } from "@/features/entities/DeleteEntityDialog"
import { useCreateNode, useNode, useUpdateNode } from "@/features/entities/api"
import { useNodeTypes, useRelationshipTypes } from "@/features/ontology/api"
import { useCreateRelationship } from "@/features/relationships/api"
import { relationshipChoices } from "@/features/relationships/relationshipChoices"
import { formatDateValue } from "@/features/entities/dates"
import { taskKey } from "@/features/tasks/api"
import { useWorkspace } from "@/features/workspaces/api"

import { graphKeys, useLinkedEvents } from "./api"
import { useOpenEventsPanel } from "./eventsPanelContext"
import { InspectorEmpty, InspectorSection } from "./InspectorSection"
import { MissingValue } from "./InspectorValue"

function eventDate(day: string | null | undefined): string {
  return day ? formatDateValue(day, "day") : "No date"
}

/**
 * Mark as important: the star itself is the toggle (filled amber when on). A real button with aria-pressed,
 * so keyboard and screen readers get "Important, pressed / not pressed".
 */
export function ImportantToggle({ checked, onChange, disabled = false, size = "sm" }: {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  size?: "sm" | "md"
}) {
  return (
    <button
      type="button"
      aria-pressed={checked}
      aria-label="Important"
      title={checked ? "Important (click to unmark)" : "Mark as important"}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-amber-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
    >
      <Star aria-hidden className={`${size === "md" ? "size-5" : "size-4"} ${checked ? "fill-amber-400 text-amber-500" : ""}`} />
    </button>
  )
}

/** The star shown on an important event or note (text for screen readers, not colour alone). */
export function ImportantStar({ className = "" }: { className?: string }) {
  return <Star role="img" aria-label="Important" className={`size-3.5 shrink-0 fill-amber-400 text-amber-500 ${className}`} />
}

export function StatusText({ status, upcoming }: { status: "planned" | "confirmed"; upcoming?: boolean }) {
  // Text, not colour alone: "Planned" or "Confirmed", with an icon for scanning.
  const Icon = status === "planned" ? CalendarClock : CalendarCheck
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Icon aria-hidden className="size-3.5" />
      {status === "planned" ? (upcoming ? "Planned" : "Planned, date passed") : "Confirmed"}
    </span>
  )
}

type EventStatus = "planned" | "confirmed"
type EventPatch = { event_status?: EventStatus; starts_on?: string; is_important?: boolean; event_channel_id?: string }

/** One event's update: the same node update as any other edit; tasks follow (confirming closes its Confirm task). */
function useEventSave(workspaceId: string, node: Node) {
  const update = useUpdateNode(workspaceId)
  const queryClient = useQueryClient()
  const save = (body: EventPatch) =>
    update.mutate(
      { node, body: { ...body, mode: node.saved_as_draft ? "draft" : "active" } },
      { onSuccess: () => void queryClient.invalidateQueries({ queryKey: taskKey(workspaceId) }) },
    )
  return { save, update }
}

function useCanEdit(workspaceId: string): boolean {
  const workspace = useWorkspace(workspaceId)
  return workspace.data?.role === "admin" || workspace.data?.role === "editor"
}

const STATUS_HINT: Record<EventStatus, string> = {
  planned: "Not happened yet. Its links are dotted until it is confirmed.",
  confirmed: "It happened.",
}

/** The status as a compact semantic badge: text plus icon, never colour alone. */
function StatusBadge({ status, upcoming }: { status: EventStatus; upcoming: boolean }) {
  const Icon = status === "planned" ? CalendarClock : CalendarCheck
  const tone = status === "confirmed" ? "bg-ok/10 text-ok ring-ok/25"
    : upcoming ? "bg-info/10 text-info ring-info/25" : "bg-warn/10 text-warn ring-warn/30"
  return (
    <span className={`inline-flex h-5 items-center gap-1 rounded-[5px] px-1.5 text-[11px] font-medium ring-1 ring-inset ${tone}`}>
      <Icon aria-hidden className="size-3" />
      {status === "planned" ? (upcoming ? "Planned" : "Planned, date passed") : "Confirmed"}
    </span>
  )
}

/**
 * The star in an event's inspector header: editors toggle Important, viewers see it only when it is on.
 */
export function EventImportantButton({ workspaceId, node }: { workspaceId: string; node: Node }) {
  const canEdit = useCanEdit(workspaceId)
  const { save, update } = useEventSave(workspaceId, node)
  const on = node.is_important ?? false
  if (!canEdit) return on ? <span className="grid size-7 place-items-center"><ImportantStar /></span> : null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Important" aria-pressed={on} disabled={update.isPending}
          onClick={() => save({ is_important: !on })}
          className="text-muted-foreground hover:text-amber-500 aria-pressed:bg-transparent aria-pressed:text-amber-500">
          <Star aria-hidden className={on ? "fill-amber-400 text-amber-500" : ""} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{update.isError ? errorMessage(update.error) : on ? "Important (click to unmark)" : "Mark as important"}</TooltipContent>
    </Tooltip>
  )
}

/**
 * An event's own fields as Properties rows: Status (a badge; editors pick planned or confirmed from it), Date
 * (editors change it in place, which moves its Confirm task) and Channel. Each value appears once.
 */
export function EventFields({ workspaceId, node }: { workspaceId: string; node: Node }) {
  const canEdit = useCanEdit(workspaceId)
  const { save, update } = useEventSave(workspaceId, node)
  const status: EventStatus = node.event_status ?? "planned"
  const upcoming = !node.starts_on || node.starts_on >= localTodayIso()
  const channels = useEventChannels(workspaceId)
  const held = node.event_channel_id ? channels.data?.find((channel) => channel.id === node.event_channel_id) : undefined
  const statusLabelId = useId()
  const badge = <StatusBadge status={status} upcoming={upcoming} />
  return (
    <>
      <FieldRow label="Status" labelId={statusLabelId} icon={CircleDot}>
        {canEdit ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" disabled={update.isPending} aria-label={`Status: ${status === "planned" ? "Planned" : "Confirmed"}. Change status`}
                title={STATUS_HINT[status]}
                className="group/status inline-flex items-center gap-0.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60">
                {badge}
                <ChevronDown aria-hidden className="size-3 text-fg-faint group-hover/status:text-foreground" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-60">
              <DropdownMenuRadioGroup value={status} onValueChange={(next) => { if (next !== status) save({ event_status: next as EventStatus }) }}>
                <DropdownMenuRadioItem value="planned">
                  <span className="flex flex-col"><span>Planned</span><span className="text-xs text-muted-foreground">{STATUS_HINT.planned}</span></span>
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="confirmed">
                  <span className="flex flex-col"><span>Confirmed</span><span className="text-xs text-muted-foreground">{STATUS_HINT.confirmed}</span></span>
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : <span title={STATUS_HINT[status]}>{badge}</span>}
      </FieldRow>
      <EventDateRow node={node} canEdit={canEdit} pending={update.isPending} onSave={(day) => save({ starts_on: day })} />
      <InlineChoice<string>
        label="Channel"
        icon={Radio}
        value={node.event_channel_id ?? ""}
        display={held ? <ChannelLabel channel={held} />
          : node.event_channel_id ? <span className="text-muted-foreground">{channels.isPending ? "Loading…" : "Unknown channel"}</span>
          : <MissingValue label="No channel" />}
        choices={[
          ...(channels.data ?? []).filter((channel) => !channel.archived || channel.id === node.event_channel_id)
            .map((channel) => ({ value: channel.id, label: <ChannelLabel channel={channel} /> })),
          { value: "", label: "No channel" },
        ]}
        canEdit={canEdit}
        pending={update.isPending}
        onSelect={(next) => save({ event_channel_id: next || "clear" })}
      />
      {update.isError ? <p role="alert" className="px-0.5 text-xs text-destructive">{errorMessage(update.error)}</p> : null}
    </>
  )
}

/** The event's date, formatted; editors open the date input in place (Enter or leaving it saves, Esc cancels). */
function EventDateRow({ node, canEdit, pending, onSave }: { node: Node; canEdit: boolean; pending: boolean; onSave: (day: string) => void }) {
  const id = useId()
  const [day, setDay] = useState<string | null>(null)
  const commit = () => {
    if (day && day !== node.starts_on) onSave(day)
    setDay(null)
  }
  return (
    <FieldRow label={day === null ? "Date" : <label htmlFor={`${id}-date`}>Date</label>} labelId={`${id}-label`} icon={CalendarDays} editable={canEdit}
      action={canEdit && day === null ? (
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Change date" title="Change date"
          className="size-6 shrink-0 text-muted-foreground opacity-0 group-hover/prop:opacity-100 focus-visible:opacity-100"
          disabled={pending} onClick={() => setDay(node.starts_on ?? "")}>
          <Pencil aria-hidden />
        </Button>
      ) : null}>
      {day !== null ? (
        <Input id={`${id}-date`} type="date" autoFocus className="-my-1 h-7 w-40" value={day} disabled={pending}
          onChange={(event) => setDay(event.target.value)} onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); commit() }
            if (event.key === "Escape") { event.stopPropagation(); setDay(null) }
          }} />
      ) : node.starts_on ? <span className="tabular-nums">{eventDate(node.starts_on)}</span>
        : <MissingValue label="No date" />}
    </FieldRow>
  )
}

/** The latest events linked to this node: upcoming planned ones first, then the most recent. Editors add one here. */
export function LinkedEventsList({ workspaceId, nodeId, nodeTypeId }: { workspaceId: string; nodeId: string; nodeTypeId?: string }) {
  const events = useLinkedEvents(workspaceId, nodeId)
  const channels = useChannelMap(workspaceId)
  const workspace = useWorkspace(workspaceId)
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<{ id: string; display_name: string } | null>(null)
  const queryClient = useQueryClient()
  const openPanel = useOpenEventsPanel()
  const total = events.data?.total ?? 0
  if (!total && !canEdit) return null
  const more = total - (events.data?.items.length ?? 0)
  return (
    <InspectorSection title="Events" icon={CalendarDays} count={total}
      actions={canEdit && nodeTypeId && !adding ? (
        <Button type="button" size="sm" variant="ghost" className="h-6 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground [&_svg]:size-3.5" onClick={() => setAdding(true)}>
          <Plus aria-hidden /> Event
        </Button>
      ) : null}>
      {adding && nodeTypeId ? <AddEventForm workspaceId={workspaceId} nodeId={nodeId} nodeTypeId={nodeTypeId} onDone={() => setAdding(false)} /> : null}
      {total === 0 && !adding ? <InspectorEmpty icon={CalendarDays}>No events yet</InspectorEmpty> : null}
      {total ? (
        <ul className="flex flex-col">
          {events.data!.items.map((event) => {
            const channel = event.event_channel_id ? channels.get(event.event_channel_id) : undefined
            return editingId === event.id ? (
              <li key={event.id} className="py-1">
                <EditEventForm workspaceId={workspaceId} eventId={event.id} linkedTo={nodeId} onDone={() => setEditingId(null)} />
              </li>
            ) : (
              <li key={event.id} className={`group/event relative -mx-2 grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-start gap-x-2.5 rounded-md px-2 py-1.5 transition-colors duration-100 ${canEdit ? "hover:bg-muted/60" : ""}`}>
                {/* The timeline: a marker per event (its channel's icon) on a thin connector line. */}
                <span aria-hidden className="absolute top-7 -bottom-2 left-[1.125rem] w-px bg-border group-last/event:hidden" />
                <span aria-hidden className={`relative z-[1] mt-0.5 grid size-5 place-items-center rounded-full bg-card ring-1 ring-inset ${event.event_status === "planned" ? "ring-border text-fg-faint" : "ring-border text-muted-foreground"}`}>
                  {channel ? <TypeIcon iconKey={channel.icon_key} className="size-3" /> : <span className={`size-1.5 rounded-full ${event.event_status === "planned" ? "border border-fg-faint" : "bg-muted-foreground/70"}`} />}
                </span>
                <Tooltip delayDuration={250}>
                  <TooltipTrigger asChild>
                    <button type="button" className={`min-w-0 rounded text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${openPanel ? "cursor-pointer" : "cursor-default"}`}
                      aria-label={openPanel ? `${event.display_name}: show all events with details` : event.display_name}
                      onClick={() => openPanel?.({ nodeId, nodeTypeId, focusEventId: event.id })}>
                      <span className="flex items-center gap-1">
                        {event.is_important ? <ImportantStar /> : null}
                        <span className="truncate text-[13px] leading-5 font-medium">{event.display_name}</span>
                      </span>
                      <span className="flex flex-wrap items-center gap-x-2 leading-5">
                        {channel ? <span className="text-xs text-muted-foreground">{channelName(channel)}</span> : null}
                        <StatusText status={event.event_status} upcoming={event.upcoming} />
                      </span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="left" align="start" className="max-w-80 p-3 text-left">
                    <EventHoverDetails event={event} channelLabel={channel ? channelName(channel) : undefined} clickable={Boolean(openPanel)} />
                  </TooltipContent>
                </Tooltip>
                <span className="flex shrink-0 items-center gap-0.5">
                  <span className="text-xs leading-5 tabular-nums text-muted-foreground">{eventDate(event.starts_on)}</span>
                  {canEdit ? (
                    <Button type="button" size="icon-sm" variant="ghost" aria-label={`Edit the event "${event.display_name}"`} title="Edit event"
                      className="size-6 text-muted-foreground opacity-0 group-hover/event:opacity-100 focus-visible:opacity-100"
                      onClick={() => setEditingId(event.id)}>
                      <Pencil aria-hidden />
                    </Button>
                  ) : null}
                  {canEdit ? (
                    <Button type="button" size="icon-sm" variant="ghost" aria-label={`Delete the event "${event.display_name}"`} title="Delete event"
                      className="size-6 text-muted-foreground opacity-0 group-hover/event:opacity-100 hover:text-destructive focus-visible:opacity-100"
                      onClick={() => setDeleting({ id: event.id, display_name: event.display_name })}>
                      <Trash2 aria-hidden />
                    </Button>
                  ) : null}
                </span>
              </li>
            )
          })}
        </ul>
      ) : null}
      {more > 0 ? (
        openPanel ? (
          <button type="button" className="pl-[1.875rem] text-left text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            onClick={() => openPanel({ nodeId, nodeTypeId })}>
            Show all {total} events
          </button>
        ) : <p className="pl-[1.875rem] text-xs text-fg-faint">{more} older {more === 1 ? "event" : "events"} not shown.</p>
      ) : total > 0 && openPanel ? (
        <button type="button" className="pl-[1.875rem] text-left text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          onClick={() => openPanel({ nodeId, nodeTypeId })}>
          Open events
        </button>
      ) : null}
      {deleting ? (
        <DeleteEntityDialog workspaceId={workspaceId} node={deleting} open
          onOpenChange={(next) => { if (!next) setDeleting(null) }}
          onDeleted={() => {
            setDeleting(null)
            void queryClient.invalidateQueries({ queryKey: graphKeys.events(workspaceId, nodeId) })
            void queryClient.invalidateQueries({ queryKey: taskKey(workspaceId) })
          }} />
      ) : null}
    </InspectorSection>
  )
}

/**
 * Edit a linked event in place: title, date, status and Important, saved together through the ordinary
 * node update (validated and audited; confirming closes its Confirm task, a new date moves its due date).
 */
export function EditEventForm({ workspaceId, eventId, linkedTo, onDone }: { workspaceId: string; eventId: string; linkedTo?: string; onDone: () => void }) {
  const record = useNode(workspaceId, eventId)
  if (record.isPending) return <p className="text-xs text-muted-foreground">Loading the event…</p>
  if (record.isError) return <p role="alert" className="text-xs text-destructive">{errorMessage(record.error)}</p>
  return <EventForm key={`${record.data.id}:${record.data.version}`} workspaceId={workspaceId} node={record.data} linkedTo={linkedTo} onDone={onDone} />
}

/** The event type's Description field (a built-in long text, key "description"), when the type has one. */
const DESCRIPTION_KEY = "description"
function storedText(node: Node, key: string): string {
  const stored = node.properties[key]
  return stored?.state === "value" && typeof stored.value === "string" ? stored.value : ""
}

/**
 * An event's subject (its label on the graph) and, when the type has one, its description, with one
 * Octopilot button that writes both.
 */
function EventTextFields({ workspaceId, id, title, setTitle, description, setDescription, placeholder, autoFocus = true }: {
  workspaceId: string
  id: string
  title: string
  setTitle: (text: string) => void
  /** null when the event type has no description field. */
  description: string | null
  setDescription: (text: string) => void
  placeholder?: string
  autoFocus?: boolean
}) {
  return (
    <>
      <label htmlFor={`${id}-title`} className="sr-only">Subject</label>
      <div className="flex items-center gap-1">
        <Input id={`${id}-title`} autoFocus={autoFocus} className="h-8" placeholder={placeholder ?? "Subject"} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        <EventRewriteButton workspaceId={workspaceId} subject={title} description={description}
          onChange={(subject, text) => {
            setTitle(subject.slice(0, 200))
            if (text !== null) setDescription(text.slice(0, 10000))
          }} />
      </div>
      {description !== null ? (
        <>
          <label htmlFor={`${id}-description`} className="sr-only">Description</label>
          <Textarea id={`${id}-description`} rows={2} className="min-h-14 text-sm" placeholder="Description (optional)" value={description} maxLength={10000}
            onChange={(e) => setDescription(e.target.value)} />
        </>
      ) : null}
    </>
  )
}

function EventForm({ workspaceId, node, linkedTo, onDone }: { workspaceId: string; node: Node; linkedTo?: string; onDone: () => void }) {
  const id = useId()
  const update = useUpdateNode(workspaceId)
  const queryClient = useQueryClient()
  const [title, setTitle] = useState(node.display_name)
  const [day, setDay] = useState(node.starts_on ?? "")
  const [status, setStatus] = useState<"planned" | "confirmed">(node.event_status ?? "planned")
  const [important, setImportant] = useState(node.is_important ?? false)
  const [channel, setChannel] = useState(node.event_channel_id ?? "")
  const nodeTypes = useNodeTypes(workspaceId)
  const hasDescription = Boolean(nodeTypes.data?.find((type) => type.id === node.type.id)?.properties.some((p) => p.key === DESCRIPTION_KEY))
  const [description, setDescription] = useState(() => storedText(node, DESCRIPTION_KEY))
  const descriptionChanged = hasDescription && description.trim() !== storedText(node, DESCRIPTION_KEY).trim()
  const ready = Boolean(title.trim() && day)
  return (
    <form className="flex flex-col gap-1.5 rounded-md bg-muted/50 p-2.5" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onDone() } }}
      onSubmit={(event) => {
        event.preventDefault()
        if (!ready || update.isPending) return
        update.mutate({ node, body: {
          mode: node.saved_as_draft ? "draft" : "active",
          ...(title.trim() !== node.display_name ? { display_name: title.trim() } : {}),
          ...(day !== node.starts_on ? { starts_on: day } : {}),
          ...(status !== node.event_status ? { event_status: status } : {}),
          ...(important !== (node.is_important ?? false) ? { is_important: important } : {}),
          ...(channel !== (node.event_channel_id ?? "") ? { event_channel_id: channel || "clear" } : {}),
          ...(descriptionChanged ? { properties: { [DESCRIPTION_KEY]: description.trim() ? { state: "value", value: description.trim() } : null } } : {}),
        } }, {
          onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: linkedTo ? graphKeys.events(workspaceId, linkedTo) : graphKeys.allEvents(workspaceId) })
            void queryClient.invalidateQueries({ queryKey: taskKey(workspaceId) })
            onDone()
          },
        })
      }}>
      <EventTextFields workspaceId={workspaceId} id={id} title={title} setTitle={setTitle}
        description={hasDescription ? description : null} setDescription={setDescription} />
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${id}-date`} className="sr-only">Date</label>
        <Input id={`${id}-date`} type="date" className="h-8 w-40" value={day} onChange={(e) => setDay(e.target.value)} />
        <label htmlFor={`${id}-status`} className="sr-only">Status</label>
        <select id={`${id}-status`} className="h-8 rounded-md border bg-background px-2 text-xs" value={status}
          onChange={(e) => setStatus(e.target.value as "planned" | "confirmed")}>
          <option value="planned">Planned</option>
          <option value="confirmed">Happened</option>
        </select>
        <label htmlFor={`${id}-channel`} className="sr-only">Channel</label>
        <ChannelSelect workspaceId={workspaceId} id={`${id}-channel`} value={channel} onChange={setChannel} held={node.event_channel_id} />
        <ImportantToggle checked={important} onChange={setImportant} />
      </div>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={update.isPending || !ready}>Save</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
      {update.isError ? <p role="alert" className="text-xs text-destructive">{errorMessage(update.error)}</p> : null}
    </form>
  )
}

/**
 * A new planned event linked to this record: the event is created through the normal node create
 * (which adds its Confirm task), then linked with the first relationship type that allows it.
 */
function AddEventForm({ workspaceId, nodeId, nodeTypeId, onDone }: { workspaceId: string; nodeId: string; nodeTypeId: string; onDone: () => void }) {
  return <EventCreateForm workspaceId={workspaceId} targets={[{ id: nodeId, nodeTypeId }]} onDone={onDone} className="rounded-md bg-muted/50 p-2.5" />
}

/**
 * Create one event and link it to each target record ("involves"-like relationship the schema allows).
 * Used by a record's + Event (one target) and the graph's right-click Add event… (every selected record).
 */
export function EventCreateForm({ workspaceId, targets, onDone, className = "" }: {
  workspaceId: string
  targets: { id: string; nodeTypeId: string; name?: string }[]
  onDone: () => void
  className?: string
}) {
  const id = useId()
  const nodeTypes = useNodeTypes(workspaceId)
  const relTypes = useRelationshipTypes(workspaceId)
  const createNode = useCreateNode(workspaceId)
  const createRelationship = useCreateRelationship(workspaceId)
  const queryClient = useQueryClient()
  const [title, setTitle] = useState("")
  const [day, setDay] = useState(localTodayIso)
  const [important, setImportant] = useState(false)
  const [channel, setChannel] = useState("")
  const [description, setDescription] = useState("")
  const [linkError, setLinkError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const eventType = nodeTypes.data?.find((type) => type.is_event && !type.archived_at)
  const descriptionDef = eventType?.properties.find((p) => p.key === DESCRIPTION_KEY)
  const choices = targets.map((target) => ({
    target,
    choice: eventType ? relationshipChoices({ nodeTypeId: eventType.id, id: "new" }, { nodeTypeId: target.nodeTypeId, id: target.id }, relTypes.data ?? [])[0] : undefined,
  }))
  const unlinkable = choices.filter((c) => !c.choice)
  const pending = saving || createNode.isPending
  const error = createNode.error
  const problem = !eventType ? "This workspace has no event type." :
    relTypes.data && unlinkable.length === targets.length ? "No relationship type can link an event to these records. Add one under Schema." : null
  // A date in the past or today is something that happened; a later date is planned (and gets a Confirm task).
  const status = day && day > localTodayIso() ? "planned" : "confirmed"

  return (
    <form className={`flex flex-col gap-1.5 ${className}`} onSubmit={(event) => {
      event.preventDefault()
      if (!eventType || !title.trim() || pending || problem) return
      const hasRequired = eventType.properties.some((prop) => prop.required_for_complete)
      setLinkError(null)
      createNode.mutate({
        node_type_key: eventType.key, display_name: title.trim(),
        properties: descriptionDef && description.trim() ? { [DESCRIPTION_KEY]: { state: "value", value: description.trim() } } : {},
        mode: hasRequired ? "draft" : "active", event_status: targets.length > 1 ? status : "planned", ...(day ? { starts_on: day } : {}),
        ...(important ? { is_important: true } : {}),
        ...(channel ? { event_channel_id: channel } : {}),
      }, {
        onSuccess: async (created) => {
          setSaving(true)
          const failed: string[] = []
          for (const { target, choice } of choices) {
            if (!choice) continue
            const forward = choice.direction === "forward"
            try {
              await createRelationship.mutateAsync({
                relationship_type_key: choice.typeKey,
                source_id: forward ? created.id : target.id,
                target_id: forward ? target.id : created.id,
              })
            } catch {
              failed.push(target.name ?? target.id)
            }
            void queryClient.invalidateQueries({ queryKey: graphKeys.events(workspaceId, target.id) })
          }
          void queryClient.invalidateQueries({ queryKey: taskKey(workspaceId) })
          setSaving(false)
          if (failed.length) setLinkError(`The event was created but couldn't be linked to ${failed.join(", ")}.`)
          else onDone()
        },
      })
    }}>
      <EventTextFields workspaceId={workspaceId} id={id} title={title} setTitle={setTitle}
        placeholder={targets.length > 1 ? "What happened, or what is planned?" : "What is planned?"}
        description={descriptionDef ? description : null} setDescription={setDescription} />
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${id}-date`} className="sr-only">Date</label>
        <Input id={`${id}-date`} type="date" className="h-8 w-40" value={day} onChange={(e) => setDay(e.target.value)} />
        <label htmlFor={`${id}-channel`} className="sr-only">Channel</label>
        <ChannelSelect workspaceId={workspaceId} id={`${id}-channel`} value={channel} onChange={setChannel} />
        <ImportantToggle checked={important} onChange={setImportant} />
        <Button type="submit" size="sm" disabled={pending || !title.trim() || Boolean(problem)}>Add event</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
      {targets.length > 1 && day ? (
        <p className="text-xs text-muted-foreground">{status === "planned" ? "Planned: a task to confirm it is created." : "Recorded as happened."}</p>
      ) : null}
      {unlinkable.length && unlinkable.length < targets.length ? (
        <p className="text-xs text-muted-foreground">Not linked (no relationship type allows it): {unlinkable.map((c) => c.target.name ?? c.target.id).join(", ")}</p>
      ) : null}
      {problem ? <p className="text-xs text-muted-foreground">{problem}</p> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{errorMessage(error)}</p> : null}
      {linkError ? <p role="alert" className="text-xs text-destructive">{linkError}</p> : null}
    </form>
  )
}

type LinkedEventItem = NonNullable<ReturnType<typeof useLinkedEvents>["data"]>["items"][number]

/** An event's hover card: subject, date, channel, status, description and the others involved. */
function EventHoverDetails({ event, channelLabel, clickable }: { event: LinkedEventItem; channelLabel?: string; clickable: boolean }) {
  return (
    <span className="flex flex-col gap-1.5">
      <span className="flex items-start gap-1 text-[13px] leading-5 font-semibold">
        {event.is_important ? <ImportantStar className="mt-0.5" /> : null}
        {event.display_name}
      </span>
      <span className="text-xs opacity-80">
        {eventDate(event.starts_on)}
        {channelLabel ? ` · ${channelLabel}` : ""}
        {` · ${event.event_status === "planned" ? (event.upcoming ? "Planned" : "Planned, date passed") : "Confirmed"}`}
      </span>
      {event.description ? <span className="line-clamp-6 text-xs leading-[1.125rem] whitespace-pre-line">{event.description}</span> : null}
      {event.participants?.length ? (
        <span className="text-xs opacity-80">With {event.participants.map((p) => p.display_name).join(", ")}</span>
      ) : null}
      {clickable ? <span className="text-[11px] opacity-60">Click to see all events with details</span> : null}
    </span>
  )
}
