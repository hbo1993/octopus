import { Link } from "@tanstack/react-router"
import { ExternalLink, Pencil, Square, Trash2, X } from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"

import { errorMessage, isApiError } from "@/api/problem"
import { InternalOnlyTag } from "@/components/InternalOnlyTag"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ClaimDetail, ClaimDetailToggle } from "@/features/claims/ClaimDetail"
import { ClaimEvidence } from "@/features/claims/ClaimEvidence"
import { ClaimMarks } from "@/features/claims/ClaimMarks"
import { useDisclosure } from "@/features/claims/useDisclosure"
import { useNodeTypes } from "@/features/ontology/api"
import { DeleteRelationshipDialog } from "@/features/relationships/DeleteRelationshipDialog"
import { EditRelationshipDialog } from "@/features/relationships/EditRelationshipDialog"
import { EndRelationshipDialog } from "@/features/relationships/EndRelationshipDialog"
import { useRelationship, type NodeRelationship, type Relationship } from "@/features/relationships/api"
import { ValidityText } from "@/features/relationships/ValidityText"

import { closeOnEscape } from "./panelKeys"

type NodeTypeRef = { id: string; key: string; label: string; color?: string | null }

/**
 * The M1.4 dialogs take a relationship as read from one endpoint. The graph inspector reads it from its source
 * (the sentence "<source> <label> <target>"), so the same dialogs, commands and If-Match version are used.
 */
function asSourceRow(rel: Relationship, types: readonly NodeTypeRef[] | undefined): NodeRelationship {
  const t = types?.find((x) => x.key === rel.target.type_key)
  return {
    id: rel.id,
    version: rel.version,
    lifecycle: rel.lifecycle,
    ended: rel.ended,
    validity: rel.validity,
    context: rel.context,
    possible_duplicate_ids: rel.possible_duplicate_ids,
    claim: rel.claim,
    direction: rel.type.is_symmetric ? "symmetric" : "outgoing",
    label: rel.label_from_source,
    relationship_type: { id: rel.type.id, key: rel.type.key },
    other: {
      id: rel.target.id,
      display_name: rel.target.display_name,
      type: t ? { id: t.id, key: t.key, label: t.label, color: t.color ?? null } : { id: rel.target.type_key, key: rel.target.type_key, label: rel.target.type_key },
    },
  }
}

/**
 * Relationship panel (UI_DESIGN §3c), opened by clicking an edge or "Relationship details" in the accessible list.
 * Read-only for viewers; editors get Edit, End and Delete through the M1.4 dialogs (the same commands as the entity
 * page). The server decides: a refused write surfaces its error in the dialog.
 */
export function RelationshipInspector({
  workspaceId,
  relationshipId,
  focusToken,
  canEdit,
  onClose,
  onSelectNode,
  onEnded,
  onDeleted,
}: {
  workspaceId: string
  relationshipId: string
  /** Changes when the user explicitly opens the panel: only then does focus move to the heading. */
  focusToken: number
  canEdit: boolean
  onClose: () => void
  onSelectNode: (id: string) => void
  /** After a successful End (with the chosen end) or Delete; the graph refetches through the dialogs' invalidation. */
  onEnded?: (validTo: { date: string; precision: string }) => void
  onDeleted?: () => void
}) {
  const query = useRelationship(workspaceId, relationshipId)
  const nodeTypes = useNodeTypes(workspaceId, { includeArchived: true })
  const [dialog, setDialog] = useState<"edit" | "end" | "delete" | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const titleId = useId()
  const claimDetail = useDisclosure()
  useEffect(() => {
    heading.current?.focus()
  }, [focusToken])

  const rel = query.data
  const missing = isApiError(query.error, "not_found")
  const title = rel ? `${rel.source.display_name} ${rel.label_from_source} ${rel.target.display_name}` : missing ? "Relationship not found" : "Relationship"
  const row = rel ? asSourceRow(rel, nodeTypes.data) : null
  const subject = rel ? { id: rel.source.id, display_name: rel.source.display_name } : null
  // A known end (even today or later) means End is done: the server would refuse a second one.
  const canEnd = rel ? !("date" in rel.validity.to) : false
  // When End disappears (a same-day end refreshed the panel), keep focus in the panel rather than on the page.
  const hadEnd = useRef(false)
  useEffect(() => {
    if (hadEnd.current && !canEnd && (document.activeElement === document.body || document.activeElement === null)) heading.current?.focus()
    hadEnd.current = canEnd
  }, [canEnd])

  return (
    <aside aria-labelledby={titleId} onKeyDown={(e) => closeOnEscape(e, onClose)} aria-busy={query.isPending || undefined} className="flex w-80 shrink-0 flex-col gap-4 overflow-y-auto border-l bg-card p-4">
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

      {rel && row && subject ? (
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
              canEdit={canEdit}
            >
              <ClaimEvidence
                workspaceId={workspaceId}
                owner={{ kind: "relationship", id: rel.id }}
                claimRef={{ kind: "relationship", id: rel.id }}
                claim={rel.claim}
                label={title}
                canAttach={canEdit && rel.lifecycle === "active"}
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
            {canEdit ? (
              <>
                <Button size="sm" variant="outline" onClick={() => setDialog("edit")}>
                  <Pencil aria-hidden /> Edit
                </Button>
                {canEnd ? (
                  <Button size="sm" variant="outline" onClick={() => setDialog("end")}>
                    <Square aria-hidden /> End relationship
                  </Button>
                ) : null}
                <Button size="sm" variant="outline" onClick={() => setDialog("delete")}>
                  <Trash2 aria-hidden /> Delete
                </Button>
              </>
            ) : null}
          </div>

          {canEdit && dialog === "edit" ? (
            <EditRelationshipDialog
              workspaceId={workspaceId}
              relationship={row}
              subject={subject}
              onClose={() => setDialog(null)}
              onReload={() => void query.refetch()}
            />
          ) : null}
          {canEdit && dialog === "end" ? (
            <EndRelationshipDialog
              workspaceId={workspaceId}
              relationship={row}
              subjectName={subject.display_name}
              onClose={() => setDialog(null)}
              onReload={() => void query.refetch()}
              onEnded={onEnded}
            />
          ) : null}
          {canEdit && dialog === "delete" ? (
            <DeleteRelationshipDialog
              workspaceId={workspaceId}
              relationship={row}
              subject={subject}
              onClose={() => setDialog(null)}
              onReload={() => void query.refetch()}
              onDeleted={onDeleted}
            />
          ) : null}
        </>
      ) : null}
    </aside>
  )
}

const endpointClass =
  "rounded px-1 text-left underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
