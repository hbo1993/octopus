import { Link } from "@tanstack/react-router"
import { useState } from "react"

import { errorMessage, isApiError } from "@/api/problem"
import { Button } from "@/components/ui/button"
import { useChangeSet, useChangeSetActions, type ChangeItem, type ChangeSet } from "@/features/changesets/api"
import { differsFromGraph } from "@/features/changesets/captureReview"
import { ItemDetails, ProposalConflicts, ProposalItemHeading, ProposalItemNotes } from "@/features/changesets/ChangeSetsPage"

export function InlineChangeSet({ workspaceId, changeSetId, canApply, onApplied }: {
  workspaceId: string
  changeSetId: string
  canApply: boolean
  onApplied: (proposal: ChangeSet) => void
}) {
  const query = useChangeSet(workspaceId, changeSetId)
  const { apply } = useChangeSetActions(workspaceId)
  const [review, setReview] = useState<{ fingerprint: string; included: string[] }>()
  const proposal = query.data
  const included = review?.fingerprint === proposal?.fingerprint ? review?.included ?? [] : []
  function requiresSelection(item: ChangeItem) {
    return (item.action === "create_opportunity" && !!item.suggestion) || (!!proposal && differsFromGraph(proposal, item))
  }
  const partial = proposal?.items.some(requiresSelection)
  const approved = proposal?.items.filter((item) => !requiresSelection(item) || included.includes(item.id)) ?? []
  const applyLabel = partial ? `Apply ${approved.length} ${approved.length === 1 ? "change" : "changes"}` : "Apply all changes"
  const error = apply.error ?? query.error
  const status = proposal?.status
  const messages = { applied: "Changes applied", rejected: "Changes rejected", undone: "Changes undone" }

  return (
    <>
      {query.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading changes…</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">
        {isApiError(error) ? error.detail || errorMessage(error) : errorMessage(error)}
      </p> : null}
      {proposal ? <ProposalConflicts proposal={proposal} /> : null}
      {proposal ? (
        <ul className="grid gap-2">
          {proposal.items.map((item) => (
            <li key={item.id} className="grid gap-2 rounded-md border bg-card p-2">
              <ProposalItemHeading workspaceId={workspaceId} item={item} />
              <ItemDetails workspaceId={workspaceId} proposal={proposal} item={item} compact />
              <ProposalItemNotes proposal={proposal} item={item} />
              {proposal.application && !proposal.application.requested.includes(item.id) ? (
                <p className="text-xs text-muted-foreground">Skipped in approval</p>
              ) : null}
              {status === "draft" && canApply && requiresSelection(item) ? (
                <label className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={included.includes(item.id)} disabled={apply.isPending}
                    onChange={(event) => setReview({
                      fingerprint: proposal.fingerprint,
                      included: event.target.checked ? [...included, item.id] : included.filter((id) => id !== item.id),
                    })} />
                  Include in approval
                </label>
              ) : null}
              {item.rationale && (proposal.source === "capture_text" || (proposal.source === "ai_command" && item.action === "create_relationship")) ? (
                <p className="text-xs text-muted-foreground">{item.rationale}</p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {status && status !== "draft" ? <p role="status" className="text-sm font-semibold">{messages[status]}</p> : null}
      <div className="flex flex-wrap gap-2">
        {status === "applied" && proposal?.application?.effects.some((effect) => effect.kind === "task") ? (
          <Button variant="outline" asChild size="sm">
            <Link to="/w/$workspaceId/tasks" params={{ workspaceId }}>Open Tasks</Link>
          </Button>
        ) : null}
        {proposal && status === "draft" && canApply ? (
          <Button size="sm" disabled={apply.isPending || approved.length === 0} onClick={() => apply.mutate(
            { id: proposal.id, body: { fingerprint: proposal.fingerprint, approve: approved.map((item) => item.id) } },
            { onSuccess: onApplied },
          )}>{apply.isPending ? "Applying…" : applyLabel}</Button>
        ) : null}
        <Button variant="outline" asChild size="sm">
          <Link to="/w/$workspaceId/change-sets" params={{ workspaceId }}
            search={{ proposal: changeSetId }}>Review Change Set</Link>
        </Button>
      </div>
    </>
  )
}
