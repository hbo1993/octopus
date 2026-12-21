import { ArrowDown, ArrowUp, Archive, ArchiveRestore, Pencil, Plus } from "lucide-react"
import { useId, useState, type FormEvent } from "react"

import { errorMessage } from "@/api/problem"
import { TypeIcon } from "@/components/TypeIcon"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { IconPicker } from "@/features/ontology/IconPicker"

import {
  useCreateEventChannel,
  useEventChannels,
  useReorderEventChannels,
  useUpdateEventChannel,
  type ChannelIconKey,
  type EventChannel,
} from "./api"

/**
 * The workspace's event channels (Meeting, Call, Email, ...): how an event happened. Everyone sees the list;
 * administrators add, rename, re-icon, reorder and archive them. Archiving keeps the channel on the events
 * that hold it; it just can't be chosen any more.
 */
export function EventChannelsSection({ workspaceId, admin }: { workspaceId: string; admin: boolean }) {
  const id = useId()
  const channels = useEventChannels(workspaceId)
  const reorder = useReorderEventChannels(workspaceId)
  const archive = useUpdateEventChannel(workspaceId)
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const list = channels.data ?? []

  const move = (index: number, by: -1 | 1) => {
    const ids = list.map((channel) => channel.id)
    const [moved] = ids.splice(index, 1)
    ids.splice(index + by, 0, moved!)
    reorder.mutate(ids)
  }
  const error = reorder.error ?? archive.error

  return (
    <section aria-labelledby={`${id}-title`} className="mt-8 flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h2 id={`${id}-title`} className="text-base font-semibold">Event channels</h2>
        <span className="flex-1" />
        {admin && !adding ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}><Plus aria-hidden /> Add channel</Button>
        ) : null}
      </div>
      <p className="text-sm text-muted-foreground">
        How an event happened, such as a meeting, a call or an email. Events with a channel show on the graph by default,
        drawn with the channel&apos;s icon.{admin ? "" : " Only administrators can change them."}
      </p>
      {adding ? <ChannelForm workspaceId={workspaceId} onDone={() => setAdding(false)} /> : null}
      {channels.isPending ? <p className="text-sm text-muted-foreground">Loading channels…</p> : null}
      {channels.isError ? (
        <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
          {errorMessage(channels.error)}
          <Button type="button" size="sm" variant="ghost" onClick={() => void channels.refetch()}>Retry</Button>
        </div>
      ) : null}
      {channels.isSuccess && list.length === 0 ? <p className="text-sm text-muted-foreground">No channels yet.</p> : null}
      {list.length ? (
        <ul aria-label="Event channels" className="flex flex-col divide-y rounded-xl border bg-card">
          {list.map((channel, index) => editingId === channel.id ? (
            <li key={channel.id} className="p-3">
              <ChannelForm workspaceId={workspaceId} channel={channel} onDone={() => setEditingId(null)} />
            </li>
          ) : (
            <li key={channel.id} aria-label={channel.name} className="flex items-center gap-2 px-3 py-2 text-sm">
              <TypeIcon iconKey={channel.icon_key} className={channel.archived ? "text-muted-foreground" : ""} />
              <span className={channel.archived ? "text-muted-foreground" : ""}>{channel.name}</span>
              {channel.archived ? <Badge variant="outline">Archived</Badge> : null}
              <span className="flex-1" />
              {admin ? (
                <span className="flex items-center gap-0.5">
                  <Button type="button" size="icon-sm" variant="ghost" aria-label={`Move ${channel.name} up`} title="Move up"
                    disabled={index === 0 || reorder.isPending} onClick={() => move(index, -1)}><ArrowUp aria-hidden /></Button>
                  <Button type="button" size="icon-sm" variant="ghost" aria-label={`Move ${channel.name} down`} title="Move down"
                    disabled={index === list.length - 1 || reorder.isPending} onClick={() => move(index, 1)}><ArrowDown aria-hidden /></Button>
                  <Button type="button" size="icon-sm" variant="ghost" aria-label={`Edit ${channel.name}`} title="Rename or change icon"
                    onClick={() => setEditingId(channel.id)}><Pencil aria-hidden /></Button>
                  <Button type="button" size="icon-sm" variant="ghost" disabled={archive.isPending}
                    aria-label={channel.archived ? `Restore ${channel.name}` : `Archive ${channel.name}`}
                    title={channel.archived ? "Restore" : "Archive (events keep it)"}
                    onClick={() => archive.mutate({ channel, body: { archived: !channel.archived } })}>
                    {channel.archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{errorMessage(error)}</p> : null}
    </section>
  )
}

function ChannelForm({ workspaceId, channel, onDone }: { workspaceId: string; channel?: EventChannel; onDone: () => void }) {
  const id = useId()
  const create = useCreateEventChannel(workspaceId)
  const update = useUpdateEventChannel(workspaceId)
  const mutation = channel ? update : create
  const [name, setName] = useState(channel?.name ?? "")
  const [icon, setIcon] = useState<ChannelIconKey>(channel?.icon_key ?? "circle")

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!name.trim() || mutation.isPending) return
    if (channel) {
      const body = {
        ...(name.trim() !== channel.name ? { name: name.trim() } : {}),
        ...(icon !== channel.icon_key ? { icon_key: icon } : {}),
      }
      if (!Object.keys(body).length) return onDone()
      update.mutate({ channel, body }, { onSuccess: onDone })
    } else {
      create.mutate({ name: name.trim(), icon_key: icon }, { onSuccess: onDone })
    }
  }

  return (
    <form onSubmit={submit} aria-label={channel ? `Edit ${channel.name}` : "New channel"}
      className="grid gap-2 rounded-xl border bg-card p-3 sm:grid-cols-[1fr_auto] sm:items-start">
      <label className="grid gap-1 text-xs font-medium">
        Channel name
        <Input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} autoFocus />
      </label>
      <div className="grid gap-1 text-xs font-medium">
        <label htmlFor={`${id}-icon`}>Icon</label>
        {/* A channel always has an icon: "No icon" falls back to the plain circle. */}
        <IconPicker id={`${id}-icon`} value={icon} onChange={(next) => setIcon((next ?? "circle") as ChannelIconKey)} />
      </div>
      <div className="flex gap-1 sm:col-span-2">
        <Button type="submit" size="sm" disabled={mutation.isPending || !name.trim()}>{channel ? "Save" : "Add"}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={mutation.isPending} onClick={onDone}>Cancel</Button>
      </div>
      {mutation.error ? <p role="alert" className="text-sm text-destructive sm:col-span-2">{errorMessage(mutation.error)}</p> : null}
    </form>
  )
}
