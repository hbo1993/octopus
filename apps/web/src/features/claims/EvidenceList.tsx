import type { Evidence } from "@/api/types"
import { InternalOnlyTag } from "@/components/InternalOnlyTag"
import { Badge } from "@/components/ui/badge"
import { formatDateValue } from "@/features/entities/dates"
import { formatDate } from "@/lib/format"
import { isSafeUrl } from "@/lib/url"

import { SOURCE_TYPE_LABEL } from "./labels"

/**
 * Evidence items, newest first (E01). Evidence is untrusted content: title, text and reference render as plain text
 * (React escapes them, never HTML), and a reference becomes a link only when it is an http(s) URL, opened with
 * `rel="noopener noreferrer"`. `targetLabel` names what each item supports (the entity page lists a node's and its
 * values' evidence together).
 */
export function EvidenceList({ items, targetLabel }: { items: readonly Evidence[]; targetLabel?: (item: Evidence) => string }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">No evidence recorded</p>
  return (
    <ul className="flex flex-col divide-y rounded-md border bg-card">
      {items.map((item) => (
        <li key={item.link_id} className="flex flex-col gap-1 px-3 py-2 text-sm">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary">{SOURCE_TYPE_LABEL[item.source_type]}</Badge>
            {item.title ? <span className="min-w-0 break-words font-medium">{item.title}</span> : null}
            {item.distribution === "internal_only" ? <InternalOnlyTag /> : null}
            {targetLabel ? <span className="text-xs text-muted-foreground">on {targetLabel(item)}</span> : null}
            {item.target.lifecycle === "superseded" ? <Badge variant="outline">on a previous value</Badge> : null}
          </div>
          {item.body ? <p className="whitespace-pre-wrap break-words">{item.body}</p> : null}
          {item.reference ? (
            isSafeUrl(item.reference) ? (
              <a href={item.reference} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline-offset-4 hover:underline">
                {item.reference}
              </a>
            ) : (
              <span className="break-all text-muted-foreground">{item.reference}</span>
            )
          ) : null}
          <p className="text-xs text-muted-foreground">
            Added by {item.author.display_name} on {formatDate(item.created_at)} ·{" "}
            {item.observed_on ? `Observed ${formatDateValue(item.observed_on, "day")}` : "Observed date unknown"}
          </p>
        </li>
      ))}
    </ul>
  )
}
