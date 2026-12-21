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
  // Laid out like a property row in the inspector: label over value, the pencil on the right on hover.
  return (
    <div role="group" aria-label={label} className="group/prop -mx-1.5 flex items-start gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-muted/50">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        <span className="min-w-0">{display}</span>
        {error ? <p role="alert" className="text-xs text-destructive">{errorMessage(error)}</p> : null}
      </div>
      {canEdit ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="icon-sm" variant="ghost" title={`Edit ${label}`}
              className="shrink-0 text-muted-foreground opacity-0 group-hover/prop:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
              aria-label={`Change ${label.toLowerCase()}`} disabled={pending}>
              <Pencil aria-hidden />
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
  )
}
