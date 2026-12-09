import { ICON_COMPONENTS } from "@/graph/reactflow/icons"
import { isKnownIcon } from "@/lib/iconLabels"
import { cn } from "@/lib/utils"

/**
 * A node type's icon, inline and decorative (`aria-hidden`): always pair it with the type label.
 * Renders nothing when the key is null or not in the curated set (unknown is never drawn as a guess).
 */
export function TypeIcon({ iconKey, className }: { iconKey: string | null | undefined; className?: string }) {
  if (!isKnownIcon(iconKey)) return null
  const Icon = ICON_COMPONENTS[iconKey as keyof typeof ICON_COMPONENTS]
  return <Icon aria-hidden data-icon={iconKey} className={cn("size-4 shrink-0", className)} />
}
