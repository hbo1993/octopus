import { useId, useState, type ReactNode } from "react"

import { errorMessage } from "@/api/problem"
import type { Claim, ClaimHistory, EvidenceOwner, HistoryEntry, PropertyDef, PropertyValue } from "@/api/types"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { PropertyValueView } from "@/features/entities/PropertyValueView"
import { ValidityText } from "@/features/relationships/ValidityText"
import type { Validity } from "@/features/relationships/validity"
import { formatDate } from "@/lib/format"

import { useHistory } from "./api"
import { CLAIM_TYPE_LABEL, DISTRIBUTION_LABEL, VERIFICATION_LABEL } from "./labels"

const VERB: Record<HistoryEntry["change"], string> = {
  superseded: "Superseded",
  corrected: "Corrected",
  ended: "Ended",
  cleared: "Cleared",
  dimension_change: "Changed",
}

type Dimension = "claim_type" | "verification" | "distribution"
const DIMENSION: Record<Dimension, { label: string; values: Record<string, string> }> = {
  claim_type: { label: "Claim type", values: CLAIM_TYPE_LABEL },
  verification: { label: "Verification", values: VERIFICATION_LABEL },
  distribution: { label: "Distribution", values: DISTRIBUTION_LABEL },
}

/** The value a dimension had after an entry: the next newer change of that key on the same target, else the current claim. */
function after(items: readonly HistoryEntry[], index: number, key: Dimension, current?: Record<string, Claim>): string | undefined {
  const entry = items[index]
  for (let i = index - 1; i >= 0; i--) {
    const newer = items[i]
    if (newer.change === "dimension_change" && newer.target.id === entry.target.id && key in newer.prior) return String(newer.prior[key])
  }
  return current?.[entry.target.id]?.[key]
}

function Before({ children }: { children: ReactNode }) {
  return (
    <p className="flex flex-wrap items-center gap-1 text-xs">
      <span className="text-muted-foreground">Before:</span> {children}
    </p>
  )
}

function Detail({
  entry,
  index,
  history,
  propertyDefs,
  currentClaims,
}: {
  entry: HistoryEntry
  index: number
  history: ClaimHistory
  propertyDefs?: readonly PropertyDef[]
  currentClaims?: Record<string, Claim>
}) {
  const prior = entry.prior
  if (entry.change === "dimension_change") {
    return (
      <>
        {(Object.keys(DIMENSION) as Dimension[])
          .filter((key) => key in prior)
          .map((key) => {
            const { label, values } = DIMENSION[key]
            const to = after(history.items, index, key, currentClaims)
            const from = values[String(prior[key])] ?? String(prior[key])
            return <p key={key} className="text-xs">{`${label}: ${from} → ${to ? (values[to] ?? to) : "?"}`}</p>
          })}
      </>
    )
  }
  if (entry.target.kind === "property_value") {
    const def = propertyDefs?.find((d) => d.key === entry.target.property_key)
    const value = { state: prior.state, value: prior.value } as PropertyValue
    return (
      <>
        <Before>{def ? <PropertyValueView def={def} value={value} /> : <span>{prior.state === "value" ? JSON.stringify(prior.value) : String(prior.state)}</span>}</Before>
        {prior.validity ? <Before><ValidityText validity={prior.validity as Validity} /></Before> : null}
      </>
    )
  }
  return (
    <>
      {"display_name" in prior ? <Before><span>{String(prior.display_name)}</span></Before> : null}
      {"validity" in prior ? <Before><ValidityText validity={prior.validity as Validity} /></Before> : null}
      {"context_node_id" in prior ? (
        <Before>
          <span>{prior.context_node_id ? `in ${history.names[String(prior.context_node_id)] ?? "a deleted entity"}` : "no context"}</span>
        </Before>
      ) : null}
    </>
  )
}

/**
 * What a claim said before (G12), newest first. Every value is rendered as text (React escapes it). A value entry
 * renders through `PropertyValueView` when its definition is given, so Unknown, Empty and Not applicable stay distinct.
 */
export function HistoryList({
  history,
  propertyDefs,
  currentClaims,
}: {
  history: ClaimHistory
  propertyDefs?: readonly PropertyDef[]
  /** Current claims by ID, to show the value a dimension changed to on the newest change. */
  currentClaims?: Record<string, Claim>
}) {
  if (history.items.length === 0) return <p className="text-sm text-muted-foreground">No changes recorded yet.</p>
  return (
    <div className="flex flex-col gap-1">
      <ul className="flex flex-col divide-y rounded-md border bg-card">
        {history.items.map((entry, index) => {
          const field = entry.target.property_key ? propertyDefs?.find((d) => d.key === entry.target.property_key)?.label ?? entry.target.property_key : null
          return (
            <li key={`${entry.target.id}-${entry.at}-${entry.change}-${index}`} className="flex flex-col gap-1 px-3 py-2 text-sm">
              <p>
                {field ? <span className="font-medium">{`${field}: `}</span> : null}
                {`${VERB[entry.change]} by ${entry.actor.display_name} · ${formatDate(entry.at)}`}
              </p>
              <Detail entry={entry} index={index} history={history} propertyDefs={propertyDefs} currentClaims={currentClaims} />
              {entry.note ? <p className="whitespace-pre-wrap break-words text-xs">{`Reason: ${entry.note}`}</p> : null}
            </li>
          )
        })}
      </ul>
      {history.truncated ? <p className="text-xs text-muted-foreground">Showing the latest 200 changes.</p> : null}
    </div>
  )
}

/** A "Show history" disclosure inside a ClaimDetail; loads the owner's history on demand. */
export function ClaimHistorySection({
  workspaceId,
  owner,
  propertyDefs,
  currentClaims,
}: {
  workspaceId: string
  owner: EvidenceOwner
  propertyDefs?: readonly PropertyDef[]
  currentClaims?: Record<string, Claim>
}) {
  const [open, setOpen] = useState(false)
  const regionId = useId()
  const history = useHistory(workspaceId, owner, { enabled: open })
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button type="button" size="sm" variant="ghost" aria-expanded={open} aria-controls={open ? regionId : undefined} onClick={() => setOpen((o) => !o)}>
          {open ? "Hide history" : "Show history"}
        </Button>
      </div>
      {open ? (
        <div id={regionId} role="group" aria-label="History">
          {history.isPending ? (
            <div role="status" aria-label="Loading history">
              <Skeleton className="h-4 w-2/3" />
            </div>
          ) : history.error ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
              <span>{`Couldn't load history. ${errorMessage(history.error)}`}</span>
              <Button type="button" size="sm" variant="outline" onClick={() => void history.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <HistoryList history={history.data} propertyDefs={propertyDefs} currentClaims={currentClaims} />
          )}
        </div>
      ) : null}
    </div>
  )
}
