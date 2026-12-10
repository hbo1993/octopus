import { useId, useState } from "react"

/** Open state and region id for a claim detail disclosure (the `[i]` toggle and the region it controls). */
export function useDisclosure() {
  const id = useId()
  const [open, setOpen] = useState(false)
  return { id, open, toggle: () => setOpen((o) => !o) }
}
