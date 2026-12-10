import type { KeyboardEvent } from "react"

/** Esc inside a panel closes it (the page returns focus to the canvas). Dialogs render in a portal, outside the panel's DOM, so their Esc only closes the dialog. */
export function closeOnEscape(event: KeyboardEvent<HTMLElement>, onClose: () => void) {
  if (event.key !== "Escape" || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return
  event.preventDefault()
  onClose()
}
