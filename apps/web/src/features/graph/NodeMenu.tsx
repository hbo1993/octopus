import { Archive, CalendarPlus, Expand, EyeOff, Link2, Scan, Trash2 } from "lucide-react"

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"

export function NodeMenu({ x, y, count, onExpand, onIsolate, onHide, onConnect, onLinkTogether, onAddEvent, onArchive, onDelete, onClose, onRestoreFocus }: {
  x: number
  y: number
  count: number
  onExpand: () => void
  onIsolate: () => void
  onHide: () => void
  /** Editors, one node: link it to another record. */
  onConnect?: () => void
  /** Editors, two nodes: create a relationship between them. */
  onLinkTogether?: () => void
  /** Create one event linked to every selected record. */
  onAddEvent?: () => void
  /** Editors: archive the node(s) (hidden everywhere, history kept, can be restored). */
  onArchive?: () => void
  /** Editors: delete the node(s), each after the usual impact preview. */
  onDelete?: () => void
  onClose: () => void
  onRestoreFocus: () => void
}) {  return (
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
        {onConnect ? <DropdownMenuItem onSelect={onConnect}><Link2 aria-hidden /> Link to…</DropdownMenuItem> : null}
        {onLinkTogether ? <DropdownMenuItem onSelect={onLinkTogether}><Link2 aria-hidden /> Link together…</DropdownMenuItem> : null}
        {onAddEvent ? <DropdownMenuItem onSelect={onAddEvent}><CalendarPlus aria-hidden /> {count > 1 ? `Add event with ${count}…` : "Add event…"}</DropdownMenuItem> : null}
        {onArchive || onDelete ? <DropdownMenuSeparator /> : null}
        {onArchive ? <DropdownMenuItem onSelect={onArchive}><Archive aria-hidden /> {count > 1 ? `Archive ${count}` : "Archive"}</DropdownMenuItem> : null}
        {onDelete ? (
          <>
            <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 aria-hidden /> {count > 1 ? `Delete ${count}…` : "Delete…"}</DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
