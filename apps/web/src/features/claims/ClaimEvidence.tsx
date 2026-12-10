import { useId, useState } from "react"

import { errorMessage } from "@/api/problem"
import type { Claim, ClaimRef, EvidenceOwner } from "@/api/types"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"

import { useEvidence } from "./api"
import { AttachEvidenceDialog } from "./AttachEvidenceDialog"
import { EvidenceList } from "./EvidenceList"

/**
 * A claim's own evidence inside its ClaimDetail (passed as `children`). Reads the owner's list (the node for node and
 * property-value claims, the relationship for relationship claims) and keeps the items whose target is this claim.
 * The count is the server's `claim.evidence_count`. Editors of a current claim get "Attach evidence…".
 */
export function ClaimEvidence({
  workspaceId,
  owner,
  claimRef,
  claim,
  label,
  canAttach,
}: {
  workspaceId: string
  owner: EvidenceOwner
  claimRef: ClaimRef
  claim: Claim
  label: string
  canAttach: boolean
}) {
  const evidence = useEvidence(workspaceId, owner)
  const [attaching, setAttaching] = useState(false)
  const headingId = useId()
  const items = evidence.data?.items.filter((item) => item.target.kind === claimRef.kind && item.target.id === claimRef.id) ?? []
  const attachable = canAttach && claim.lifecycle === "active"

  return (
    <div role="group" aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {`Evidence (${claim.evidence_count})`}
      </h3>
      {evidence.isPending ? (
        <div role="status" aria-label="Loading evidence" className="flex flex-col gap-1.5">
          <Skeleton className="h-4 w-2/3" />
        </div>
      ) : evidence.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span>{`Couldn't load evidence. ${errorMessage(evidence.error)}`}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void evidence.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <EvidenceList items={items} />
      )}
      {attachable ? (
        <div>
          <Button type="button" size="sm" variant="outline" onClick={() => setAttaching(true)}>
            Attach evidence…
          </Button>
        </div>
      ) : null}
      {attachable && attaching ? (
        <AttachEvidenceDialog
          workspaceId={workspaceId}
          target={claimRef}
          targetLabel={label}
          defaultDistribution={claim.effective_distribution}
          onClose={() => setAttaching(false)}
        />
      ) : null}
    </div>
  )
}
