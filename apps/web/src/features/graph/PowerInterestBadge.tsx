import { POWER_INTEREST_BY_KEY, powerInterestBadgeUrl, type PowerInterest } from "./powerInterest"

export function PowerInterestBadge({ value, className }: { value: PowerInterest; className?: string }) {
  const entry = POWER_INTEREST_BY_KEY.get(value)
  return (
    <span className={className ?? "inline-flex items-center gap-1.5 text-sm"} title={entry?.meaning}>
      <img src={powerInterestBadgeUrl(value)} alt="" aria-hidden className="size-4 shrink-0" />
      <span>{entry?.label ?? value}</span>
    </span>
  )
}
