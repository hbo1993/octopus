import { useQueryClient } from "@tanstack/react-query"
import { CalendarCheck, CalendarClock, Plus } from "lucide-react"
import { useId, useState } from "react"

import type { Node } from "@/api/types"
import { errorMessage } from "@/api/problem"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useCreateNode, useUpdateNode } from "@/features/entities/api"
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
  const save = (body: { event_status?: "planned" | "confirmed"; starts_on?: string }) =>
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
      </p>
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
  const workspace = useWorkspace(workspaceId)
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const [adding, setAdding] = useState(false)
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
          {events.data!.items.map((event) => (
            <li key={event.id} className="flex items-baseline justify-between gap-2 text-sm">
              <span className="min-w-0">
                <span className="block truncate">{event.display_name}</span>
                <StatusText status={event.event_status} upcoming={event.upcoming} />
              </span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{eventDate(event.starts_on)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {more > 0 ? <p className="text-xs text-muted-foreground">{more} older {more === 1 ? "event" : "events"} not shown.</p> : null}
    </section>
  )
}

/**
 * A new planned event linked to this record: the event is created through the normal node create
 * (which adds its Confirm task), then linked with the first relationship type that allows it.
 */
function AddEventForm({ workspaceId, nodeId, nodeTypeId, onDone }: { workspaceId: string; nodeId: string; nodeTypeId: string; onDone: () => void }) {
  const id = useId()
  const nodeTypes = useNodeTypes(workspaceId)
  const relTypes = useRelationshipTypes(workspaceId)
  const createNode = useCreateNode(workspaceId)
  const createRelationship = useCreateRelationship(workspaceId)
  const queryClient = useQueryClient()
  const [title, setTitle] = useState("")
  const [day, setDay] = useState("")
  const eventType = nodeTypes.data?.find((type) => type.is_event && !type.archived_at)
  const choice = eventType ? relationshipChoices({ nodeTypeId: eventType.id, id: "new" }, { nodeTypeId, id: nodeId }, relTypes.data ?? [])[0] : undefined
  const pending = createNode.isPending || createRelationship.isPending
  const error = createNode.error ?? createRelationship.error
  const problem = !eventType ? "This workspace has no event type." :
    relTypes.data && !choice ? "No relationship type can link an event to this record. Add one under Schema." : null

  return (
    <form className="flex flex-col gap-1.5 rounded-md border p-2" onSubmit={(event) => {
      event.preventDefault()
      if (!eventType || !choice || !title.trim() || pending) return
      const hasRequired = eventType.properties.some((prop) => prop.required_for_complete)
      createNode.mutate({
        node_type_key: eventType.key, display_name: title.trim(), properties: {},
        mode: hasRequired ? "draft" : "active", event_status: "planned", ...(day ? { starts_on: day } : {}),
      }, {
        onSuccess: (created) => {
          const forward = choice.direction === "forward"
          createRelationship.mutate({
            relationship_type_key: choice.typeKey,
            source_id: forward ? created.id : nodeId,
            target_id: forward ? nodeId : created.id,
          }, {
            onSuccess: () => {
              void queryClient.invalidateQueries({ queryKey: graphKeys.events(workspaceId, nodeId) })
              void queryClient.invalidateQueries({ queryKey: taskKey(workspaceId) })
              onDone()
            },
          })
        },
      })
    }}>
      <label htmlFor={`${id}-title`} className="sr-only">Event title</label>
      <Input id={`${id}-title`} autoFocus className="h-8" placeholder="What is planned?" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${id}-date`} className="sr-only">Date</label>
        <Input id={`${id}-date`} type="date" className="h-8 w-40" value={day} onChange={(e) => setDay(e.target.value)} />
        <Button type="submit" size="sm" disabled={pending || !title.trim() || Boolean(problem)}>Add event</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
      {problem ? <p className="text-xs text-muted-foreground">{problem}</p> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{errorMessage(error)}</p> : null}
    </form>
  )
}
