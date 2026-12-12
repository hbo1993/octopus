import { X } from "lucide-react"
import { Link } from "@tanstack/react-router"

import { errorMessage } from "@/api/problem"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useWorkspace } from "@/features/workspaces/api"

import { useGroups } from "./api"

export function GroupPicker({ workspaceId, value, onChange }: {
  workspaceId: string
  value: string[]
  onChange: (groups: string[]) => void
}) {
  const groups = useGroups(workspaceId)
  const workspace = useWorkspace(workspaceId)
  const selected = new Set(value.map((name) => name.toLowerCase()))
  const available = (groups.data ?? []).filter((group) => !selected.has(group.name.toLowerCase()))

  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1.5 text-sm font-medium">Groups</legend>
      {value.length > 0 ? (
        <ul aria-label="Assigned groups" className="flex flex-wrap gap-2">
          {value.map((name, index) => (
            <li key={name} className="flex items-center gap-1 rounded-md border bg-card px-2 text-sm">
              <span>{name}</span>
              {index === 0 ? <span className="ml-1 text-xs text-muted-foreground">Primary</span> : (
                <Button type="button" variant="ghost" size="sm" aria-label={`Make ${name} primary`}
                  onClick={() => onChange([name, ...value.filter((_, i) => i !== index)])}>Make primary</Button>
              )}
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${name}`}
                onClick={() => onChange(value.filter((_, i) => i !== index))}><X aria-hidden /></Button>
            </li>
          ))}
        </ul>
      ) : null}
      {groups.isPending ? <p role="status" className="text-xs text-muted-foreground">Loading groups…</p> : null}
      {groups.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(groups.error)}</p> : null}
      {available.length > 0 ? (
        <Select value="" onValueChange={(id) => {
          const group = available.find((item) => item.id === id)
          if (group) onChange([...value, group.name])
        }}>
          <SelectTrigger aria-label="Add group" className="min-w-40"><SelectValue placeholder="Add group" /></SelectTrigger>
          <SelectContent position="popper" align="start">
            {available.map((group) => <SelectItem key={group.id} value={group.id}>{group.name}</SelectItem>)}
          </SelectContent>
        </Select>
      ) : null}
      {groups.data?.length === 0 ? <p className="text-sm text-muted-foreground">No workspace groups yet.</p> : null}
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {value.length > 1 ? <span>The primary group determines where this entity appears in the graph.</span> : null}
        {workspace.data?.role === "admin" ? (
          <Link to="/w/$workspaceId/admin/groups" params={{ workspaceId }} className="underline underline-offset-2">Manage groups</Link>
        ) : null}
      </div>
    </fieldset>
  )
}
