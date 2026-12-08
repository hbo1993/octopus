import { useEffect, useRef } from "react"

/** Register a ⌘/Ctrl + Shift + <key> shortcut. */
export function useModShiftHotkey(key: string, handler: () => void) {
  const ref = useRef(handler)
  useEffect(() => {
    ref.current = handler
  })
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === key.toLowerCase()) {
        event.preventDefault()
        ref.current()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [key])
}
