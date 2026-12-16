import { useQueryClient } from "@tanstack/react-query"
import { CalendarCheck, CalendarClock } from "lucide-react"
import { useId, useState } from "react"

import type { Node } from "@/api/types"
import { errorMessage } from "@/api/problem"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useUpdateNode } from "@/features/entities/api"
import { formatDateValue } from "@/features/entities/dates"
import { taskKey } from "@/features/tasks/api"
import { useWorkspace } from "@/features/workspaces/api"

import { useLinkedEvents } from "./api"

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

/** The latest events linked to this node: upcoming planned ones first, then the most recent. */
export function LinkedEventsList({ workspaceId, nodeId }: { workspaceId: string; nodeId: string }) {
  const id = useId()
  const events = useLinkedEvents(workspaceId, nodeId)
  if (!events.data?.total) return null
  const more = events.data.total - events.data.items.length
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-1.5">
      <h3 id={`${id}-title`} className="text-sm font-semibold">Events</h3>
      <ul className="flex flex-col gap-1.5">
        {events.data.items.map((event) => (
          <li key={event.id} className="flex flex-col rounded-md border px-2 py-1.5 text-sm">
            <span className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="font-medium">{event.display_name}</span>
              <span className="text-xs tabular-nums text-muted-foreground">{eventDate(event.starts_on)}</span>
            </span>
            <StatusText status={event.event_status} upcoming={event.upcoming} />
          </li>
        ))}
      </ul>
      {more > 0 ? <p className="text-xs text-muted-foreground">{more} older {more === 1 ? "event" : "events"} not shown.</p> : null}
    </section>
  )
}
