import { Link } from "@tanstack/react-router"
import { Crosshair, ExternalLink, Expand, X } from "lucide-react"
import { useEffect, useId, useRef } from "react"

import type { Member, PropertyDef, PropertyValue } from "@/api/types"
import { errorMessage, isApiError } from "@/api/problem"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useMembers } from "@/features/admin/api"
import { ClaimDetail, ClaimDetailToggle } from "@/features/claims/ClaimDetail"
import { ClaimEvidence } from "@/features/claims/ClaimEvidence"
import { ClaimMarks } from "@/features/claims/ClaimMarks"
import { useDisclosure } from "@/features/claims/useDisclosure"
import { useNode } from "@/features/entities/api"
import { sortDefs } from "@/features/entities/defs"
import { incompleteParticipantsText } from "@/features/entities/participants"
import { PropertyValueView } from "@/features/entities/PropertyValueView"
import { useNodeTypes } from "@/features/ontology/api"
import { OPPORTUNITY_COLOR, OPPORTUNITY_KEY } from "@/features/opportunities/style"
import { MedpiccTagsEditor } from "@/features/opportunities/OpportunityControls"
import { TypeChip } from "@/features/relationships/TypeChip"
import { ValidityText } from "@/features/relationships/ValidityText"

import { closeOnEscape } from "./panelKeys"
import { MilestoneDetails } from "@/features/milestones/MilestoneDetails"
import { NotesSection } from "@/features/notes/NotesSection"

import { EventDetails, LinkedEventsList } from "./EventsSection"
import { PowerInterestField } from "./PowerInterestField"
import { groupByLabel, incidentEdges, type GraphView } from "./view"

