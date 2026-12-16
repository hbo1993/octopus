import { Keyboard } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"

/** Plain-language list of the canvas keys (graph/keyboard.ts). Keep in step with that map. */
const SHORTCUTS: { keys: string[]; action: string }[] = [
  { keys: ["←", "↑", "→", "↓"], action: "Select the nearest record in that direction" },
  { keys: ["Enter"], action: "Show the selected record's details" },
  { keys: ["]", "["], action: "Step through the selected record's relationships, next or previous" },
  { keys: ["Shift", "Enter"], action: "Show the selected relationship's details" },
  { keys: ["E"], action: "Expand: show the selected record's neighbours" },
  { keys: ["Shift", "E"], action: "Collapse: hide the neighbours again" },
  { keys: ["F"], action: "Centre the graph on the selected record" },
  { keys: ["P"], action: "Find a path to another record" },
  { keys: ["Space"], action: "Add or remove the record from the selection" },
  { keys: ["+", "−"], action: "Zoom in or out" },
  { keys: ["0"], action: "Fit the whole graph on screen" },
  { keys: ["Esc"], action: "Clear the selection" },
]

export function KeyboardShortcuts() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="ghost" className="h-6 gap-1 px-1.5 text-xs font-medium text-muted-foreground hover:text-foreground">
          <Keyboard aria-hidden /> Keyboard shortcuts
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Click the graph first, then use these keys.</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2.5 text-sm">
          {SHORTCUTS.map((shortcut) => (
            <div key={shortcut.action} className="contents">
              <dt className="flex gap-1">
                {shortcut.keys.map((key) => (
                  <kbd key={key} className="inline-flex h-6 min-w-6 items-center justify-center rounded border bg-muted px-1.5 font-sans text-xs font-medium">{key}</kbd>
                ))}
              </dt>
              <dd className="text-muted-foreground">{shortcut.action}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  )
}
