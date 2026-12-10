import { useId, useState, type FormEvent } from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"

import { claimErrorCopy } from "./api"

export const NOTE_MAX = 1000

/**
 * Dispute a claim (UI_DESIGN §3c "Dispute (with reason)"). The reason is required and kept in the claim's history
 * only; the audit log records that a note was given, never its text.
 */
export function DisputeDialog({
  label,
  pending,
  error,
  onSubmit,
  onClose,
}: {
  label: string
  pending: boolean
  error: unknown
  onSubmit: (note: string) => void
  onClose: () => void
}) {
  const [note, setNote] = useState("")
  const uid = useId()
  const reasonId = `${uid}-reason`
  const hintId = `${uid}-hint`
  const trimmed = note.trim()
  const tooLong = trimmed.length > NOTE_MAX
  const copy = claimErrorCopy(error)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!trimmed || tooLong || pending) return
    onSubmit(trimmed)
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Dispute this claim</DialogTitle>
            <DialogDescription>{`Say why ${label} may not be correct. Write as if the people involved will read it.`}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={reasonId}>Reason</Label>
            <Textarea
              id={reasonId}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              aria-required
              aria-invalid={tooLong || undefined}
              aria-describedby={hintId}
              rows={3}
            />
            <p id={hintId} className={tooLong ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {tooLong ? `Use at most ${NOTE_MAX} characters.` : "Kept in the claim's history, visible to all workspace members."}
            </p>
          </div>
          {copy ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{copy}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!trimmed || tooLong || pending}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
