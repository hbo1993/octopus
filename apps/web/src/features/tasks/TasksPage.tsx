import { Link } from "@tanstack/react-router"
import { ListChecks, Plus, X } from "lucide-react"
import { useState, type FormEvent } from "react"

import { errorMessage } from "@/api/problem"
import { EmptyState, ErrorState, PageSkeleton } from "@/components/states/States"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Page, PageHeader } from "@/components/layout/Page"
import { useNodes } from "@/features/entities/api"
import { useWorkspace } from "@/features/workspaces/api"

import { taskStatuses, useSaveTask, useTasks, type Task, type TaskInput } from "./api"

type Entity = { id: string; name: string }
const entity = (id?: string | null, name?: string | null): Entity | undefined => id ? { id, name: name ?? "Entity" } : undefined

function TaskEntityPicker({ workspaceId, label, value, onChange }: {
  workspaceId: string
  label: string
  value?: Entity
  onChange: (value?: Entity) => void
}) {
  const [search, setSearch] = useState("")
  const q = search.trim()
  const matches = useNodes(workspaceId, { q, type: null, includeArchived: false }, { enabled: q.length > 0 })
  const results = matches.data?.pages.flatMap((page) => page.items) ?? []

  return (
    <fieldset className="grid gap-2 rounded-lg border p-2">
      <legend className="px-1 text-sm font-medium">{label}</legend>
      {value ? (
        <div className="flex items-center justify-between gap-2 rounded bg-muted px-2 py-1 text-sm">
          {value.name}
          <Button type="button" size="icon-xs" variant="ghost" aria-label={`Clear ${label.toLowerCase()}`}
            onClick={() => onChange(undefined)}><X aria-hidden /></Button>
        </div>
      ) : (
        <>
          <Input aria-label={`Search ${label.toLowerCase()}`} type="search" value={search}
            onChange={(event) => setSearch(event.currentTarget.value)} placeholder="Search entities" maxLength={200} />
          {q ? <div className="max-h-40 overflow-auto">
            {matches.isPending ? <p role="status" className="text-xs">Searching…</p> :
              matches.isError ? <Button size="xs" variant="outline" type="button" onClick={() => void matches.refetch()}>Retry search</Button> :
              results.length ? results.map((result) => (
                <Button className="w-full justify-start" key={result.id} size="sm" variant="ghost" type="button"
                  onClick={() => { onChange({ id: result.id, name: result.display_name }); setSearch("") }}>
                  {result.display_name}
                </Button>
              )) : <p className="px-2 text-xs">No matching entities.</p>}
            {matches.hasNextPage ? <Button type="button" size="xs" variant="ghost" disabled={matches.isFetchingNextPage}
              onClick={() => void matches.fetchNextPage()}>More results</Button> : null}
          </div> : null}
        </>
      )}
    </fieldset>
  )
}

function TaskForm({ workspaceId, task, close }: { workspaceId: string; task?: Task; close: () => void }) {
  const save = useSaveTask(workspaceId)
  const [title, setTitle] = useState(task?.title ?? "")
  const [status, setStatus] = useState<keyof typeof taskStatuses>(task?.status ?? "open")
  const [due, setDue] = useState(task?.due_on ?? "")
  const [assignee, setAssignee] = useState(entity(task?.assignee_id, task?.assignee_name))
  const [related, setRelated] = useState(entity(task?.related_node_id, task?.related_node_name))

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!title.trim() || save.isPending) return
    const body: TaskInput = {
      title: title.trim(), status, due_on: due || null, assignee_id: assignee?.id ?? null, related_node_id: related?.id ?? null,
    }
    save.mutate({ task, body }, { onSuccess: close })
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) close() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{task ? "Edit task" : "New task"}</DialogTitle>
          <DialogDescription>Choose an assignee and link the task to a graph record.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-3">
          <label className="grid gap-1 text-sm font-medium">Title
            <Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} required />
          </label>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1 text-sm font-medium">Due date
              <Input type="date" value={due} onChange={(event) => setDue(event.target.value)} />
            </label>
            <label className="grid gap-1 text-sm font-medium">Status
              <select className="h-8 rounded-md border bg-background px-2" value={status}
                onChange={(event) => setStatus(event.target.value as keyof typeof taskStatuses)}>
                {Object.entries(taskStatuses).filter(([value]) => value !== "archived" || Boolean(task))
                  .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
          <TaskEntityPicker workspaceId={workspaceId} label="Assignee" value={assignee} onChange={setAssignee} />
          <TaskEntityPicker workspaceId={workspaceId} label="Related entity" value={related} onChange={setRelated} />
          {save.error ? <p role="alert" className="text-sm text-destructive">{errorMessage(save.error)}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={close}>Cancel</Button>
            <Button type="submit" disabled={!title.trim() || save.isPending}>
              {save.isPending ? "Saving…" : task ? "Save task" : "Create task"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function TasksPage({ workspaceId }: { workspaceId: string }) {
  const tasks = useTasks(workspaceId)
  const workspace = useWorkspace(workspaceId)
  const [editing, setEditing] = useState<Task | "new">()
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const createButton = canEdit ? <Button onClick={() => setEditing("new")}><Plus aria-hidden /> New task</Button> : null
  if (tasks.isPending) return <PageSkeleton />
  if (tasks.isError) return <ErrorState error={tasks.error} onRetry={() => void tasks.refetch()} />

  return (
    <Page>
      <PageHeader title="Tasks" description="A task is a follow-up someone on the team has to do, such as confirming a meeting or filling in missing details. Each task can be assigned to a person and linked to a record in the graph. Some are created for you, for example when an event is planned or an import leaves a field empty."
        actions={tasks.data.length ? createButton : null} />
      {tasks.data.length ? (
        <ul className="grid gap-2">
          {tasks.data.map((task) => (
            <li key={task.id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border bg-card p-3">
              <div className="min-w-0 space-y-2 wrap-anywhere">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold">{task.title}</h2>
                  <Badge variant={task.status === "done" ? "secondary" : "outline"}>{taskStatuses[task.status]}</Badge>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  {task.due_on ? <time dateTime={task.due_on}>{task.due_on}</time> : null}
                  <span>{task.assignee_name ?? "Unassigned"}</span>
                  {task.related_node_id ? (
                    <Link className="underline underline-offset-2" to="/w/$workspaceId/graph" params={{ workspaceId }}
                      search={{ focus: task.related_node_id }}>{task.related_node_name}</Link>
                  ) : null}
                </div>
              </div>
              {canEdit ? <Button variant="outline" size="sm" onClick={() => setEditing(task)} aria-label={`Edit ${task.title}`}>Edit</Button> : null}
            </li>
          ))}
        </ul>
      ) : <EmptyState icon={ListChecks} title="No tasks yet" actions={createButton} />}
      {editing && canEdit ? <TaskForm workspaceId={workspaceId} task={editing === "new" ? undefined : editing} close={() => setEditing(undefined)} /> : null}
    </Page>
  )
}
