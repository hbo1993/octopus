import { Pencil } from "lucide-react"
import type { ReactNode } from "react"

import { errorMessage } from "@/api/problem"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

export type Choice<T extends string> = { value: T; label: ReactNode; hint?: string }

/**
 * A labelled value that reads as plain text, with a small edit button for editors. The button opens the
 * choices; picking one saves straight away. Viewers see only the value. Used in the inspector so it reads
 * as a record, not a form.
 */
export function InlineChoice<T extends string>({ label, value, display, choices, canEdit, pending, error, onSelect }: {
  label: string
  value: T
  display: ReactNode
  choices: Choice<T>[]
  canEdit: boolean
  pending?: boolean
  error?: unknown
  onSelect: (value: T) => void
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-0.5 text-sm">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <div className="-my-0.5 flex min-h-7 items-center gap-1">
        <span className="min-w-0 whitespace-nowrap">{display}</span>
        {canEdit ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="icon" variant="ghost" className="size-7 text-muted-foreground hover:text-foreground"
                aria-label={`Change ${label.toLowerCase()}`} disabled={pending}>
                <Pencil aria-hidden className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-60">
              <DropdownMenuRadioGroup value={value} onValueChange={(next) => { if (next !== value) onSelect(next as T) }}>
                {choices.map((choice) => (
                  <DropdownMenuRadioItem key={choice.value} value={choice.value}>
                    <span className="flex flex-col whitespace-nowrap">
                      <span>{choice.label}</span>
                      {choice.hint ? <span className="text-xs text-muted-foreground">{choice.hint}</span> : null}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      {error ? <p role="alert" className="text-xs text-destructive">{errorMessage(error)}</p> : null}
    </div>
  )
}
