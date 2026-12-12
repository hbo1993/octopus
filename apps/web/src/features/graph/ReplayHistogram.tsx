import type { components } from "@/api/schema"

type Step = components["schemas"]["ReplayStep"]

const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" })
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000
const categories = [
  { key: "daily_nodes", label: "Entities", color: "bg-sky-500" },
  { key: "daily_relationships", label: "Relationships", color: "bg-emerald-500" },
  { key: "daily_other", label: "Attributes and MEDPICC", color: "bg-amber-500" },
] as const

const total = (step: Step) => step.daily_nodes + step.daily_relationships + step.daily_other

export function ReplayHistogram({ steps, day, onPick }: {
  steps: Step[]
  day?: string
  onPick: (at: string) => void
}) {
  // Steps arrive in chronological order. Picking a day shows its latest change.
  const buckets = [...new Map(steps.map((step) => [step.day, step])).values()]
  if (!buckets.length) return null
  const first = dayNumber(buckets[0].day)
  const span = dayNumber(buckets[buckets.length - 1].day) - first + 1
  const peak = Math.max(...buckets.map(total), 1)
  const selected = buckets.find((step) => step.day === day)

  return (
    <figure aria-label="Daily graph activity" className="grid gap-1.5 text-xs">
      <figcaption className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
        <span className="font-medium text-foreground">Changes per day · UTC</span>
        {categories.map((entry) => (
          <span key={entry.key} className="inline-flex items-center gap-1">
            <span aria-hidden className={`size-2 rounded-sm ${entry.color}`} />{entry.label}
          </span>
        ))}
        {selected ? <span className="ml-auto tabular-nums text-foreground">{total(selected)} {total(selected) === 1 ? "change" : "changes"} on {dayFormat.format(new Date(selected.day))}</span> : null}
      </figcaption>
      <div className="overflow-x-auto">
        <div style={{ minWidth: Math.min(span * 14, 12000) }}>
          <div className="relative h-12 border-b">
            {buckets.map((step) => {
              const date = dayFormat.format(new Date(step.day))
              const label = `${step.day}, ${total(step)} changes · ${step.daily_nodes} entities · ${step.daily_relationships} relationships · ${step.daily_other} attributes or MEDPICC`
              return (
                <button key={step.day} type="button" title={label} aria-label={label}
                  aria-pressed={step.day === day} onClick={() => onPick(step.at)}
                  className="absolute inset-y-0 flex -translate-x-1/2 flex-col justify-end rounded-sm focus-visible:outline-2 focus-visible:outline-primary aria-pressed:bg-primary/15"
                  style={{ left: `${(dayNumber(step.day) - first + 0.5) * 100 / span}%`, width: `clamp(3px, ${100 / span}%, 20px)` }}>
                  {categories.map((entry) => step[entry.key] > 0 ? (
                    <span key={entry.key} aria-hidden className={`w-full ${entry.color}`}
                      style={{ height: `${Math.max(2, step[entry.key] * 42 / peak)}px` }} />
                  ) : null)}
                  <span className="sr-only">{date}</span>
                </button>
              )
            })}
          </div>
          <div className="flex justify-between pt-0.5 text-muted-foreground">
            <span>{dayFormat.format(new Date(buckets[0].day))}</span>
            {span > 1 ? <span>{dayFormat.format(new Date(buckets[buckets.length - 1].day))}</span> : null}
          </div>
        </div>
      </div>
    </figure>
  )
}
