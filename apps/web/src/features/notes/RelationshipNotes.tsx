import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { StickyNote, Trash2 } from "lucide-react"
import { useId, useState } from "react"

import { api, unwrap } from "@/api/client"
import { errorMessage } from "@/api/problem"
import type { components } from "@/api/schema"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { RewriteButton } from "@/features/ai/RewriteButton"
import { relationshipKeys } from "@/features/relationships/keys"
import { workspaceKeys } from "@/features/workspaces/api"
import { formatDateTime } from "@/lib/format"

type RelationshipNote = components["schemas"]["RelationshipNoteOut"]
type ClaimType = RelationshipNote["claim_type"]

const CLAIM_LABEL: Record<ClaimType, string> = { fact: "Fact", observation: "Observation", assumption: "Assumption" }

const notesKey = (workspaceId: string, relationshipId: string) =>
  [...workspaceKeys.all(workspaceId), "relationship-notes", relationshipId] as const

/**
 * Notes on one relationship: anything worth keeping about how the two records relate. Members read them;
 * editors add and remove them (removing archives a note). Same notes policy as notes on records.
 */
export function RelationshipNotes({ workspaceId, relationshipId, canEdit }: { workspaceId: string; relationshipId: string; canEdit: boolean }) {
  const id = useId()
  const queryClient = useQueryClient()
  const key = notesKey(workspaceId, relationshipId)
  // A note change bumps the relationship's version: refresh it (and the lists holding it) so the next
  // edit or delete is sent against the current version.
  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: key })
    void queryClient.invalidateQueries({ queryKey: relationshipKeys.all(workspaceId) })
  }
  const notes = useQuery({
    queryKey: key,
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/relationships/{relationship_id}/notes", {
      params: { path: { workspace_id: workspaceId, relationship_id: relationshipId } },
    })),
  })
  const add = useMutation({
    mutationFn: (body: { body: string; claim_type: ClaimType }) =>
      unwrap(api.POST("/api/v1/workspaces/{workspace_id}/relationships/{relationship_id}/notes", {
        params: { path: { workspace_id: workspaceId, relationship_id: relationshipId } },
        body,
      })),
    onSuccess: refreshAll,
  })
  const archive = useMutation({
    mutationFn: (note: RelationshipNote) =>
      unwrap(api.POST("/api/v1/workspaces/{workspace_id}/relationship-notes/{note_id}/archive", {
        params: { path: { workspace_id: workspaceId, note_id: note.id } },
        body: { expected_version: note.version },
      })),
    onSuccess: refreshAll,
  })
  const [writing, setWriting] = useState(false)
  const [text, setText] = useState("")
  const [claim, setClaim] = useState<ClaimType>("observation")
  const items = notes.data?.items ?? []

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 id={`${id}-title`} className="flex items-center gap-1.5 text-sm font-semibold">
          <StickyNote aria-hidden className="size-4 text-muted-foreground" /> Notes
          {items.length ? <span className="text-xs font-normal tabular-nums text-muted-foreground">{items.length}</span> : null}
        </h3>
        {canEdit && !writing ? (
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setWriting(true)}>+ Note</Button>
        ) : null}
      </div>
      {writing ? (
        <form className="flex flex-col gap-2 rounded-md bg-muted/50 p-2.5"
          onSubmit={(event) => {
            event.preventDefault()
            if (!text.trim() || add.isPending) return
            add.mutate({ body: text.trim(), claim_type: claim }, {
              onSuccess: () => { setText(""); setClaim("observation"); setWriting(false) },
            })
          }}>
          <label htmlFor={`${id}-text`} className="sr-only">Note</label>
          <div className="flex items-start gap-1">
            <Textarea id={`${id}-text`} autoFocus rows={3} maxLength={4000} value={text} className="text-sm"
              placeholder="What is worth knowing about this relationship?" onChange={(e) => setText(e.target.value)} />
            <RewriteButton workspaceId={workspaceId} kind="note" value={text} onChange={(next) => setText(next.slice(0, 4000))} />
          </div>
          {notes.data?.policy ? <p className="text-xs text-muted-foreground">{notes.data.policy}</p> : null}
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={`${id}-claim`} className="sr-only">Claim type</label>
            <select id={`${id}-claim`} className="h-8 rounded-md border bg-background px-2 text-xs" value={claim}
              onChange={(e) => setClaim(e.target.value as ClaimType)}>
              {(Object.keys(CLAIM_LABEL) as ClaimType[]).map((k) => <option key={k} value={k}>{CLAIM_LABEL[k]}</option>)}
            </select>
            <Button type="submit" size="sm" disabled={!text.trim() || add.isPending}>{add.isPending ? "Adding…" : "Add note"}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setWriting(false); setText(""); add.reset() }}>Cancel</Button>
          </div>
          {add.isError ? <p role="alert" className="text-xs text-destructive">{errorMessage(add.error)}</p> : null}
        </form>
      ) : null}
      {notes.isError ? <p role="alert" className="text-xs text-destructive">{errorMessage(notes.error)}</p> : null}
      {notes.data && items.length === 0 && !writing ? <p className="text-xs text-muted-foreground">No notes yet.</p> : null}
      {items.length ? (
        <ul className="flex flex-col gap-2">
          {items.map((note) => (
            <li key={note.id} className="group/note rounded-md border px-3 py-2">
              <p className="text-[13px] leading-5 whitespace-pre-line">{note.body}</p>
              <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                <span>{CLAIM_LABEL[note.claim_type]}</span>
                <span>{note.author?.display_name ?? "Former member"}</span>
                <span>{formatDateTime(note.created_at)}</span>
                {canEdit ? (
                  <Button type="button" size="icon-sm" variant="ghost" aria-label="Delete note" title="Delete note"
                    className="ml-auto size-6 opacity-60 group-hover/note:opacity-100 hover:text-destructive focus-visible:opacity-100"
                    disabled={archive.isPending} onClick={() => archive.mutate(note)}>
                    <Trash2 aria-hidden />
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {archive.isError ? <p role="alert" className="text-xs text-destructive">{errorMessage(archive.error)}</p> : null}
    </section>
  )
}
