import { useId, useState } from "react"

import { errorMessage } from "@/api/problem"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { RewriteButton } from "@/features/ai/RewriteButton"

import { CLIENT_CLAIM_TYPES, type ClientClaimType, type ClientEntryIn } from "./api"

const EMPTY_ENTRY: ClientEntryIn = { title: "", body: "", claim_type: "observation" }

/** Title, text and claim type of one client entry; used on the Client page and at creation. */
export function ClientEntryForm({
  initial = EMPTY_ENTRY,
  pending = false,
  error,
  submitLabel,
  onSubmit,
  onCancel,
  workspaceId,
}: {
  initial?: ClientEntryIn
  pending?: boolean
  error?: unknown
  submitLabel: string
  onSubmit: (entry: ClientEntryIn) => void
  onCancel?: () => void
  /** When given (an existing workspace), the text offers "Rewrite with Octopilot". */
  workspaceId?: string
}) {
  const id = useId()
  const [draft, setDraft] = useState(initial)
  const title = draft.title.trim()
  const body = draft.body.trim()
  return (
    <form
      className="flex flex-col gap-2"
      aria-label={submitLabel}
      onSubmit={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (title && body) onSubmit({ ...draft, title, body })
      }}
    >
      <label htmlFor={`${id}-title`} className="text-xs font-medium text-muted-foreground">Title</label>
      <Input id={`${id}-title`} maxLength={120} value={draft.title} placeholder="For example: Rules of engagement"
        onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={`${id}-body`} className="text-xs font-medium text-muted-foreground">Text</label>
        {workspaceId ? (
          <RewriteButton workspaceId={workspaceId} kind="client" value={draft.body} recordName={title || undefined}
            onChange={(text) => setDraft((current) => ({ ...current, body: text.slice(0, 8000) }))} />
        ) : null}
      </div>
      <Textarea id={`${id}-body`} rows={4} maxLength={8000} value={draft.body}
        placeholder="What applies to the whole engagement"
        onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${id}-type`} className="text-xs font-medium text-muted-foreground">Claim type</label>
        <select id={`${id}-type`} className="h-8 rounded-md border bg-background px-2 text-sm" value={draft.claim_type}
          onChange={(e) => setDraft({ ...draft, claim_type: e.target.value as ClientClaimType })}>
          {CLIENT_CLAIM_TYPES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
        </select>
        <div className="ml-auto flex gap-2">
          {onCancel ? <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button> : null}
          <Button type="submit" size="sm" disabled={pending || !title || !body}>{submitLabel}</Button>
        </div>
      </div>
      {error ? <p role="alert" className="text-xs text-destructive">{errorMessage(error)}</p> : null}
    </form>
  )
}
