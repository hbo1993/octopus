import { Info } from "lucide-react"
import { useState, type ReactNode } from "react"
import { toast } from "sonner"

import { isApiError } from "@/api/problem"
import type { Claim, ClaimRef, ClaimUpdate } from "@/api/types"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { formatDate, formatDateTime } from "@/lib/format"

import { claimErrorCopy, useInvalidateClaimOwners, useReconfirmClaim, useUpdateClaim } from "./api"
import { ClaimTypeDialog } from "./ClaimTypeDialog"
import { DisputeDialog } from "./DisputeDialog"
import { CLAIM_TYPE_LABEL, DISTRIBUTION_LABEL, internalOnlyText, LIFECYCLE_LABEL, ORIGIN_LABEL, VERIFICATION_LABEL } from "./labels"

/** UI_DESIGN §3c: the record value, plus the effective classification where it differs. */
function distributionText(claim: Claim): string {
  const record = DISTRIBUTION_LABEL[claim.distribution]
  if (claim.effective_distribution === claim.distribution) return record
  const effective = claim.effective_distribution === "internal_only" ? internalOnlyText(claim.effective_reasons) : DISTRIBUTION_LABEL.standard
  return `${record} · Effective: ${effective}`
}

const DOWNGRADE_NOTE = "Only an administrator can change this back to Standard."

/**
 * The `[i]` toggle of a claim row (UI_DESIGN §3c). The row renders `ClaimDetail` (with `id`) under itself while
 * `expanded`.
 */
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
      aria-label={`Claim details for ${label}`}
      aria-expanded={expanded}
      aria-controls={expanded ? controls : undefined}
      title="Claim details"
      onClick={onToggle}
    >
      <Info aria-hidden />
    </Button>
  )
}

type Dialog = "dispute" | "type" | null

/**
 * Full claim detail (UI_DESIGN §1.3 "Full"): the five dimensions as labelled fields, provenance, and, for editors, the
 * actions Verify, Dispute…, Change claim type…, Mark Internal only and Reconfirm. Manual changes apply on click (no
 * extra confirmation); the distribution is upgrade only (a downgrade is the administrator governance action, M1.12);
 * the server audits them. `ownerVersion` is the If-Match: the node's version for node and property-value claims, the
 * relationship's for relationship claims. Later slices add evidence and history through `children`.
 */
export function ClaimDetail({
  workspaceId,
  claimRef,
  claim,
  ownerVersion,
  label,
  canEdit,
  id,
  children,
}: {
  workspaceId: string
  claimRef: ClaimRef
  claim: Claim
  ownerVersion: number
  /** What the claim is about ("Title", "Demo PM", "leads Education Ontology"); names the region. */
  label: string
  canEdit: boolean
  id?: string
  children?: ReactNode
}) {
  const update = useUpdateClaim(workspaceId)
  const reconfirm = useReconfirmClaim(workspaceId)
  const reload = useInvalidateClaimOwners(workspaceId)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [lastAction, setLastAction] = useState<"update" | "reconfirm" | null>(null)
  const pending = update.isPending || reconfirm.isPending
  const target = { claimRef, ownerVersion }

  const change = (body: ClaimUpdate, done: string) => {
    reconfirm.reset()
    setLastAction("update")
    update.mutate(
      { ...target, body },
      {
        onSuccess: () => {
          toast.success(done)
          setDialog(null)
        },
      },
    )
  }
  const doReconfirm = () => {
    update.reset()
    setLastAction("reconfirm")
    reconfirm.mutate(target, { onSuccess: () => toast.success("Reconfirmed") })
  }
  const closeDialog = () => {
    setDialog(null)
    update.reset()
  }

  const error = dialog ? null : lastAction === "reconfirm" ? reconfirm.error : lastAction === "update" ? update.error : null
  const copy = claimErrorCopy(error)
  const reloadable = isApiError(error, "version_conflict") || (isApiError(error) && error.code === "claim_not_current")
  const editable = canEdit && claim.lifecycle === "active"

  return (
    <section id={id} aria-label={`Claim details for ${label}`} className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3 text-sm">
      <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1">
        <Field label="Claim type">{CLAIM_TYPE_LABEL[claim.claim_type]}</Field>
        <Field label="Origin">{ORIGIN_LABEL[claim.origin]}</Field>
        <Field label="Verification">{VERIFICATION_LABEL[claim.verification]}</Field>
        <Field label="Lifecycle">{LIFECYCLE_LABEL[claim.lifecycle]}</Field>
        <Field label="Distribution">{distributionText(claim)}</Field>
      </dl>
      <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
        <p>
          Recorded by {claim.asserted_by_name} on {formatDate(claim.recorded_at)}
        </p>
        <p>Last confirmed: {claim.last_confirmed_at ? formatDateTime(claim.last_confirmed_at) : "Never"}</p>
      </div>
      {children}
      {copy ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>{copy}</span>
            {reloadable ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  update.reset()
                  reconfirm.reset()
                  reload()
                }}
              >
                Reload latest
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
      {editable ? (
        <div className="flex flex-wrap gap-2">
          {claim.verification !== "verified" ? (
            <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => change({ verification: "verified" }, "Marked verified")}>
              Verify
            </Button>
          ) : null}
          {claim.verification !== "disputed" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => {
                update.reset()
                setDialog("dispute")
              }}
            >
              Dispute…
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => {
              update.reset()
              setDialog("type")
            }}
          >
            Change claim type…
          </Button>
          {claim.distribution === "standard" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => change({ distribution: "internal_only" }, "Marked Internal only")}
            >
              Mark Internal only
            </Button>
          ) : null}
          {claim.verification !== "disputed" ? (
            <Button type="button" size="sm" variant="outline" disabled={pending} onClick={doReconfirm}>
              Reconfirm
            </Button>
          ) : null}
        </div>
      ) : null}
      {editable && claim.distribution === "internal_only" ? <p className="text-xs text-muted-foreground">{DOWNGRADE_NOTE}</p> : null}
      {editable && dialog === "dispute" ? (
        <DisputeDialog
          label={label}
          pending={update.isPending}
          error={update.error}
          onSubmit={(note) => change({ verification: "disputed", note }, "Marked disputed")}
          onClose={closeDialog}
        />
      ) : null}
      {editable && dialog === "type" ? (
        <ClaimTypeDialog
          current={claim.claim_type}
          pending={update.isPending}
          error={update.error}
          onSubmit={(claimType) => change({ claim_type: claimType }, "Claim type changed")}
          onClose={closeDialog}
        />
      ) : null}
    </section>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </>
  )
}
