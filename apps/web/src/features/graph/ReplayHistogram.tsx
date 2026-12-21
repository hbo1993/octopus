import { Star } from "lucide-react"
import type { ReactNode } from "react"

import type { components } from "@/api/schema"

import type { ReplayCategory } from "./replayChanges"

type Step = components["schemas"]["ReplayStep"]
export type ImportantItem = components["schemas"]["ImportantItem"]

const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" })
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000
export type ReplayHover = { day: string; category?: ReplayCategory }

const categories = [
  { key: "daily_nodes", category: "entities", label: "Entities", color: "bg-sky-500" },
  { key: "daily_relationships", category: "relationships", label: "Relationships", color: "bg-emerald-500" },
  { key: "daily_other", category: "attributes", label: "Attributes and MEDPICC", color: "bg-amber-500" },
] as const

const markerText = (item: ImportantItem) =>
  item.kind === "event" ? `Important event: ${item.title}, ${dayFormat.format(new Date(item.date))}`
    : `Important note on ${item.record_name}: ${item.title}, ${dayFormat.format(new Date(item.date))}`

/** Important events and notes within `days` of a day: what that period was in the project's life. */
export function ImportantAround({ items, day, days = 7 }: { items: ImportantItem[]; day: string; days?: number }) {
  const near = items.filter((item) => Math.abs(dayNumber(item.date) - dayNumber(day)) <= days)
  if (!near.length) return null
  return (
    <section aria-label="Important around this date" className="grid gap-1 rounded-md border bg-background p-2">
      <h4 className="font-medium">Around this date</h4>
      <ul className="grid gap-0.5">
        {near.map((item) => (
          <li key={`${item.kind}:${item.id}`} className="flex min-w-0 items-baseline gap-1.5">
            <Star aria-hidden className="size-3 shrink-0 translate-y-0.5 fill-amber-400 text-amber-500" />
            <span className="shrink-0 tabular-nums text-muted-foreground">{dayFormat.format(new Date(item.date))}</span>
            <span className="min-w-0 truncate">
              {item.kind === "event" ? item.title : <>{item.title} <span className="text-muted-foreground">· note on {item.record_name}</span></>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

const total = (step: Step) => step.daily_nodes + step.daily_relationships + step.daily_other

export function ReplayHistogram({ steps, day, onPick, onInspect, onFocusDay, preview, actions, important = [], onPickDay }: {
  steps: Step[]
  day?: string
  onPick: (step: Step) => void
  /** Important events (at their date) and notes (at the day written), marked above the bars. */
  important?: ImportantItem[]
  onPickDay?: (day: string) => void
  onInspect: (hover?: ReplayHover) => void
  onFocusDay: (day?: string) => void
  preview?: ReactNode
  actions?: ReactNode
}) {
  // Steps arrive in chronological order. Picking a day shows its latest change.
  const buckets = [...new Map(steps.map((step) => [step.day, step])).values()]
  if (!buckets.length) return null
  const first = dayNumber(buckets[0].day)
  const span = dayNumber(buckets[buckets.length - 1].day) - first + 1
  const peak = Math.max(...buckets.map(total), 1)
  const selected = buckets.find((step) => step.day === day)
  const markers = [...important.reduce((byDay, item) => {
    const offset = dayNumber(item.date) - first
    if (offset >= 0 && offset < span) byDay.set(item.date, [...(byDay.get(item.date) ?? []), item])
    return byDay
  }, new Map<string, ImportantItem[]>())]

  return (
    <figure aria-label="Daily graph activity" className="grid min-w-0 gap-1.5 text-xs"
      onPointerLeave={() => onInspect()}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onFocusDay()
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          onInspect()
          onFocusDay()
        }
      }}>
      <figcaption className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
        <span className="font-medium text-foreground">Changes per day · UTC</span>
        {categories.map((entry) => (
          <span key={entry.key} className="inline-flex items-center gap-1">
            <span aria-hidden className={`size-2 rounded-sm ${entry.color}`} />{entry.label}
          </span>
        ))}
        {markers.length ? (
          <span className="inline-flex items-center gap-1">
            <Star aria-hidden className="size-3 fill-amber-400 text-amber-500" />Important
          </span>
        ) : null}
        {selected ? <span className="ml-auto tabular-nums text-foreground">{total(selected)} {total(selected) === 1 ? "change" : "changes"} on {dayFormat.format(new Date(selected.day))}</span> : null}
      </figcaption>
      <div className="overflow-x-auto">
        <div style={{ minWidth: Math.min(span * 14, 12000) }}>
          {markers.length ? (
            <ul aria-label="Important events and notes" className="relative h-4">
              {markers.map(([markerDay, items]) => {
                const text = items.map(markerText).join("; ")
                return (
                  <li key={markerDay} className="absolute top-0 -translate-x-1/2" style={{ left: `${(dayNumber(markerDay) - first + 0.5) * 100 / span}%` }}>
                    <button type="button" aria-label={text} title={text} data-important-day={markerDay}
                      className="flex rounded-sm focus-visible:outline-2 focus-visible:outline-primary"
                      onPointerEnter={() => onInspect({ day: markerDay })}
                      onFocus={() => { onInspect(); onFocusDay(markerDay) }}
                      onClick={() => onPickDay?.(markerDay)}>
                      <Star aria-hidden className="size-3.5 fill-amber-400 text-amber-500" />
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : null}
          <div className="relative h-12 border-b">
            {buckets.map((step) => {
              const date = dayFormat.format(new Date(step.day))
              const label = `${step.day}, ${total(step)} changes · ${step.daily_nodes} entities · ${step.daily_relationships} relationships · ${step.daily_other} attributes or MEDPICC`
              return (
                <button key={step.day} type="button" aria-label={label}
                  aria-pressed={step.day === day} onClick={() => onPick(step)}
                  onFocus={() => { onInspect(); onFocusDay(step.day) }}
                  onPointerEnter={() => onInspect({ day: step.day })}
                  className="absolute inset-y-0 flex -translate-x-1/2 flex-col justify-end rounded-sm focus-visible:outline-2 focus-visible:outline-primary aria-pressed:bg-primary/15"
                  style={{ left: `${(dayNumber(step.day) - first + 0.5) * 100 / span}%`, width: `clamp(3px, ${100 / span}%, 20px)` }}>
                  {categories.map((entry) => step[entry.key] > 0 ? (
                    <span key={entry.key} data-category={entry.category} aria-hidden className={`w-full ${entry.color}`}
                      onPointerEnter={() => onInspect({ day: step.day, category: entry.category })}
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
      {preview}
      {actions}
    </figure>
  )
}
