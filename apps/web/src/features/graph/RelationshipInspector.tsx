import { Link } from "@tanstack/react-router"
import { ExternalLink, X } from "lucide-react"
import { useEffect, useId, useRef } from "react"

import { errorMessage, isApiError } from "@/api/problem"
import { InternalOnlyTag } from "@/components/InternalOnlyTag"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ClaimDetail, ClaimDetailToggle } from "@/features/claims/ClaimDetail"
import { ClaimEvidence } from "@/features/claims/ClaimEvidence"
import { ClaimMarks } from "@/features/claims/ClaimMarks"
import { useDisclosure } from "@/features/claims/useDisclosure"
import { useRelationship } from "@/features/relationships/api"
import { ValidityText } from "@/features/relationships/ValidityText"

import { closeOnEscape } from "./panelKeys"

export function RelationshipInspector({
  workspaceId,
  relationshipId,
  focusToken,
  onClose,
  onSelectNode,
}: {
  workspaceId: string
  relationshipId: string
  /** Changes when the user explicitly opens the panel: only then does focus move to the heading. */
  focusToken: number
  onClose: () => void
  onSelectNode: (id: string) => void
}) {
  const query = useRelationship(workspaceId, relationshipId)
  const heading = useRef<HTMLHeadingElement>(null)
  const titleId = useId()
  const claimDetail = useDisclosure()
  useEffect(() => {
    heading.current?.focus()
  }, [focusToken])

  const rel = query.data
  const missing = isApiError(query.error, "not_found")
  const title = rel ? `${rel.source.display_name} ${rel.label_from_source} ${rel.target.display_name}` : missing ? "Relationship not found" : "Relationship"
  return (
    <aside aria-labelledby={titleId} onKeyDown={(e) => closeOnEscape(e, onClose)} aria-busy={query.isPending || undefined} className="flex w-full flex-col gap-4 overflow-y-auto bg-card p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <span className="eyebrow text-fg-faint">Relationship</span>
          <h2 id={titleId} ref={heading} tabIndex={-1} className="break-words text-lg font-bold outline-none">
            {title}
          </h2>
        </div>
        <Button size="icon-sm" variant="ghost" aria-label="Close inspector" onClick={onClose}>
          <X aria-hidden />
        </Button>
      </div>

      {query.isPending ? <p className="text-sm text-muted-foreground">Loading relationship…</p> : null}

      {query.isError ? (
        missing ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm">This relationship no longer exists.</p>
            <Button size="sm" variant="outline" onClick={onClose}>
              Close
            </Button>
          </div>
        ) : (
          <div role="alert" className="flex flex-col items-start gap-2">
            <p className="text-sm">{errorMessage(query.error)}</p>
            <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
              Try again
            </Button>
          </div>
        )
      ) : null}

      {rel ? (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary">{rel.type.label}</Badge>
            {rel.type.is_symmetric ? <Badge variant="outline">Symmetric</Badge> : null}
            {rel.possible_duplicate_ids.length > 0 ? <Badge variant="outline">Possible duplicate</Badge> : null}
            {rel.claim.effective_distribution === "internal_only" ? <InternalOnlyTag reasons={rel.claim.effective_reasons} /> : null}
            <ClaimMarks claim={rel.claim} density="compact" distribution={false} />
            <ClaimDetailToggle label={title} expanded={claimDetail.open} controls={claimDetail.id} onToggle={claimDetail.toggle} />
          </div>
          {claimDetail.open ? (
            <ClaimDetail
              id={claimDetail.id}
              workspaceId={workspaceId}
              claimRef={{ kind: "relationship", id: rel.id }}
              claim={rel.claim}
              ownerVersion={rel.version}
              label={title}
              canEdit={false}
            >
              <ClaimEvidence
                workspaceId={workspaceId}
                owner={{ kind: "relationship", id: rel.id }}
                claimRef={{ kind: "relationship", id: rel.id }}
                claim={rel.claim}
                label={title}
                canAttach={false}
              />
            </ClaimDetail>
          ) : null}
          <dl className="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted-foreground">From</dt>
            <dd>
              <button type="button" className={endpointClass} onClick={() => onSelectNode(rel.source.id)}>
                {rel.source.display_name}
              </button>
            </dd>
            <dt className="text-muted-foreground">To</dt>
            <dd>
              <button type="button" className={endpointClass} onClick={() => onSelectNode(rel.target.id)}>
                {rel.target.display_name}
              </button>
            </dd>
            <dt className="text-muted-foreground">Valid</dt>
            <dd>
              <ValidityText validity={rel.validity} ended={rel.ended} />
            </dd>
            {rel.context ? (
              <>
                <dt className="text-muted-foreground">Context</dt>
                <dd>{`in ${rel.context.display_name}`}</dd>
              </>
            ) : null}
          </dl>

          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm" variant="outline">
              <Link to="/w/$workspaceId/entities/$nodeId" params={{ workspaceId, nodeId: rel.source.id }} hash={`relationship-${rel.id}`}>
                <ExternalLink aria-hidden /> Open on entity page
              </Link>
            </Button>
          </div>
        </>
      ) : null}
    </aside>
  )
}

const endpointClass =
  "rounded px-1 text-left underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
