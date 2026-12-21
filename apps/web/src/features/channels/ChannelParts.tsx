import { TypeIcon } from "@/components/TypeIcon"
import { cn } from "@/lib/utils"

import { channelName, useEventChannels, type EventChannel } from "./api"

/** A channel's icon and name ("Meeting", "Call (archived)"). */
export function ChannelLabel({ channel, className }: { channel: EventChannel; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1", className)}>
      <TypeIcon iconKey={channel.icon_key} className="size-3.5" />
      <span>{channelName(channel)}</span>
    </span>
  )
}

/**
 * The channel picker of the event forms: "No channel" plus the active channels in order. `held` is the
 * channel the event already has; when it is archived it stays listed (so the form shows it) but no other
 * archived channel is offered.
 */
export function ChannelSelect({ workspaceId, id, value, onChange, held, className }: {
  workspaceId: string
  id: string
  value: string
  onChange: (value: string) => void
  held?: string | null
  className?: string
}) {
  const channels = useEventChannels(workspaceId)
  const choices = (channels.data ?? []).filter((channel) => !channel.archived || channel.id === held)
  return (
    <select id={id} className={cn("h-8 rounded-md border bg-background px-2 text-xs", className)} value={value}
      disabled={channels.isPending} onChange={(event) => onChange(event.target.value)}>
      <option value="">No channel</option>
      {choices.map((channel) => <option key={channel.id} value={channel.id}>{channelName(channel)}</option>)}
    </select>
  )
}
