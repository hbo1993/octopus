import { useId, useState, type FormEvent } from "react"

import type { Claim } from "@/api/types"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"

import { claimErrorCopy } from "./api"
import { ASSESSMENT_NOTE, CHOOSABLE_CLAIM_TYPES, CLAIM_TYPE_LABEL } from "./labels"

type Choosable = (typeof CHOOSABLE_CLAIM_TYPES)[number]["value"]

/** Change claim type (UI_DESIGN §3c). Assessment is never offered: assessments are governed separately (spec §5.6). */
export function ClaimTypeDialog({
  current,
  pending,
  error,
  onSubmit,
  onClose,
}: {
  current: Claim["claim_type"]
  pending: boolean
  error: unknown
  onSubmit: (claimType: Choosable) => void
  onClose: () => void
}) {
  const [choice, setChoice] = useState<Choosable | null>(current === "assessment" ? null : current)
  const uid = useId()
  const copy = claimErrorCopy(error)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (choice === null || pending) return
    if (choice === current) return onClose()
    onSubmit(choice)
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Change claim type</DialogTitle>
            <DialogDescription>What kind of statement is this? Verification is a separate dimension.</DialogDescription>
          </DialogHeader>
          <fieldset className="flex flex-col gap-2">
            <legend className="sr-only">Claim type</legend>
            {CHOOSABLE_CLAIM_TYPES.map((t) => {
              const id = `${uid}-${t.value}`
              return (
                <label key={t.value} htmlFor={id} className="flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm has-checked:border-primary">
                  <input
                    id={id}
                    type="radio"
                    name={`${uid}-claim-type`}
                    value={t.value}
                    checked={choice === t.value}
                    onChange={() => setChoice(t.value)}
                    className="mt-0.5 size-4 accent-primary"
                  />
                  <span className="flex flex-col">
                    <span className="font-medium">{CLAIM_TYPE_LABEL[t.value]}</span>
                    <span className="text-xs text-muted-foreground">{t.description}</span>
                  </span>
                </label>
              )
            })}
          </fieldset>
          <p className="text-xs text-muted-foreground">{ASSESSMENT_NOTE}</p>
          {copy ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{copy}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={choice === null || pending}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
