import { Lock, Pencil, Plus, Star, StickyNote, Trash2 } from "lucide-react"
import { ImportantToggle } from "@/features/graph/EventsSection"
import { useId, useState } from "react"

import { errorMessage } from "@/api/problem"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { RewriteButton } from "@/features/ai/RewriteButton"
import { InspectorEmpty, InspectorSection } from "@/features/graph/InspectorSection"
import { useWorkspace } from "@/features/workspaces/api"
import { formatDate } from "@/lib/format"

import { type Note, type NoteClaimType, useAddNote, useArchiveNote, useNotes, useUpdateNote } from "./api"

const CLAIM_TYPES: { key: NoteClaimType; label: string }[] = [
  { key: "observation", label: "Observation" },
  { key: "fact", label: "Fact" },
  { key: "assumption", label: "Assumption" },
]
const claimLabel = (key: NoteClaimType) => CLAIM_TYPES.find((c) => c.key === key)?.label ?? key

const TAG = "inline-flex h-5 items-center rounded-[5px] bg-muted px-1.5 text-[11px] font-medium text-foreground/80 ring-1 ring-inset ring-border/60"

type Draft = { body: string; claim_type: NoteClaimType; personal: boolean; important: boolean }

function NoteForm({
  workspaceId,
  initial,
  policy,
  pending,
  error,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  workspaceId: string
  initial: Draft
  policy: string
  pending: boolean
  error: unknown
  submitLabel: string
  onSubmit: (draft: Draft) => void
  onCancel?: () => void
}) {
  const id = useId()
  const [draft, setDraft] = useState(initial)
  const text = draft.body.trim()
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault()
        if (text) onSubmit({ ...draft, body: text })
      }}
    >
      <label htmlFor={`${id}-body`} className="sr-only">Note</label>
      <Textarea id={`${id}-body`} rows={3} maxLength={4000} value={draft.body} aria-describedby={`${id}-policy`}
        placeholder="Anything useful about this record"
        onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
      <div className="flex items-start justify-between gap-2">
        <p id={`${id}-policy`} className="text-xs text-muted-foreground">{policy}</p>
        <RewriteButton workspaceId={workspaceId} kind="note" value={draft.body} onChange={(body) => setDraft((d) => ({ ...d, body }))} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor={`${id}-type`} className="text-xs text-muted-foreground">Claim type</label>
        <select id={`${id}-type`} className="h-8 rounded-md border bg-background px-2 text-sm" value={draft.claim_type}
          onChange={(e) => setDraft({ ...draft, claim_type: e.target.value as NoteClaimType })}>
          {CLAIM_TYPES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
        </select>
        <label className="flex items-center gap-1.5 text-xs">
          <input type="checkbox" checked={draft.personal} onChange={(e) => setDraft({ ...draft, personal: e.target.checked })} />
          Personal information
        </label>
        <ImportantToggle checked={draft.important} onChange={(next) => setDraft({ ...draft, important: next })} />
      </div>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending || !text}>{submitLabel}</Button>
        {onCancel ? <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button> : null}
      </div>
      {error ? <p role="alert" className="text-xs text-destructive">{errorMessage(error)}</p> : null}
    </form>
  )
}

function NoteItem({ note, workspaceId, policy, canEdit }: { note: Note; workspaceId: string; policy: string; canEdit: boolean }) {
  const [editing, setEditing] = useState(false)
  const update = useUpdateNote(workspaceId)
  const archive = useArchiveNote(workspaceId)
  if (editing) {
    return (
      <li>
        <NoteForm workspaceId={workspaceId} initial={{ body: note.body, claim_type: note.claim_type, personal: note.personal, important: note.important }} policy={policy}
          pending={update.isPending} error={update.error} submitLabel="Save note"
          onCancel={() => setEditing(false)}
          onSubmit={(draft) => update.mutate({ note, body: draft }, { onSuccess: () => setEditing(false) })} />
      </li>
    )
  }
  return (
    <li className="flex flex-col gap-1 py-2 first:pt-0 last:pb-0">
      <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed">
        {note.important ? <Star role="img" aria-label="Important" className="mr-1 inline size-3.5 fill-amber-400 align-[-2px] text-amber-500" /> : null}
        {note.body}
      </p>
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span className={TAG}>{claimLabel(note.claim_type)}</span>
        {note.personal ? (
          <span className={`${TAG} gap-1`}><Lock aria-hidden className="size-3" />Personal</span>
        ) : null}
        <span>
          {note.author ? note.author.display_name : "A former member"}, {formatDate(note.created_at)}
          {note.edited ? " (edited)" : ""}
        </span>
        {canEdit ? (
          <Button type="button" size="icon-sm" variant="ghost" className="ml-auto size-6 text-muted-foreground" onClick={() => setEditing(true)}
            aria-label={`Edit note from ${formatDate(note.created_at)}`} title="Edit note">
            <Pencil aria-hidden />
          </Button>
        ) : null}
        {canEdit ? (
          <Button type="button" size="icon-sm" variant="ghost" className="size-6 text-muted-foreground" disabled={archive.isPending}
            onClick={() => archive.mutate(note)} aria-label={`Remove note from ${formatDate(note.created_at)}`} title="Remove note">
            <Trash2 aria-hidden />
          </Button>
        ) : null}
      </div>
      {archive.isError ? <p role="alert" className="text-xs text-destructive">{errorMessage(archive.error)}</p> : null}
    </li>
  )
}

/**
 * Notes on a record whose type has notes on (ADR-0021): newest first, with author, date, claim type
 * and an optional personal marker. Editors add and edit them; viewers read them.
 */
export function NotesSection({ workspaceId, nodeId }: { workspaceId: string; nodeId: string }) {
  const workspace = useWorkspace(workspaceId)
  const notes = useNotes(workspaceId, nodeId)
  const add = useAddNote(workspaceId, nodeId)
  const [adding, setAdding] = useState(false)
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  if (!notes.data?.enabled) return null
  const { items, policy } = notes.data
  return (
    // "Notes log", not "Notes": a type may also define its own property called Notes, which stays a property.
    <InspectorSection title="Notes log" icon={StickyNote} count={items.length}
      actions={canEdit && !adding ? (
        <Button type="button" size="sm" variant="ghost" className="h-6 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground [&_svg]:size-3.5" onClick={() => setAdding(true)}>
          <Plus aria-hidden /> Note
        </Button>
      ) : null}>
      {items.length === 0 && !adding ? <InspectorEmpty>No notes yet.</InspectorEmpty> : (
        <ul className="flex flex-col divide-y divide-border/50">
          {items.map((note) => <NoteItem key={`${note.id}:${note.version}`} note={note} workspaceId={workspaceId} policy={policy} canEdit={canEdit} />)}
        </ul>
      )}
      {canEdit && adding ? (
        <NoteForm workspaceId={workspaceId} initial={{ body: "", claim_type: "observation", personal: false, important: false }} policy={policy}
          pending={add.isPending} error={add.error} submitLabel="Add note" onCancel={() => setAdding(false)}
          onSubmit={(draft) => add.mutate(draft, { onSuccess: () => setAdding(false) })} />
      ) : null}
    </InspectorSection>
  )
}
