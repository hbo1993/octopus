import { X } from "lucide-react"
import { useId, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

export const ALIAS_MAX = 300
export const ALIASES_MAX = 20

/**
 * Other names an entity is known by. Type and press Enter (or Add) to add; each chip has a remove button.
 * Duplicate detection by name key is the server's job (`duplicate_alias` arrives in `errors` by index).
 */
export function AliasesField({
  value,
  onChange,
  errors = {},
}: {
  value: string[]
  onChange: (aliases: string[]) => void
  errors?: Record<number, string>
}) {
  const [text, setText] = useState("")
  const inputRef = useRef<HTMLInputElement>(null)
  const inputId = useId()
  const hintId = useId()
  const errorBase = useId()
  const trimmed = text.trim()
  const full = value.length >= ALIASES_MAX
  const tooLong = trimmed.length > ALIAS_MAX
  const hint = full ? `At most ${ALIASES_MAX} aliases.` : tooLong ? `Use at most ${ALIAS_MAX} characters.` : null

  const add = () => {
    if (!trimmed || full || tooLong) return
    onChange([...value, trimmed])
    setText("")
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={inputId}>Add alias</Label>
      {value.length > 0 ? (
        <ul aria-label="Aliases" className="flex flex-wrap gap-1.5">
          {value.map((alias, i) => {
            const errorId = `${errorBase}-${i}`
            const error = errors[i]
            return (
              <li
                key={`${i}:${alias}`}
                aria-label={alias}
                aria-describedby={error ? errorId : undefined}
                className={`flex max-w-full flex-col gap-0.5 ${error ? "text-destructive" : ""}`}
              >
                <span
                  className={`inline-flex max-w-full items-center gap-1 rounded-md border py-0.5 pr-0.5 pl-2 text-sm ${error ? "border-destructive" : ""}`}
                >
                  <span className="truncate">{alias}</span>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-6"
                    aria-label={`Remove alias ${alias}`}
                    onClick={() => {
                      onChange(value.filter((_, j) => j !== i))
                      inputRef.current?.focus() // the removed chip's button is gone; keep keyboard focus nearby
                    }}
                  >
                    <X aria-hidden className="size-3.5" />
                  </Button>
                </span>
                {error ? (
                  <span id={errorId} className="text-xs">
                    {error}
                  </span>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}
      <div className="flex gap-2">
        <Input
          ref={inputRef}
          id={inputId}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault() // Enter adds the alias; it never submits the surrounding form
              add()
            }
          }}
          aria-describedby={hint ? hintId : undefined}
          aria-invalid={tooLong ? true : undefined}
          disabled={full}
        />
        <Button type="button" variant="outline" onClick={add} disabled={!trimmed || full || tooLong}>
          Add
        </Button>
      </div>
      {hint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">Other names this entity is known by. Press Enter to add.</p>
      )}
    </div>
  )
}
