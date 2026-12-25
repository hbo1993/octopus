import { useQuery, useQueryClient } from "@tanstack/react-query"
import { localTodayIso } from "@/features/relationships/validity"
import { CalendarCheck, CalendarPlus, Check, Flag, GitMerge, Pencil, TextCursorInput, Trash2, X } from "lucide-react"
import { useId, useState, type FormEvent } from "react"

import type { PropertyDef } from "@/api/types"
import { errorMessage, isApiError } from "@/api/problem"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useMembers } from "@/features/admin/api"
import { DeleteEntityDialog } from "@/features/entities/DeleteEntityDialog"
import { nodeQuery, useNode, useUpdateNode } from "@/features/entities/api"
import { sortDefs } from "@/features/entities/defs"
import { draftFromServer, validateDraft, type Draft } from "@/features/entities/draft"
import { PropertyField } from "@/features/entities/PropertyField"
import { useNodeTypes } from "@/features/ontology/api"

import { isOpen, recordPair, resolveErrorMessage, taskKey, useResolveTask, type Task } from "./api"

/**
 * The answer that completes a task, by kind, for editors and admins: Done (general), Confirm event or Done
 * (confirm_event), Same or Different (same_records), Fill in (missing_fields), Add event or milestone, or Done
 * to close it without adding (add_dated). The pencil edits the task itself.
 */
