import { Expand, EyeOff, Scan } from "lucide-react"

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"

export function NodeMenu({ x, y, count, onExpand, onIsolate, onHide, onClose, onRestoreFocus }: {
  x: number
  y: number
  count: number
  onExpand: () => void
  onIsolate: () => void
  onHide: () => void
  onClose: () => void
  onRestoreFocus: () => void
}) {
  return (
    <DropdownMenu open modal={false} onOpenChange={(open) => { if (!open) onClose() }}>
      <DropdownMenuTrigger
        tabIndex={-1}
        aria-hidden
        className="pointer-events-none fixed size-px opacity-0"
        style={{ left: x, top: y }}
      />
      <DropdownMenuContent
        aria-label={count === 1 ? "Node actions" : `Actions for ${count} selected nodes`}
        className="w-auto min-w-36"
        sideOffset={0}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onRestoreFocus()
        }}
      >
        <DropdownMenuItem onSelect={onExpand}><Expand aria-hidden /> Expand</DropdownMenuItem>
        <DropdownMenuItem onSelect={onIsolate}><Scan aria-hidden /> Isolate</DropdownMenuItem>
        <DropdownMenuItem onSelect={onHide}><EyeOff aria-hidden /> Hide</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
