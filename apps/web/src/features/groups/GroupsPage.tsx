import { Plus } from "lucide-react"
import { useState } from "react"

import { errorMessage, isApiError } from "@/api/problem"
import { ErrorState, PageSkeleton, PermissionDeniedState } from "@/components/states/States"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useWorkspace } from "@/features/workspaces/api"

import { useCreateGroup, useGroups, type GroupDefinition } from "./api"

export function GroupsPage({ workspaceId }: { workspaceId: string }) {
  const workspace = useWorkspace(workspaceId)
  const admin = workspace.data?.role === "admin"
  const groups = useGroups(workspaceId, admin)
  const create = useCreateGroup(workspaceId)
  const [name, setName] = useState("")
  const [orientation, setOrientation] = useState<GroupDefinition["orientation"]>("vertical")

  if (workspace.isPending) return <PageSkeleton />
  if (!admin) return <PermissionDeniedState />
  if (groups.isError) return <ErrorState error={groups.error} onRetry={() => void groups.refetch()} />

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-6 px-6 py-8">
      <h1 className="text-3xl font-bold tracking-tight">Groups</h1>
      <form className="grid items-end gap-3 rounded-xl border bg-card p-4 sm:grid-cols-[1fr_auto_auto]"
        onSubmit={(event) => {
          event.preventDefault()
          if (!name.trim() || create.isPending) return
          create.mutate({ name: name.trim(), orientation }, { onSuccess: () => setName("") })
        }}>
        <label className="grid gap-1.5 text-sm font-medium">
          Group name
          <Input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} />
        </label>
        <div className="grid gap-1.5 text-sm font-medium">
          <span id="group-orientation-label">Orientation</span>
          <Select value={orientation} onValueChange={(value) => setOrientation(value === "horizontal" ? "horizontal" : "vertical")}>
            <SelectTrigger aria-labelledby="group-orientation-label"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="vertical">Vertical column</SelectItem>
              <SelectItem value="horizontal">Horizontal row</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button type="submit" size="sm" disabled={create.isPending || !name.trim()}><Plus aria-hidden /> Create group</Button>
        {create.error ? <p role="alert" className="text-sm text-destructive sm:col-span-3">
          {isApiError(create.error) ? create.error.detail || errorMessage(create.error) : errorMessage(create.error)}
        </p> : null}
      </form>
      {groups.isPending ? <PageSkeleton /> : groups.data?.length ? (
        <ul aria-label="Workspace groups" className="divide-y rounded-xl border bg-card">
          {groups.data.map((group) => (
            <li key={group.id} className="flex items-center justify-between gap-2 px-4 py-3">
              <span className="font-medium">{group.name}</span>
              <Badge variant="outline">{group.orientation === "horizontal" ? "Horizontal row" : "Vertical column"}</Badge>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted-foreground">No groups have been created yet.</p>}
    </div>
  )
}
