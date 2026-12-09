/** Small coloured initial for a node type (colour comes from the workspace's own configuration). */
export function TypeChip({ label, color }: { label: string; color?: string | null }) {
  return (
    <span
      aria-hidden
      className="grid size-5 shrink-0 place-items-center rounded text-[11px] font-semibold text-white"
      style={{ backgroundColor: color ?? "var(--muted-foreground)" }}
    >
      {label.trim().charAt(0).toUpperCase() || "?"}
    </span>
  )
}
