import { useId, useState, type FormEvent } from "react"
import { toast } from "sonner"

import { isApiError } from "@/api/problem"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DateWithPrecision } from "@/features/entities/DateRangeRows"
import type { DateValue } from "@/features/entities/dates"
import { MutationAlert } from "@/features/ontology/MutationAlert"

import { relationshipErrorCopy, useEndRelationship, type NodeRelationship } from "./api"
import { todayIso } from "./validity"

/**
 * End relationship (G02 "end"): it stopped being true. Sets a dated end in place; the relationship stays active, in
 * history and in as-of views. Deliberately separate from archive and delete (error correction).
 */
export function EndRelationshipDialog({
  workspaceId,
  relationship,
  subjectName,
  onClose,
  onReload,
  onEnded,
}: {
  workspaceId: string
  relationship: NodeRelationship
  /** The entity the row is read from, for the sentence "<subject> <label> <other>". */
  subjectName?: string
  onClose: () => void
  /**
   * Called with the chosen end once the server has ended it (before onClose). The caller then announces the outcome
   * itself, so no toast is raised (one announcement channel).
   */
  onEnded?: (validTo: DateValue) => void
  /** Reload the list after a version conflict. */
  onReload?: () => void
}) {
  const end = useEndRelationship(workspaceId)
  const [value, setValue] = useState<DateValue>({ date: todayIso(), precision: "day" })
  const missing = !value.date
  const uid = useId()
  const hintId = `${uid}-hint`
  const errorId = `${uid}-error`
  const describedBy = missing ? `${hintId} ${errorId}` : hintId

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (missing || end.isPending) return
    end.mutate(
      { relationship, validTo: value },
      {
        onSuccess: () => {
          if (onEnded) onEnded(value)
          else toast.success("Relationship ended")
          onClose()
        },
      },
    )
  }
  const inline = relationshipErrorCopy(end.error)

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>End relationship</DialogTitle>
            <DialogDescription>It stopped being true. It stays in history and in as-of views.</DialogDescription>
          </DialogHeader>
          <p className="text-sm">
            {subjectName ? `${subjectName} ` : ""}
            {relationship.label} <strong className="font-semibold">{relationship.other.display_name}</strong>
          </p>
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1 text-sm font-medium">Ended on</legend>
            <div className="flex flex-wrap items-center gap-2">
              <DateWithPrecision
                value={value}
                onChange={(next) => {
                  setValue(next)
                  end.reset()
                }}
                dateProps={{ "aria-label": "End date", "aria-invalid": missing || undefined, "aria-describedby": describedBy }}
                precisionLabel="End precision"
                describedBy={describedBy}
              />
            </div>
            <p id={hintId} className="text-xs text-muted-foreground">
              The last day it was true (UTC): it counts as ended from the next day. Use a month, quarter or year when you don't
              know the exact day.
            </p>
            {missing ? (
              <p id={errorId} className="text-xs text-destructive">
                Enter the date it ended.
              </p>
            ) : null}
          </fieldset>
          {inline && !isApiError(end.error, "unauthenticated") ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{inline}</AlertDescription>
            </Alert>
          ) : (
            <MutationAlert
              error={end.error}
              onReload={() => {
                end.reset()
                onReload?.()
                onClose()
              }}
            />
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={missing || end.isPending}>
              {end.isPending ? "Ending…" : "End relationship"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
