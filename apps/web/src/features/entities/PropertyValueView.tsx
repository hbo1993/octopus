import type { Member, PropertyDef, PropertyValue } from "@/api/types"
import { Badge } from "@/components/ui/badge"
import { isSafeUrl } from "@/lib/url"

import { STATE_LABEL } from "./draft"
import { propertyText } from "./propertyText"

function OptionBadge({ def, optionKey }: { def: PropertyDef; optionKey: string }) {
  const option = def.options.find((o) => o.key === optionKey)
  return (
    <span className="inline-flex items-center gap-1.5">
      <span>{option?.label ?? optionKey}</span>
      {option?.deprecated ? (
        <Badge variant="outline" className="text-muted-foreground">
          Deprecated option
        </Badge>
      ) : null}
    </span>
  )
}

/**
 * Read-only value with the four explicit states (DATA_MODEL §4):
 * Unknown (nothing recorded, muted), Empty (known to have no value), Not applicable, or the value.
 */
export function PropertyValueView({
  def,
  value,
  members,
}: {
  def: PropertyDef
  value: PropertyValue | undefined
  /** Workspace members, to name user references; undefined while loading. */
  members?: readonly Member[]
}) {
  if (!value) return <span className="text-muted-foreground">{STATE_LABEL.unknown}</span>
  if (value.state === "empty") return <span className="italic text-muted-foreground">{STATE_LABEL.empty}</span>
  if (value.state === "none") return <span className="italic text-muted-foreground">{STATE_LABEL.none}</span>

  const v = value.value
  switch (def.datatype) {
    case "boolean":
      return <span>{propertyText(def, v)}</span>
    case "percentage":
    case "number":
    case "money":
      return <span className="tabular">{propertyText(def, v)}</span>
    case "date":
    case "date_range":
      return <span>{propertyText(def, v)}</span>
    case "user_ref": {
      // A former member's name is not returned (plan decision 7); never show the raw ID.
      if (value.former_member)
        return (
          <Badge variant="outline" className="text-muted-foreground">
            Former member
          </Badge>
        )
      const member = members?.find((m) => m.user_id === v)
      if (member) return <span>{member.display_name}</span>
      return <span className="text-muted-foreground">{members ? "Workspace member" : "Loading…"}</span>
    }
    case "single_select":
      return <OptionBadge def={def} optionKey={String(v)} />
    case "text_list": {
      const items = Array.isArray(v) ? (v as unknown[]).map(String) : []
      return (
        <ul className="list-disc space-y-0.5 pl-4" aria-label={def.label}>
          {items.map((item, i) => <li key={i} className="break-words">{item}</li>)}
        </ul>
      )
    }
    case "multi_select": {
      const keys = Array.isArray(v) ? (v as string[]) : []
      if (keys.length === 0) return <span className="italic text-muted-foreground">None selected</span>
      return (
        <ul className="flex flex-wrap gap-1.5" aria-label={def.label}>
          {keys.map((k) => (
            <li key={k}>
              <Badge variant="secondary" className="h-auto gap-1.5 py-0.5">
                <OptionBadge def={def} optionKey={k} />
              </Badge>
            </li>
          ))}
        </ul>
      )
    }
    case "url": {
      const url = String(v)
      return isSafeUrl(url) ? (
        <a href={url} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline-offset-4 hover:underline">
          {url}
        </a>
      ) : (
        <span className="break-all">{url}</span>
      )
    }
    case "long_text":
      return <p className="whitespace-pre-wrap break-words">{String(v)}</p>
    default:
      return <span className="break-words">{String(v)}</span>
  }
}
