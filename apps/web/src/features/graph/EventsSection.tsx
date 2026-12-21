import { useQueryClient } from "@tanstack/react-query"
import { localTodayIso } from "@/features/relationships/validity"
import { CalendarCheck, CalendarClock, Pencil, Plus, Star } from "lucide-react"
import { useId, useState } from "react"

import type { Node } from "@/api/types"
import { errorMessage } from "@/api/problem"
import { InlineChoice } from "@/components/layout/InlineChoice"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { RewriteButton } from "@/features/ai/RewriteButton"
import { useChannelMap, useEventChannels } from "@/features/channels/api"
import { ChannelLabel, ChannelSelect } from "@/features/channels/ChannelParts"
import { useCreateNode, useNode, useUpdateNode } from "@/features/entities/api"
import { useNodeTypes, useRelationshipTypes } from "@/features/ontology/api"
import { useCreateRelationship } from "@/features/relationships/api"
import { relationshipChoices } from "@/features/relationships/relationshipChoices"
import { formatDateValue } from "@/features/entities/dates"
import { taskKey } from "@/features/tasks/api"
import { useWorkspace } from "@/features/workspaces/api"

import { graphKeys, useLinkedEvents } from "./api"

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

function StatusText({ status, upcoming }: { status: "planned" | "confirmed"; upcoming?: boolean }) {
  // Text, not colour alone: "Planned" or "Confirmed", with an icon for scanning.
  const Icon = status === "planned" ? CalendarClock : CalendarCheck
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Icon aria-hidden className="size-3.5" />
      {status === "planned" ? (upcoming ? "Planned" : "Planned, date passed") : "Confirmed"}
    </span>
  )
}

/**
 * An event's own status and date. Editors confirm it (which closes its Confirm task) or move it (which moves
 * the task's due date) through the same node update as any other edit. Viewers read it.
 */
export function EventDetails({ workspaceId, node }: { workspaceId: string; node: Node }) {
  const id = useId()
  const workspace = useWorkspace(workspaceId)
  const update = useUpdateNode(workspaceId)
  const queryClient = useQueryClient()
  const [day, setDay] = useState(node.starts_on ?? "")
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const status = node.event_status ?? "planned"
  const mode = node.saved_as_draft ? "draft" : "active"
  const channels = useEventChannels(workspaceId)
  const held = node.event_channel_id ? channels.data?.find((channel) => channel.id === node.event_channel_id) : undefined
  const save = (body: { event_status?: "planned" | "confirmed"; starts_on?: string; is_important?: boolean; event_channel_id?: string }) =>
    update.mutate(
      { node, body: { ...body, mode } },
      { onSuccess: () => void queryClient.invalidateQueries({ queryKey: taskKey(workspaceId) }) },
    )

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-1.5">
      <h3 id={`${id}-title`} className="text-sm font-semibold">Event</h3>
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <span>{eventDate(node.starts_on)}</span>
        <StatusText status={status} upcoming />
        {node.is_important && !canEdit ? <span className="inline-flex items-center gap-1 text-xs"><ImportantStar /> Important</span> : null}
      </p>
      <InlineChoice<string>
        label="Channel"
        value={node.event_channel_id ?? ""}
        display={held ? <ChannelLabel channel={held} />
          : node.event_channel_id ? <span className="text-sm text-muted-foreground">{channels.isPending ? "Loading…" : "Unknown channel"}</span>
          : <span className="text-sm text-muted-foreground">No channel</span>}
        choices={[
          ...(channels.data ?? []).filter((channel) => !channel.archived || channel.id === node.event_channel_id)
            .map((channel) => ({ value: channel.id, label: <ChannelLabel channel={channel} /> })),
          { value: "", label: "No channel" },
        ]}
        canEdit={canEdit}
        pending={update.isPending}
        onSelect={(next) => save({ event_channel_id: next || "clear" })}
      />
      {status === "planned" ? (
        <p className="text-xs text-muted-foreground">Not happened yet. Its links are dotted until it is confirmed.</p>
      ) : null}
      {canEdit ? (
        <div className="flex flex-wrap items-end gap-2">
          <Button type="button" size="sm" variant={status === "planned" ? "default" : "outline"} disabled={update.isPending}
            onClick={() => save({ event_status: status === "planned" ? "confirmed" : "planned" })}>
            {status === "planned" ? "Confirm it happened" : "Mark as planned"}
          </Button>
          <div className="grid gap-1">
            <label htmlFor={`${id}-date`} className="text-xs text-muted-foreground">Date</label>
            <Input id={`${id}-date`} type="date" className="h-8 w-40" value={day} disabled={update.isPending}
              onChange={(event) => setDay(event.target.value)}
              onBlur={() => { if (day && day !== node.starts_on) save({ starts_on: day }) }} />
          </div>
          <ImportantToggle checked={node.is_important ?? false} disabled={update.isPending}
            onChange={(next) => save({ is_important: next })} />
        </div>
      ) : null}
      {update.isError ? <p role="alert" className="text-xs text-destructive">{errorMessage(update.error)}</p> : null}
    </section>
  )
}

