import type { PropertyDef } from "@/api/types"

/** Property definitions in display order (unset order last), then by key: the entity page and table order. */
export function sortDefs(defs: readonly PropertyDef[]): PropertyDef[] {
  return [...defs].sort((a, b) => {
    const ao = a.display_order
    const bo = b.display_order
    if (ao !== bo) {
      if (ao == null) return 1
      if (bo == null) return -1
      return ao - bo
    }
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
  })
}