/** Node summary panel opened with Enter / double-click / "Details". */
export function GraphInspector({
  workspaceId,
  view,
  nodeId,
  opportunityId,
  focusToken,
  isFocus,
  onClose,
  onSelect,
  onExpand,
  onFocus,
}: {
  workspaceId: string
  view: GraphView
  nodeId: string
  opportunityId?: string
  /** Changes when the user explicitly opens the panel: only then does focus move to the heading. */
  focusToken: number
  isFocus: boolean
  onClose: () => void
  onSelect: (id: string) => void
  onExpand: (id: string) => void
  onFocus: (id: string) => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus()
  }, [focusToken])
  // The record itself (properties and missing participants) through the entity page's query.
  const record = useNode(workspaceId, nodeId)
  const nodeTypes = useNodeTypes(workspaceId, { includeArchived: true })
  const node = view.nodes.get(nodeId)
  const nodeType = nodeTypes.data?.find((t) => t.id === node?.type.id)
  const defs = sortDefs(nodeType?.properties ?? [])
  const members = useMembers(workspaceId, { enabled: defs.some((d) => d.datatype === "user_ref") })
  const claimDetail = useDisclosure()
  if (!node) return null
  const groups = groupByLabel(incidentEdges(view, nodeId))
  const data = record.data

  return (
    <aside aria-labelledby="graph-inspector-title" onKeyDown={(e) => closeOnEscape(e, onClose)} className="flex w-full flex-col gap-4 overflow-y-auto border-b bg-card p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id="graph-inspector-title" ref={heading} tabIndex={-1} className="flex items-center gap-2 break-words text-lg font-semibold tracking-tight outline-none">
            <TypeChip label={node.type.label} color={node.type.key === OPPORTUNITY_KEY ? OPPORTUNITY_COLOR : node.type.color} />
            {node.display_name}
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary">{node.type.label}</Badge>
            {node.is_draft ? <Badge variant="outline">Incomplete</Badge> : null}
            {isFocus ? <Badge variant="outline">Focus</Badge> : null}
            {data ? (
              <>
                <ClaimMarks claim={data.claim} />
                <ClaimDetailToggle label={data.display_name} expanded={claimDetail.open} controls={claimDetail.id} onToggle={claimDetail.toggle} />
              </>
            ) : null}
          </div>
          {data && data.missing_participants.length > 0 ? (
            <p className="mt-2 text-sm">{incompleteParticipantsText(data, nodeType?.participants ?? [])}</p>
          ) : null}
        </div>
        <Button size="icon-sm" variant="ghost" aria-label="Close inspector" onClick={onClose}>
          <X aria-hidden />
        </Button>
      </div>

      {opportunityId ? <MedpiccTagsEditor key={`${opportunityId}:${nodeId}`} workspaceId={workspaceId} opportunityId={opportunityId} nodeId={nodeId} /> : null}

      {data && claimDetail.open ? (
        <ClaimDetail
          id={claimDetail.id}
          claim={data.claim}
          label={data.display_name}
        >
          <ClaimEvidence
            workspaceId={workspaceId}
            owner={{ kind: "node", id: data.id }}
            claimRef={{ kind: "node", id: data.id }}
            claim={data.claim}
            label={data.display_name}
            canAttach={false}
          />
        </ClaimDetail>
      ) : null}

      <div className="-mx-2 -my-1 flex flex-wrap gap-0.5">
        <Button asChild size="sm" variant="ghost" className="px-2 text-[13px] font-medium text-muted-foreground hover:text-foreground">
          {node.type.key === OPPORTUNITY_KEY ? (
            <Link to="/w/$workspaceId/opportunities/$opportunityId" params={{ workspaceId, opportunityId: nodeId }}>
              <ExternalLink aria-hidden /> Open opportunity
            </Link>
          ) : (
            <Link to="/w/$workspaceId/entities/$nodeId" params={{ workspaceId, nodeId }}>
              <ExternalLink aria-hidden /> Open entity page
            </Link>
          )}
        </Button>
        <Button size="sm" variant="ghost" className="px-2 text-[13px] font-medium text-muted-foreground hover:text-foreground" onClick={() => onExpand(nodeId)}>
          <Expand aria-hidden /> Expand
        </Button>
        {!isFocus ? (
          <Button size="sm" variant="ghost" className="px-2 text-[13px] font-medium text-muted-foreground hover:text-foreground" onClick={() => onFocus(nodeId)}>
            <Crosshair aria-hidden /> Focus
          </Button>
        ) : null}
      </div>

      {data?.groups?.length ? (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Groups">
          {data.groups.map((group) => <Badge key={group} variant="outline">{group}</Badge>)}
        </div>
      ) : null}

      {data && nodeType?.is_event ? <EventDetails key={`${data.id}:${data.version}`} workspaceId={workspaceId} node={data} /> : null}
      {data && nodeType?.is_milestone ? <MilestoneDetails key={`${data.id}:${data.version}`} workspaceId={workspaceId} node={data} /> : null}
      {data && nodeType?.has_power_interest ? <PowerInterestField workspaceId={workspaceId} node={data} /> : null}
      {data ? <LinkedEventsList workspaceId={workspaceId} nodeId={data.id} /> : null}
      {data && nodeType?.has_notes ? <NotesSection workspaceId={workspaceId} nodeId={data.id} /> : null}

      <PropertiesBlock
        defs={defs}
        values={data?.properties}
        members={members.data}
        loading={record.isPending || nodeTypes.isPending}
        error={record.isError && !isApiError(record.error, "unauthenticated") ? record.error : null}
        retry={() => void record.refetch()}
      />

      <section aria-labelledby="graph-inspector-rels" className="flex flex-col gap-2">
        <h3 id="graph-inspector-rels" className="text-sm font-semibold">
          Relationships in view
        </h3>
        {groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">No relationships shown in this view. Expand to load more.</p>
        ) : (
          groups.map(([label, rows]) => (
            <div key={label} role="group" aria-label={label} className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">{label}</span>
              <ul className="flex flex-col gap-0.5">
                {rows.map((r) => (
                  <li key={r.edge.id}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                      onClick={() => onSelect(r.other.id)}
                    >
                      <TypeChip label={r.other.type.label} color={r.other.type.color} />
                      <span className="truncate">{r.other.display_name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </section>
    </aside>
  )
}

/** Read-only properties (Unknown, Empty and Not applicable stay distinct, as on the entity page). */
function PropertiesBlock({
  defs,
  values,
  members,
  loading,
  error,
  retry,
}: {
  defs: PropertyDef[]
  values: Record<string, PropertyValue> | undefined
  members: readonly Member[] | undefined
  loading: boolean
  error: unknown
  retry: () => void
}) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-semibold">
        Properties
      </h3>
      {error ? (
        <div role="alert" className="flex flex-col items-start gap-2 text-sm">
          <span>{errorMessage(error)}</span>
          <Button size="sm" variant="outline" onClick={retry}>
            Try again
          </Button>
        </div>
      ) : loading ? (
        <p className="text-sm text-muted-foreground">Loading properties…</p>
      ) : defs.length === 0 ? (
        <p className="text-sm text-muted-foreground">This type has no properties.</p>
      ) : (
        <div className="flex flex-col gap-2">
          {defs.map((def) => (
            <PropertyRow key={def.key} def={def} value={values?.[def.key]} members={members} />
          ))}
        </div>
      )}
    </section>
  )
}

function PropertyRow({ def, value, members }: { def: PropertyDef; value: PropertyValue | undefined; members: readonly Member[] | undefined }) {
  const labelId = useId()
  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-col gap-0.5 text-sm">
      <span id={labelId} className="text-xs font-medium text-muted-foreground">
        {def.label}
      </span>
      <PropertyValueView def={def} value={value} members={members} />
      {def.is_temporal && value?.validity ? <ValidityText validity={value.validity} /> : null}
    </div>
  )
}
