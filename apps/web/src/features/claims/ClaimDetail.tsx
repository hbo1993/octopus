import { Info } from "lucide-react"
import type { ReactNode } from "react"

import type { Claim } from "@/api/types"
import { Button } from "@/components/ui/button"
import { formatDate } from "@/lib/format"

import { LIFECYCLE_LABEL, ORIGIN_LABEL } from "./labels"

export function ClaimDetailToggle({
  label,
  expanded,
  controls,
  onToggle,
}: {
  label: string
  expanded: boolean
  /** The id of the ClaimDetail region it opens. */
  controls: string
  onToggle: () => void
}) {
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      aria-label={`Evidence and history for ${label}`}
      aria-expanded={expanded}
      aria-controls={expanded ? controls : undefined}
      title="Evidence and history"
      onClick={onToggle}
    >
      <Info aria-hidden />
    </Button>
  )
}

export function ClaimDetail({ claim, label, id, children }: {
  claim: Claim
  label: string
  id?: string
  children?: ReactNode
}) {
  return (
    <section id={id} aria-label={`Evidence and history for ${label}`} className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3 text-sm">
      <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">Origin</dt>
        <dd>{ORIGIN_LABEL[claim.origin]}</dd>
        <dt className="text-muted-foreground">Lifecycle</dt>
        <dd>{LIFECYCLE_LABEL[claim.lifecycle]}</dd>
      </dl>
      <p className="text-xs text-muted-foreground">Recorded by {claim.asserted_by_name} on {formatDate(claim.recorded_at)}</p>
      {children}
    </section>
  )
}
