import { ArrowDown, ArrowUp, Plus, X } from "lucide-react"
import { useId, useState } from "react"

import type { PropertyOption } from "@/api/types"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

/**
 * Options of a select property. Saved options can only be deprecated (never deleted);
 * options added in this session can be reordered or removed before saving.
 */
export function OptionsEditor({
  saved = [],
  added,
  onAddedChange,
  deprecateKeys,
  onDeprecateKeysChange,
  error,
}: {
  saved?: PropertyOption[]
  added: string[]
  onAddedChange: (labels: string[]) => void
  deprecateKeys: string[]
  onDeprecateKeysChange: (keys: string[]) => void
  error?: string
}) {
  const [draft, setDraft] = useState("")
  const inputId = useId()
  const errorId = useId()

  const add = () => {
    const label = draft.trim()
    if (!label) return
    onAddedChange([...added, label])
    setDraft("")
  }
  const move = (index: number, delta: number) => {
    const next = [...added]
    const [item] = next.splice(index, 1)
    next.splice(index + delta, 0, item)
    onAddedChange(next)
  }

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={inputId} className="text-sm font-medium">
        Options
      </label>
      <ul className="flex flex-col gap-1" aria-label="Options">
        {[...saved]
          .sort((a, b) => a.order - b.order)
          .map((o) => {
            const deprecated = o.deprecated || deprecateKeys.includes(o.key)
            return (
              <li key={o.key} className="flex items-center gap-2 rounded-md border bg-surface-1 px-2 py-1 text-sm">
                <span className={deprecated ? "text-muted-foreground line-through" : undefined}>{o.label}</span>
                <span className="font-mono text-[11px] text-fg-faint">{o.key}</span>
                {deprecated ? <Badge variant="outline">Deprecated</Badge> : null}
                {!o.deprecated ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="ml-auto"
                    aria-label={`${deprecated ? "Keep" : "Deprecate"} option ${o.label}`}
                    onClick={() =>
                      onDeprecateKeysChange(
                        deprecated ? deprecateKeys.filter((k) => k !== o.key) : [...deprecateKeys, o.key],
                      )
                    }
                  >
                    {deprecated ? "Undo" : "Deprecate"}
                  </Button>
                ) : null}
              </li>
            )
          })}
        {added.map((label, i) => (
          <li key={`${label}-${i}`} className="flex items-center gap-1 rounded-md border border-dashed px-2 py-1 text-sm">
            <span>{label}</span>
            <Badge variant="secondary">New</Badge>
            <span className="ml-auto flex gap-0.5">
              <Button type="button" size="icon-xs" variant="ghost" disabled={i === 0} aria-label={`Move ${label} up`} onClick={() => move(i, -1)}>
                <ArrowUp aria-hidden />
              </Button>
              <Button type="button" size="icon-xs" variant="ghost" disabled={i === added.length - 1} aria-label={`Move ${label} down`} onClick={() => move(i, 1)}>
                <ArrowDown aria-hidden />
              </Button>
              <Button type="button" size="icon-xs" variant="ghost" aria-label={`Remove new option ${label}`} onClick={() => onAddedChange(added.filter((_, j) => j !== i))}>
                <X aria-hidden />
              </Button>
            </span>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Input
          id={inputId}
          value={draft}
          placeholder="Add an option"
          maxLength={120}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              add()
            }
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
        />
        <Button type="button" variant="outline" onClick={add}>
          <Plus aria-hidden /> Add option
        </Button>
      </div>
      {error ? (
        <p id={errorId} className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        Saved options can be deprecated but not deleted, so existing values stay valid.
      </p>
    </div>
  )
}
