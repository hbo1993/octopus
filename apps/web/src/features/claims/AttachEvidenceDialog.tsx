import { useId, useState, type FormEvent } from "react"
import { toast } from "sonner"

import type { ClaimRef, Claim, EvidenceAttach, SourceType } from "@/api/types"
import { INTERNAL_ONLY_EXPLANATION } from "@/components/InternalOnlyTag"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { NATIVE_SELECT } from "@/features/entities/dates"
import { isSafeUrl } from "@/lib/url"

import { claimErrorCopy, useAttachEvidence } from "./api"
import { EVIDENCE_GUIDANCE, SOURCE_TYPE_LABEL, SOURCE_TYPES } from "./labels"

export const EVIDENCE_TITLE_MAX = 300
export const EVIDENCE_BODY_MAX = 20_000
export const EVIDENCE_REFERENCE_MAX = 2000

/**
 * Attach one evidence item to a claim (E01). At least one of Title, Text and Reference is needed. "Internal only" is
 * prefilled from the target's effective classification (the server's `claim.effective_distribution`, the same default
 * the server applies); the distribution is sent only when the user changes the box, so an
 * untouched form takes the server's default (which may be more restrictive than what this client knows).
 */
export function AttachEvidenceDialog({
  workspaceId,
  target,
  targetLabel,
  defaultDistribution,
  onClose,
}: {
  workspaceId: string
  target: ClaimRef
  /** What the evidence supports ("Title", "Demo PM", "leads Education Ontology"). */
  targetLabel: string
  defaultDistribution: Claim["distribution"]
  onClose: () => void
}) {
  const attach = useAttachEvidence(workspaceId)
  const uid = useId()
  const ids = {
    source: `${uid}-source`,
    title: `${uid}-title`,
    body: `${uid}-body`,
    reference: `${uid}-reference`,
    referenceHint: `${uid}-reference-hint`,
    observed: `${uid}-observed`,
    internal: `${uid}-internal`,
    internalHint: `${uid}-internal-hint`,
    guidance: `${uid}-guidance`,
  }
  const [sourceType, setSourceType] = useState<SourceType>("note")
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [reference, setReference] = useState("")
  const [observedOn, setObservedOn] = useState("")
  const [internal, setInternal] = useState(defaultDistribution === "internal_only")

  const t = { title: title.trim(), body: body.trim(), reference: reference.trim() }
  const empty = !t.title && !t.body && !t.reference
  const tooLong = t.title.length > EVIDENCE_TITLE_MAX || t.body.length > EVIDENCE_BODY_MAX || t.reference.length > EVIDENCE_REFERENCE_MAX
  const badLink = sourceType === "link" && !isSafeUrl(t.reference)
  const invalid = empty || tooLong || badLink
  const copy = claimErrorCopy(attach.error)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (invalid || attach.isPending) return
    const payload: EvidenceAttach = { target, source_type: sourceType }
    if (t.title) payload.title = t.title
    if (t.body) payload.body = t.body
    if (t.reference) payload.reference = t.reference
    if (observedOn) payload.observed_on = observedOn
    if (internal !== (defaultDistribution === "internal_only")) payload.distribution = internal ? "internal_only" : "standard"
    attach.mutate(payload, {
      onSuccess: () => {
        toast.success("Evidence attached")
        onClose()
      },
    })
  }

  return (
    <Dialog open onOpenChange={(open) => (open || attach.isPending ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{`Attach evidence to ${targetLabel}`}</DialogTitle>
            <DialogDescription id={ids.guidance}>{EVIDENCE_GUIDANCE}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.source}>Source</Label>
            <select id={ids.source} className={NATIVE_SELECT} value={sourceType} onChange={(e) => setSourceType(e.target.value as SourceType)}>
              {SOURCE_TYPES.map((value) => (
                <option key={value} value={value}>
                  {SOURCE_TYPE_LABEL[value]}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.title}>Title</Label>
            <Input id={ids.title} value={title} maxLength={EVIDENCE_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.body}>Text</Label>
            <Textarea id={ids.body} value={body} rows={4} aria-describedby={ids.guidance} onChange={(e) => setBody(e.target.value)} />
            {t.body.length > EVIDENCE_BODY_MAX ? <p className="text-xs text-destructive">{`Use at most ${EVIDENCE_BODY_MAX} characters.`}</p> : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.reference}>Reference</Label>
            <Input
              id={ids.reference}
              value={reference}
              maxLength={EVIDENCE_REFERENCE_MAX}
              aria-invalid={(badLink && t.reference !== "") || undefined}
              aria-describedby={ids.referenceHint}
              onChange={(e) => setReference(e.target.value)}
            />
            <p id={ids.referenceHint} className={badLink && t.reference ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {sourceType === "link" ? "A link must start with http:// or https://." : "A document name, meeting reference or URL."}
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.observed}>Observed on</Label>
            <Input id={ids.observed} type="date" className="w-44" value={observedOn} onChange={(e) => setObservedOn(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.internal} className="flex items-center gap-2 text-sm font-medium">
              <input
                id={ids.internal}
                type="checkbox"
                className="size-4 accent-primary"
                checked={internal}
                onChange={(e) => setInternal(e.target.checked)}
                aria-describedby={ids.internalHint}
              />
              Internal only
            </label>
            <p id={ids.internalHint} className="text-xs text-muted-foreground">
              {INTERNAL_ONLY_EXPLANATION}
            </p>
          </div>
          {empty ? <p className="text-xs text-muted-foreground">Give a title, a text or a reference.</p> : null}
          {copy ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{copy}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={attach.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={invalid || attach.isPending}>
              {attach.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