/** The latest events linked to this node: upcoming planned ones first, then the most recent. Editors add one here. */
export function LinkedEventsList({ workspaceId, nodeId, nodeTypeId }: { workspaceId: string; nodeId: string; nodeTypeId?: string }) {
  const id = useId()
  const events = useLinkedEvents(workspaceId, nodeId)
  const channels = useChannelMap(workspaceId)
  const workspace = useWorkspace(workspaceId)
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const total = events.data?.total ?? 0
  if (!total && !canEdit) return null
  const more = total - (events.data?.items.length ?? 0)
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <h3 id={`${id}-title`} className="text-sm font-semibold">Events{total ? <span className="ml-1 font-normal text-muted-foreground">{total}</span> : null}</h3>
        {canEdit && nodeTypeId && !adding ? (
          <Button type="button" size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" onClick={() => setAdding(true)}>
            <Plus aria-hidden /> Event
          </Button>
        ) : null}
      </div>
      {adding && nodeTypeId ? <AddEventForm workspaceId={workspaceId} nodeId={nodeId} nodeTypeId={nodeTypeId} onDone={() => setAdding(false)} /> : null}
      {total === 0 && !adding ? <p className="text-xs text-muted-foreground">No events yet.</p> : null}
      {total ? (
        <ul className="flex flex-col gap-1">
          {events.data!.items.map((event) => editingId === event.id ? (
            <li key={event.id}>
              <EditEventForm workspaceId={workspaceId} eventId={event.id} linkedTo={nodeId} onDone={() => setEditingId(null)} />
            </li>
          ) : (
            <li key={event.id} className="group/event -mx-1.5 flex items-center justify-between gap-2 rounded-md px-1.5 py-0.5 text-sm hover:bg-muted/50">
              <span className="min-w-0">
                <span className="flex items-center gap-1">
                  {event.is_important ? <ImportantStar /> : null}
                  <span className="truncate">{event.display_name}</span>
                </span>
                <span className="flex flex-wrap items-center gap-x-2">
                  {event.event_channel_id && channels.get(event.event_channel_id)
                    ? <ChannelLabel channel={channels.get(event.event_channel_id)!} className="text-xs text-muted-foreground" /> : null}
                  <StatusText status={event.event_status} upcoming={event.upcoming} />
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <span className="text-xs tabular-nums text-muted-foreground">{eventDate(event.starts_on)}</span>
                {canEdit ? (
                  <Button type="button" size="icon-sm" variant="ghost" aria-label={`Edit the event "${event.display_name}"`} title="Edit event"
                    className="text-muted-foreground opacity-0 group-hover/event:opacity-100 focus-visible:opacity-100"
                    onClick={() => setEditingId(event.id)}>
                    <Pencil aria-hidden />
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {more > 0 ? <p className="text-xs text-muted-foreground">{more} older {more === 1 ? "event" : "events"} not shown.</p> : null}
    </section>
  )
}

/**
 * Edit a linked event in place: title, date, status and Important, saved together through the ordinary
 * node update (validated and audited; confirming closes its Confirm task, a new date moves its due date).
 */
function EditEventForm({ workspaceId, eventId, linkedTo, onDone }: { workspaceId: string; eventId: string; linkedTo: string; onDone: () => void }) {
  const record = useNode(workspaceId, eventId)
  if (record.isPending) return <p className="text-xs text-muted-foreground">Loading the event…</p>
  if (record.isError) return <p role="alert" className="text-xs text-destructive">{errorMessage(record.error)}</p>
  return <EventForm key={`${record.data.id}:${record.data.version}`} workspaceId={workspaceId} node={record.data} linkedTo={linkedTo} onDone={onDone} />
}

function EventForm({ workspaceId, node, linkedTo, onDone }: { workspaceId: string; node: Node; linkedTo: string; onDone: () => void }) {
  const id = useId()
  const update = useUpdateNode(workspaceId)
  const queryClient = useQueryClient()
  const [title, setTitle] = useState(node.display_name)
  const [day, setDay] = useState(node.starts_on ?? "")
  const [status, setStatus] = useState<"planned" | "confirmed">(node.event_status ?? "planned")
  const [important, setImportant] = useState(node.is_important ?? false)
  const [channel, setChannel] = useState(node.event_channel_id ?? "")
  const ready = Boolean(title.trim() && day)
  return (
    <form className="flex flex-col gap-1.5 rounded-md border p-2" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onDone() } }}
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
        } }, {
          onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: graphKeys.events(workspaceId, linkedTo) })
            void queryClient.invalidateQueries({ queryKey: taskKey(workspaceId) })
            onDone()
          },
        })
      }}>
      <label htmlFor={`${id}-title`} className="sr-only">Event title</label>
      <div className="flex items-center gap-1">
        <Input id={`${id}-title`} autoFocus className="h-8" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        <RewriteButton workspaceId={workspaceId} kind="event" value={title} onChange={(text) => setTitle(text.slice(0, 200))} />
      </div>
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
  return <EventCreateForm workspaceId={workspaceId} targets={[{ id: nodeId, nodeTypeId }]} onDone={onDone} className="rounded-md border p-2" />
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
  const [linkError, setLinkError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const eventType = nodeTypes.data?.find((type) => type.is_event && !type.archived_at)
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
        node_type_key: eventType.key, display_name: title.trim(), properties: {},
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
      <label htmlFor={`${id}-title`} className="sr-only">Event title</label>
      <div className="flex items-center gap-1">
        <Input id={`${id}-title`} autoFocus className="h-8" placeholder={targets.length > 1 ? "What happened, or what is planned?" : "What is planned?"} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        <RewriteButton workspaceId={workspaceId} kind="event" value={title} onChange={(text) => setTitle(text.slice(0, 200))} />
      </div>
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
