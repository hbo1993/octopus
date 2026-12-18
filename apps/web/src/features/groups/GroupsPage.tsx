import { Pencil, Plus } from "lucide-react"
import { useRef, useState } from "react"

import { errorMessage, isApiError } from "@/api/problem"
import { ErrorState, PageSkeleton, PermissionDeniedState } from "@/components/states/States"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Page, PageHeader } from "@/components/layout/Page"
import { useWorkspace } from "@/features/workspaces/api"

import { useCreateGroup, useGroups, useUpdateGroup, type GroupDefinition } from "./api"

export function GroupsPage({ workspaceId }: { workspaceId: string }) {
  const workspace = useWorkspace(workspaceId)
  const admin = workspace.data?.role === "admin"
  const groups = useGroups(workspaceId, admin)
  const create = useCreateGroup(workspaceId)
  const update = useUpdateGroup(workspaceId)
  const nameInput = useRef<HTMLInputElement>(null)
  const [editing, setEditing] = useState<GroupDefinition>()
  const pending = create.isPending || update.isPending
  const error = editing ? update.error : create.error
  const [name, setName] = useState("")
  const [orientation, setOrientation] = useState<GroupDefinition["orientation"]>("vertical")

  function resetForm() {
    setEditing(undefined)
    setName("")
    setOrientation("vertical")
    create.reset()
    update.reset()
  }

  function edit(group: GroupDefinition) {
    create.reset()
    update.reset()
    setEditing(group)
    setName(group.name)
    setOrientation(group.orientation)
    nameInput.current?.focus()
  }

  if (workspace.isPending) return <PageSkeleton />
  if (!admin) return <PermissionDeniedState />
  if (groups.isError) return <ErrorState error={groups.error} onRetry={() => void groups.refetch()} />

  return (
    <Page width="narrow">
      <PageHeader title="Groups" description="Groups gather records on the graph, usually by company or team, such as the client and Unit8. A record can belong to several groups. Groups don't replace relationships: who reports to whom is still a link." />
      <form className="grid items-end gap-3 rounded-xl border bg-card p-4 sm:grid-cols-[1fr_auto_auto]"
        onSubmit={(event) => {
          event.preventDefault()
          if (!name.trim() || pending) return
          const body = { name: name.trim(), orientation }
          if (editing) {
            update.mutate({ group: editing, body }, { onSuccess: resetForm })
          } else {
            create.mutate(body, { onSuccess: resetForm })
          }
        }}>
        <label className="grid gap-1.5 text-sm font-medium">
          Group name
          <Input ref={nameInput} value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} />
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
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={pending || !name.trim()}>
            {editing ? <Pencil aria-hidden /> : <Plus aria-hidden />}
            {editing ? "Save changes" : "Create group"}
          </Button>
          {editing ? <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={resetForm}>Cancel</Button> : null}
        </div>
        {error ? <p role="alert" className="text-sm text-destructive sm:col-span-3">
          {isApiError(error) ? error.detail || errorMessage(error) : errorMessage(error)}
          {editing && isApiError(error, "version_conflict") ? (
            <Button type="button" size="sm" variant="ghost" onClick={async () => {
              const latest = (await groups.refetch()).data?.find((group) => group.id === editing.id)
              if (latest) edit(latest)
            }}>Reload group</Button>
          ) : null}
        </p> : null}
      </form>
      {groups.isPending ? <PageSkeleton /> : groups.data?.length ? (
        <ul aria-label="Workspace groups" className="divide-y rounded-xl border bg-card">
          {groups.data.map((group) => (
            <li key={group.id} className="flex items-center justify-between gap-2 px-4 py-3">
              <span className="font-medium">{group.name}</span>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">{group.orientation === "horizontal" ? "Horizontal row" : "Vertical column"}</Badge>
                <Button type="button" size="sm" variant="outline" aria-label={`Edit ${group.name}`}
                  disabled={pending} onClick={() => edit(group)}><Pencil aria-hidden /> Edit</Button>
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted-foreground">No groups have been created yet.</p>}
    </Page>
  )
}
