import { Link } from "@tanstack/react-router"
import { ChevronRight, ListChecks, Plus, UserCheck, X } from "lucide-react"
import { useId, useState, type FormEvent } from "react"

import { errorMessage } from "@/api/problem"
import { EmptyState, ErrorState, PageSkeleton } from "@/components/states/States"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Page, PageHeader } from "@/components/layout/Page"
import { useNodes } from "@/features/entities/api"
import { useWorkspace } from "@/features/workspaces/api"
import { SelfNodePicker } from "@/features/workspaces/SelfNodeDialog"

import { isOpen, recordPair, taskStatuses, useSaveTask, useTasks, type Task, type TaskInput } from "./api"
import { TaskActions } from "./TaskActions"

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

const linkClass = "underline underline-offset-2"

/** The records a task is about: both records of a possible duplicate, the event to confirm, or the related record. */
function TaskRecords({ workspaceId, task }: { workspaceId: string; task: Task }) {
  const pair = recordPair(task)
  if (pair) return <>
    <span><Link className={linkClass} to="/w/$workspaceId/entities/$nodeId" params={{ workspaceId, nodeId: pair.related.id }}>
      {pair.related.name}</Link> (from the import)</span>
    <span><Link className={linkClass} to="/w/$workspaceId/entities/$nodeId" params={{ workspaceId, nodeId: pair.other.id }}>
      {pair.other.name}</Link> (existing)</span>
  </>
  if (!task.related_node_id) return null
  if (task.kind === "missing_fields") return (
    <Link className={linkClass} to="/w/$workspaceId/entities/$nodeId" params={{ workspaceId, nodeId: task.related_node_id }}>
      {task.related_node_name ?? "Record"}</Link>
  )
  return (
    <span>{task.kind === "confirm_event" ? "Event: " : null}
      <Link className={linkClass} to="/w/$workspaceId/graph" params={{ workspaceId }}
        search={{ focus: task.related_node_id }}>{task.related_node_name ?? "Record"}</Link>
    </span>
  )
}

/** Your own "pick your record" task: any role can pick, since saying who you are is not an edit. */
function PickSelfNode({ workspaceId }: { workspaceId: string }) {
  const workspace = useWorkspace(workspaceId)
  const [open, setOpen] = useState(false)
  if (!workspace.data) return null
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}><UserCheck aria-hidden /> Pick</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <SelfNodePicker workspace={workspace.data} onLater={() => setOpen(false)} laterLabel="Cancel" />
        </DialogContent>
      </Dialog>
    </>
  )
}

function TaskRow({ workspaceId, task, canEdit, onEdit }: {
  workspaceId: string
  task: Task
  canEdit: boolean
  onEdit: () => void
}) {
  return (
    <li className={`flex flex-wrap items-start justify-between gap-3 rounded-lg border bg-card p-3${isOpen(task) ? "" : " opacity-70"}`}>
      <div className="min-w-0 space-y-2 wrap-anywhere">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold">{task.title}</h3>
          <Badge variant={task.status === "done" ? "secondary" : "outline"}>{taskStatuses[task.status]}</Badge>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {task.due_on ? <time dateTime={task.due_on}>{task.due_on}</time> : null}
          <span>{task.assignee_name ?? "Unassigned"}</span>
          <TaskRecords workspaceId={workspaceId} task={task} />
        </div>
        {task.kind === "same_records" && !recordPair(task) && isOpen(task) ? (
          <p className="text-xs text-muted-foreground">Open both records to compare.</p>
        ) : null}
      </div>
      {task.kind === "pick_self_node" ? <PickSelfNode workspaceId={workspaceId} />
        : canEdit ? <TaskActions workspaceId={workspaceId} task={task} onEdit={onEdit} /> : null}
    </li>
  )
}

export function TasksPage({ workspaceId }: { workspaceId: string }) {
  const tasks = useTasks(workspaceId)
  const workspace = useWorkspace(workspaceId)
  const [editing, setEditing] = useState<Task | "new">()
  const [showDone, setShowDone] = useState(false)
  const doneListId = useId()
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const createButton = canEdit ? <Button onClick={() => setEditing("new")}><Plus aria-hidden /> New task</Button> : null
  if (tasks.isPending) return <PageSkeleton />
  if (tasks.isError) return <ErrorState error={tasks.error} onRetry={() => void tasks.refetch()} />

  // To do: open and in progress, at the top. Done (and archived, if listed) below, collapsed by default.
  const todo = tasks.data.filter(isOpen)
  const done = tasks.data.filter((task) => !isOpen(task))
  const row = (task: Task) => (
    <TaskRow key={task.id} workspaceId={workspaceId} task={task} canEdit={canEdit} onEdit={() => setEditing(task)} />
  )

  return (
    <Page>
      <PageHeader title="Tasks" description="A task is a follow-up someone on the team has to do, such as confirming a meeting or filling in missing details. Each task can be assigned to a person and linked to a record in the graph. Some are created for you, for example when an event is planned or an import leaves a field empty."
        actions={tasks.data.length ? createButton : null} />
      {tasks.data.length ? (
        <div className="grid gap-6">
          <section aria-labelledby={`${doneListId}-todo`} className="grid gap-2">
            <h2 id={`${doneListId}-todo`} className="text-sm font-semibold text-muted-foreground">
              To do <span className="tabular">({todo.length})</span>
            </h2>
            {todo.length ? (
              <ul className="grid gap-2">{todo.map(row)}</ul>
            ) : (
              <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                Nothing left to do. Nice work!
              </p>
            )}
          </section>
          {done.length ? (
            <section className="grid gap-2">
              <h2 className="text-sm font-semibold text-muted-foreground">
                <Button type="button" variant="ghost" size="sm" className="-ml-2 gap-1"
                  aria-expanded={showDone} aria-controls={doneListId} onClick={() => setShowDone((v) => !v)}>
                  <ChevronRight aria-hidden className={`transition-transform${showDone ? " rotate-90" : ""}`} />
                  Done ({done.length})
                </Button>
              </h2>
              <div id={doneListId}>{showDone ? <ul className="grid gap-2">{done.map(row)}</ul> : null}</div>
            </section>
          ) : null}
        </div>
      ) : <EmptyState icon={ListChecks} title="No tasks yet" actions={createButton} />}
      {editing && canEdit ? <TaskForm workspaceId={workspaceId} task={editing === "new" ? undefined : editing} close={() => setEditing(undefined)} /> : null}
    </Page>
  )
}