export function TaskActions({ workspaceId, task, onEdit }: { workspaceId: string; task: Task; onEdit: () => void }) {
  const resolve = useResolveTask(workspaceId)
  const [dialog, setDialog] = useState<"merge" | "fill" | "add" | "delete">()
  const queryClient = useQueryClient()
  const eventId = task.kind === "confirm_event" ? (task.event_id ?? task.related_node_id) : null
  const pair = recordPair(task)
  const open = isOpen(task)
  const busy = resolve.isPending
  const done = (
    <Button size="sm" variant={task.kind === "general" ? "outline" : "ghost"} disabled={busy}
      aria-label={`Mark "${task.title}" done`} onClick={() => resolve.mutate({ task, body: { answer: "done" } })}>
      <Check aria-hidden /> Done
    </Button>
  )

  const deleteEvent = eventId ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button size="icon-sm" variant="ghost" disabled={busy} aria-label={`Delete the event "${task.related_node_name ?? task.title}"`}
          onClick={() => setDialog("delete")}><Trash2 aria-hidden /></Button>
      </TooltipTrigger>
      <TooltipContent>{open ? "Delete event (it won't happen)" : "Delete event"}</TooltipContent>
    </Tooltip>
  ) : null

  let primary: React.ReactNode
  if (!open) {
    // A closed confirmation task still leads to its event, which can be deleted from here.
    primary = deleteEvent
  } else {
    if (task.kind === "confirm_event" && eventId) {
      primary = <>
        <ConfirmEventButton workspaceId={workspaceId} task={task} disabled={busy} />
        {done}
        {deleteEvent}
      </>
    } else if (pair) {
      primary = <>
        <Button size="sm" variant="outline" disabled={busy} aria-label={`"${pair.related.name}" and "${pair.other.name}" are the same`}
          onClick={() => setDialog("merge")}><GitMerge aria-hidden /> Same</Button>
        <Button size="sm" variant="outline" disabled={busy} aria-label={`"${pair.related.name}" and "${pair.other.name}" are different`}
          onClick={() => resolve.mutate({ task, body: { answer: "different" } })}><X aria-hidden /> Different</Button>
      </>
    } else if (task.kind === "add_dated" && task.draft) {
      const what = task.draft.record_kind
      primary = <>
        <Button size="sm" variant="outline" disabled={busy} aria-label={`Add the ${what} "${task.draft.name}"`}
          onClick={() => setDialog("add")}>
          {what === "milestone" ? <Flag aria-hidden /> : <CalendarPlus aria-hidden />} Add {what}
        </Button>
        {done}
      </>
    } else if (task.kind === "missing_fields" && task.related_node_id && task.missing_keys.length) {
      primary = <Button size="sm" variant="outline" aria-label={`Fill in the missing fields of "${task.related_node_name ?? "the record"}"`}
        onClick={() => setDialog("fill")}><TextCursorInput aria-hidden /> Fill in</Button>
    } else {
      primary = done
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      {dialog === "delete" && eventId ? (
        <DeleteEntityDialog workspaceId={workspaceId}
          node={{ id: eventId, display_name: task.related_node_name ?? task.title.replace(/^Confirm: /, "") }}
          open onOpenChange={(next) => { if (!next) setDialog(undefined) }}
          onDeleted={() => { setDialog(undefined); void queryClient.invalidateQueries({ queryKey: taskKey(workspaceId) }) }} />
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-1">
        {primary}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button size="icon-sm" variant="ghost" onClick={onEdit} aria-label={`Edit "${task.title}"`}>
              <Pencil aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Edit title, due date or assignee</TooltipContent>
        </Tooltip>
      </div>
      {resolve.isError ? <p role="alert" className="max-w-xs text-right text-xs text-destructive">{resolveErrorMessage(resolve.error)}</p> : null}
      {dialog === "merge" && pair ? (
        <MergeDialog workspaceId={workspaceId} task={task} pair={pair} close={() => setDialog(undefined)} />
      ) : null}
      {dialog === "add" && task.draft ? (
        <AddDatedDialog workspaceId={workspaceId} task={task} draft={task.draft} close={() => setDialog(undefined)} />
      ) : null}
      {dialog === "fill" && task.related_node_id ? (
        <FillFieldsDialog workspaceId={workspaceId} task={task} nodeId={task.related_node_id} close={() => setDialog(undefined)} />
      ) : null}
    </div>
  )
}

/** Confirms the event through the ordinary node update (as on the event's own panel); the server closes its task. */
function ConfirmEventButton({ workspaceId, task, disabled }: { workspaceId: string; task: Task; disabled: boolean }) {
  const queryClient = useQueryClient()
  const update = useUpdateNode(workspaceId)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>()
  const eventId = (task.event_id ?? task.related_node_id) as string

  async function confirm() {
    setPending(true)
    setError(undefined)
    try {
      const node = await queryClient.fetchQuery({ ...nodeQuery(workspaceId, eventId), staleTime: 0 })
      await update.mutateAsync({
        node, body: { event_status: "confirmed", mode: node.saved_as_draft ? "draft" : "active" },
      })
      void queryClient.invalidateQueries({ queryKey: taskKey(workspaceId) })
    } catch (e) {
      setError(e)
    } finally {
      setPending(false)
    }
  }

  return (
    <>
      <Button size="sm" variant="outline" disabled={disabled || pending} aria-label={`Confirm the event of "${task.title}"`}
        onClick={() => void confirm()}>
        <CalendarCheck aria-hidden /> {pending ? "Confirming…" : "Confirm event"}
      </Button>
      {error ? <p role="alert" className="basis-full text-right text-xs text-destructive">{errorMessage(error)}</p> : null}
    </>
  )
}

function MergeDialog({ workspaceId, task, pair, close }: {
  workspaceId: string
  task: Task
  pair: NonNullable<ReturnType<typeof recordPair>>
  close: () => void
}) {
  const resolve = useResolveTask(workspaceId)
  // The records as the person sees them now: their versions go with the answer, and the server refuses the merge
  // (409) if either changed meanwhile. The resolve refreshes all records, so a retry uses the new versions.
  const relatedNode = useQuery({ ...nodeQuery(workspaceId, pair.related.id), staleTime: 0 })
  const otherNode = useQuery({ ...nodeQuery(workspaceId, pair.other.id), staleTime: 0 })
  const related = relatedNode.data?.display_name ?? pair.related.name
  const other = otherNode.data?.display_name ?? pair.other.name
  const loadError = relatedNode.error ?? otherNode.error
  const ready = Boolean(relatedNode.data && otherNode.data) && !relatedNode.isFetching && !otherNode.isFetching

  function submit() {
    if (!relatedNode.data || !otherNode.data) return
    resolve.mutate(
      { task, body: { answer: "same", related_version: relatedNode.data.version, other_version: otherNode.data.version } },
      { onSuccess: close },
    )
  }

  const error = resolve.error
    ? isApiError(resolve.error, "version_conflict") ? "One of these records changed. Review them again." : resolveErrorMessage(resolve.error)
    : loadError ? errorMessage(loadError) : null

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !resolve.isPending) close() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Merge the two records?</DialogTitle>
          <DialogDescription>
            {related} will be merged into {other}: {other} keeps its name and gets {related} as
            another name, its empty fields are filled from {related}, and {related}'s links move
            to {other}. {related} is archived (you can restore it from its page).
          </DialogDescription>
        </DialogHeader>
        {!ready && !loadError ? <p role="status" className="text-sm text-muted-foreground">Loading both records…</p> : null}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={resolve.isPending} onClick={close}>Cancel</Button>
          <Button type="button" disabled={resolve.isPending || !ready} onClick={submit}>
            {resolve.isPending ? "Merging…" : "Merge"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The event or milestone the import couldn't add without a date: name and date, then added with its links. */
function AddDatedDialog({ workspaceId, task, draft, close }: {
  workspaceId: string
  task: Task
  draft: NonNullable<Task["draft"]>
  close: () => void
}) {
  const id = useId()
  const resolve = useResolveTask(workspaceId)
  const [name, setName] = useState(draft.name)
  // An event defaults to today; a milestone's target date is left for the user to choose.
  const [day, setDay] = useState(() => draft.record_kind === "milestone" ? "" : localTodayIso())
  const [submitted, setSubmitted] = useState(false)
  const what = draft.record_kind
  const label = what === "milestone" ? "Target date" : "Date"
  const ready = Boolean(name.trim() && day)

  function submit(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (!ready || resolve.isPending) return
    resolve.mutate({ task, body: { answer: "add", starts_on: day, title: name.trim() } }, { onSuccess: close })
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !resolve.isPending) close() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add the {what}</DialogTitle>
          <DialogDescription>
            The file didn't give its date. Add it with the date and it is linked to the records below.
          </DialogDescription>
        </DialogHeader>
        <form id={`${id}-form`} className="grid gap-3" onSubmit={submit}>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-name`}>Name</Label>
            <Input id={`${id}-name`} value={name} maxLength={200} aria-required onChange={(e) => setName(e.target.value)}
              aria-invalid={submitted && !name.trim()} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-date`}>{label}</Label>
            <Input id={`${id}-date`} type="date" className="w-44" value={day} aria-required onChange={(e) => setDay(e.target.value)}
              aria-invalid={submitted && !day} />
            {submitted && !day ? <p className="text-xs text-destructive">Give the {label.toLowerCase()}.</p> : null}
          </div>
          <p className="text-sm text-muted-foreground">
            {draft.links.length ? <>Linked to: {draft.links.map((link) => link.display_name).join(", ")}</> : "Not linked to any record."}
          </p>
          {resolve.isError ? <p role="alert" className="text-sm text-destructive">{resolveErrorMessage(resolve.error)}</p> : null}
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={resolve.isPending} onClick={close}>Cancel</Button>
          <Button type="submit" form={`${id}-form`} disabled={resolve.isPending || !name.trim()}>
            {resolve.isPending ? "Adding…" : `Add ${what}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Only the missing properties of the related record, with the entity page's field editors. */
function FillFieldsDialog({ workspaceId, task, nodeId, close }: { workspaceId: string; task: Task; nodeId: string; close: () => void }) {
  const node = useNode(workspaceId, nodeId)
  const types = useNodeTypes(workspaceId)
  const nodeType = node.data && types.data?.find((t) => t.id === node.data.type.id)
  const defs: PropertyDef[] = sortDefs(nodeType?.properties ?? []).filter((d) => task.missing_keys.includes(d.key))

  return (
    <Dialog open onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Fill in {task.related_node_name ?? "the record"}</DialogTitle>
          <DialogDescription>Only the missing fields are shown. Leave a field blank if it is still unknown.</DialogDescription>
        </DialogHeader>
        {node.isError || types.isError ? (
          <p role="alert" className="text-sm text-destructive">{errorMessage(node.error ?? types.error)}</p>
        ) : !node.data || !types.data ? (
          <p role="status" className="text-sm text-muted-foreground">Loading…</p>
        ) : defs.length ? (
          <FillFieldsForm workspaceId={workspaceId} task={task} node={node.data} defs={defs} close={close} />
        ) : (
          <p className="text-sm text-muted-foreground">These fields no longer exist on this record's type. Mark the task done instead.</p>
        )}
      </DialogContent>
    </Dialog>
  )
}

function FillFieldsForm({ workspaceId, task, node, defs, close }: {
  workspaceId: string
  task: Task
  node: NonNullable<ReturnType<typeof useNode>["data"]>
  defs: PropertyDef[]
  close: () => void
}) {
  const update = useUpdateNode(workspaceId)
  const resolve = useResolveTask(workspaceId)
  const hasUserRefs = defs.some((d) => d.datatype === "user_ref")
  const membersQuery = useMembers(workspaceId, { enabled: hasUserRefs })
  const members = { data: membersQuery.data, error: Boolean(membersQuery.error) }
  const memberIds = membersQuery.data?.map((m) => m.user_id)
  const [drafts, setDrafts] = useState<Record<string, Draft>>(
    () => Object.fromEntries(defs.map((d) => [d.key, draftFromServer(node.properties[d.key])])),
  )
  const [submitted, setSubmitted] = useState(false)
  const errors = Object.fromEntries(defs.map((d) => [d.key, validateDraft(d, drafts[d.key] ?? null, node.properties[d.key], memberIds)]))
  const filled = defs.filter((d) => drafts[d.key] !== null && drafts[d.key] !== undefined)
  const pending = update.isPending || resolve.isPending
  const error = update.error ?? resolve.error

  async function submit(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (!filled.length || pending || defs.some((d) => errors[d.key])) return
    update.reset()
    resolve.reset()
    // Still-unanswered required fields would make an active save fail: keep the record a draft until complete.
    const stillMissing = node.missing_required.filter((key) => !filled.some((d) => d.key === key))
    try {
      await update.mutateAsync({
        node,
        body: {
          mode: node.saved_as_draft || stillMissing.length ? "draft" : "active",
          properties: Object.fromEntries(filled.map((d) => [d.key, drafts[d.key] ?? null])),
        },
      })
      await resolve.mutateAsync({ task, body: { answer: "done" } })
      close()
    } catch {
      // Shown below from the mutation's error.
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-2">
      <div className="-mx-4 divide-y">
        {defs.map((d) => (
          <PropertyField workspaceId={workspaceId} key={d.key} def={d} draft={drafts[d.key] ?? null} stored={node.properties[d.key]}
            onChange={(next) => setDrafts((prev) => ({ ...prev, [d.key]: next }))}
            error={errors[d.key]} showError={submitted} members={members} />
        ))}
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{resolveErrorMessage(error)}</p> : null}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={pending} onClick={close}>Cancel</Button>
        <Button type="submit" disabled={pending || !filled.length}>{pending ? "Saving…" : "Save"}</Button>
      </DialogFooter>
    </form>
  )
}
