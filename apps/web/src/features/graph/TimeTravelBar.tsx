import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { CalendarDays, ChevronLeft, ChevronRight, ListTree, Pause, Play, X } from "lucide-react"
import { useEffect, useId, useMemo, useRef, useState } from "react"

import { api, unwrap } from "@/api/client"
import type { components } from "@/api/schema"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ValueChange } from "@/components/ValueChange"
import { OctopusAiIcon } from "@/features/ai/OctopusAiIcon"
import { cn } from "@/lib/utils"

import { snapshotQuery, useSnapshot } from "./api"
import { graphKeys } from "./keys"
import { ImportantAround, ReplayHistogram, type ReplayHover } from "./ReplayHistogram"
import { compareSnapshots, endOfPreviousDay, type ReplayChange } from "./replayChanges"

type Step = components["schemas"]["ReplayStep"]
type TimelineChange = components["schemas"]["TimelineChange"]

/** One consistent format for a moment: 24-hour clock, UTC (the timeline's time zone), never "21:14 PM". */
const formatMoment = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", hourCycle: "h23", timeZone: "UTC" })
const formatDay = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" })
const formatTime = new Intl.DateTimeFormat(undefined, { timeStyle: "short", hourCycle: "h23", timeZone: "UTC" })
const SPEEDS = [0.5, 1, 2, 4] as const
const endOfDay = (day: string) => `${day}T23:59:59.999999Z`

/** The recorded steps of the workspace's graph, oldest first, plus its important events and notes. */
function useTimeline(workspaceId: string) {
  const timeline = useInfiniteQuery({
    queryKey: [...graphKeys.all(workspaceId), "replay", "timeline"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/graph/replay/timeline", {
      params: { path: { workspace_id: workspaceId }, query: { before: pageParam } },
    })),
    getNextPageParam: (last) => last.next_before ?? undefined,
  })
  const important = useQuery({
    queryKey: [...graphKeys.all(workspaceId), "replay", "important"],
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/timeline/important", {
      params: { path: { workspace_id: workspaceId } },
    })),
  })
  const steps = useMemo(() => timeline.data?.pages.flatMap((page) => page.steps).reverse() ?? [], [timeline.data])
  return { timeline, steps, important: important.data?.items ?? [] }
}

/**
 * Time travel's controller: a compact floating bar over the main graph (play, step, scrub, date, changes, back
 * to live). The graph itself is the main graph showing the snapshot at `at`; this bar only moves `at`.
 */
export function TimeTravelBar({ workspaceId, at, onAt, onExit, onOpenChange }: {
  workspaceId: string
  /** The moment shown (ISO). */
  at: string
  onAt: (at: string) => void
  onExit: () => void
  /** A change picked in the Changes panel: show that moment and select the record. */
  onOpenChange: (change: TimelineChange) => void
}) {
  const { timeline, steps, important } = useTimeline(workspaceId)
  const current = useSnapshot(workspaceId, at)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<number>(1)
  const [hovered, setHovered] = useState<number>()
  const dateInput = useRef<HTMLInputElement>(null)
  const dateId = useId()

  const atTime = Date.parse(at)
  const index = steps.findIndex((step) => step.at === at)
  // The step at or just before `at` (a date picked from the calendar may fall between steps).
  const position = index >= 0 ? index : steps.findLastIndex((step) => Date.parse(step.at) <= atTime)
  const previousAt = index >= 0 ? steps[index - 1]?.at : steps.findLast((step) => Date.parse(step.at) < atTime)?.at
  const nextAt = index >= 0 ? steps[index + 1]?.at : steps.find((step) => Date.parse(step.at) > atTime)?.at
  const loaded = current.isSuccess && !current.isPlaceholderData

  // Playback waits for each snapshot before moving on, so play, step and scrub always agree.
  // Playing stops by itself at the last step (no next moment).
  const running = playing && Boolean(nextAt)
  useEffect(() => {
    if (!running || !nextAt || !loaded) return
    const timer = window.setTimeout(() => onAt(nextAt), 1600 / speed)
    return () => window.clearTimeout(timer)
  }, [running, nextAt, loaded, speed, onAt])

  const go = (when: string | undefined) => {
    if (!when) return
    setPlaying(false)
    onAt(when)
  }
  const max = Math.max(steps.length - 1, 1)
  const pct = (i: number) => `${(Math.max(0, i) / max) * 100}%`
  const markers = useMemo(() => steps.map((step, i) => ({ i, step, size: step.daily_nodes + step.daily_relationships + step.daily_other })), [steps])
  const importantDays = useMemo(() => new Set(important.map((item) => item.date.slice(0, 10))), [important])
  const hoverStep = hovered !== undefined ? steps[hovered] : undefined

  return (
    <div role="group" aria-label="Time travel" className="@container/tt pointer-events-auto flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-[14px] border border-border/80 bg-card/95 px-2 py-1.5 shadow-menu backdrop-blur-sm">
      <div className="flex items-center">
        <BarButton label="Previous change" onClick={() => go(previousAt)} disabled={!previousAt}><ChevronLeft /></BarButton>
        <BarButton label={running ? "Pause replay" : "Play replay"} disabled={steps.length < 2}
          onClick={() => {
            if (running) return setPlaying(false)
            if (!nextAt && steps[0]) onAt(steps[0].at)
            setPlaying(true)
          }}>
          {running ? <Pause /> : <Play />}
        </BarButton>
        <BarButton label="Next change" onClick={() => go(nextAt)} disabled={!nextAt}><ChevronRight /></BarButton>
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" aria-label={`Playback speed: ${speed}×`}
                  className="h-7 min-w-9 px-1.5 text-xs font-medium tabular-nums text-muted-foreground hover:text-foreground">
                  {speed}×
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>Playback speed</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="start" side="top" className="w-36">
            <DropdownMenuLabel>Playback speed</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={String(speed)} onValueChange={(value) => setSpeed(Number(value))}>
              {SPEEDS.map((rate) => <DropdownMenuRadioItem key={rate} value={String(rate)}>{rate}×</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* The scrubber: thin track, indigo progress, one tick per recorded step (taller when more changed). */}
      <div className="relative order-last flex min-w-0 basis-full flex-col px-1.5 pt-1 @min-[40rem]/tt:order-none @min-[40rem]/tt:basis-0 @min-[40rem]/tt:flex-1">
        <div className="relative h-5">
          <div aria-hidden className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-muted" />
          <div aria-hidden className="absolute top-1/2 left-0 h-1 -translate-y-1/2 rounded-full bg-primary/80" style={{ width: pct(position) }} />
          {markers.map(({ i, step, size }) => (
            <span key={step.at} aria-hidden style={{ left: pct(i) }}
              className={cn("absolute top-1/2 w-px -translate-x-1/2 rounded-full",
                importantDays.has(step.day) ? "h-3.5 -translate-y-[85%] bg-amber-500" : size > 5 ? "h-3 -translate-y-[85%] bg-fg-faint" : "h-2 -translate-y-[80%] bg-fg-faint/70")} />
          ))}
          {steps.length > 1 ? (
            <input type="range" aria-label="Graph timeline" min={0} max={steps.length - 1} value={Math.max(0, position)}
              aria-valuetext={formatMoment.format(new Date(at)) + " UTC"}
              onChange={(event) => go(steps[Number(event.target.value)]?.at)}
              onPointerMove={(event) => {
                const box = event.currentTarget.getBoundingClientRect()
                setHovered(Math.round(((event.clientX - box.left) / box.width) * (steps.length - 1)))
              }}
              onPointerLeave={() => setHovered(undefined)}
              className="time-scrubber absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent" />
          ) : null}
          {hoverStep ? (
            <div role="tooltip" style={{ left: pct(hovered!) }}
              className="pointer-events-none absolute bottom-full mb-1.5 -translate-x-1/2 rounded-md bg-foreground px-2 py-1 text-[11px] whitespace-nowrap text-background shadow-menu">
              {formatMoment.format(new Date(hoverStep.at))} UTC · {stepSummary(hoverStep)}
            </div>
          ) : null}
        </div>
        {steps.length ? (
          <div className="flex justify-between text-[10.5px] leading-3 tabular-nums text-fg-faint">
            <span>{formatDay.format(new Date(steps[0]!.at))}</span>
            <span>{formatDay.format(new Date(steps.at(-1)!.at))}</span>
          </div>
        ) : null}
      </div>

      <div className="ml-auto flex items-center gap-0.5">
        <time dateTime={at} aria-live="polite" className="px-1 text-[13px] font-medium whitespace-nowrap tabular-nums">
          {formatMoment.format(new Date(at))} <span className="text-xs font-normal text-muted-foreground">UTC</span>
          {!loaded ? <span className="sr-only"> (loading)</span> : null}
        </time>
        <BarButton label="Pick a date" onClick={() => dateInput.current?.showPicker?.()}><CalendarDays /></BarButton>
        <input ref={dateInput} id={dateId} data-time-travel-date type="date" aria-label="Jump to date" tabIndex={-1}
          value={at.slice(0, 10)} onChange={(event) => event.target.value && go(endOfDay(event.target.value))}
          className="pointer-events-none absolute size-0 opacity-0" />
        <ChangesPopover workspaceId={workspaceId} at={at} steps={steps} important={important}
          hasMore={Boolean(timeline.hasNextPage)} loadingMore={timeline.isFetchingNextPage} onLoadMore={() => void timeline.fetchNextPage()}
          onGo={go} onOpenChange={(change) => {
            setPlaying(false)
            onOpenChange(change)
          }} />
        <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
        <BarButton label="Back to live graph" onClick={onExit}><X /></BarButton>
      </div>
      {timeline.isError ? <p role="alert" className="basis-full px-1.5 text-xs text-destructive">Couldn’t load the graph’s history. <button type="button" className="underline" onClick={() => void timeline.refetch()}>Try again</button></p> : null}
      {!timeline.isPending && steps.length === 0 ? <p className="basis-full px-1.5 text-xs text-muted-foreground">No recorded changes yet.</p> : null}
    </div>
  )
}

function stepSummary(step: Step) {
  const parts = [
    step.daily_nodes ? `${step.daily_nodes} ${step.daily_nodes === 1 ? "entity" : "entities"}` : null,
    step.daily_relationships ? `${step.daily_relationships} ${step.daily_relationships === 1 ? "relationship" : "relationships"}` : null,
    step.daily_other ? `${step.daily_other} other` : null,
  ].filter(Boolean)
  return parts.length ? `${parts.join(", ")} changed that day` : "Recorded change"
}

function BarButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={label} disabled={disabled} onClick={onClick}
          className="size-7 text-muted-foreground hover:text-foreground disabled:opacity-35 [&_svg]:size-4">
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** "Changes": what changed on the shown day, the activity histogram, important items and Octopilot's recap. */
function ChangesPopover({ workspaceId, at, steps, important, hasMore, loadingMore, onLoadMore, onGo, onOpenChange }: {
  workspaceId: string
  at: string
  steps: Step[]
  important: components["schemas"]["ImportantItem"][]
  hasMore: boolean
  loadingMore: boolean
  onLoadMore: () => void
  onGo: (at: string) => void
  onOpenChange: (change: TimelineChange) => void
}) {
  const [hover, setHover] = useState<ReplayHover>()
  const [recap, setRecap] = useState(false)
  const day = hover?.day ?? at.slice(0, 10)
  return (
    <Popover onOpenChange={(open) => { if (!open) setRecap(false) }}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="sm" aria-label="Changes" className="h-7 gap-1 px-1.5 text-xs font-medium text-muted-foreground hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground">
              <ListTree aria-hidden className="size-4" /><span className="hidden @min-[34rem]/tt:inline">Changes</span>
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Changes around this date</TooltipContent>
      </Tooltip>
      <PopoverContent side="top" align="end" sideOffset={10} aria-label="Changes"
        className="flex max-h-[min(34rem,70svh)] w-[min(30rem,calc(100vw-2rem))] flex-col gap-3 overflow-y-auto p-3 text-xs">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold">Changes on {formatDay.format(new Date(`${day}T00:00:00Z`))}</h2>
          <span className="text-muted-foreground">UTC</span>
        </div>
        <DayChanges workspaceId={workspaceId} day={day} category={hover?.category} />
        <ImportantAround items={important} day={day} />
        <ReplayHistogram steps={steps} day={at.slice(0, 10)} onInspect={setHover} onFocusDay={(focused) => setHover(focused ? { day: focused } : undefined)}
          onPick={(step) => onGo(step.at)} important={important} onPickDay={(markerDay) => onGo(endOfDay(markerDay))} />
        {hasMore ? <Button variant="ghost" size="sm" className="w-fit" disabled={loadingMore} onClick={onLoadMore}>{loadingMore ? "Loading…" : "Load earlier changes"}</Button> : null}
        {recap ? <DayRecap workspaceId={workspaceId} day={day} onOpen={onOpenChange} /> : (
          <Button size="sm" variant="outline" className="w-fit" onClick={() => setRecap(true)}>
            <OctopusAiIcon className="size-4" /> Summarize this day with Octopilot
          </Button>
        )}
      </PopoverContent>
    </Popover>
  )
}

function ChangeRow({ change }: { change: ReplayChange }) {
  const { action, label, values } = change
  return (
    <li className="grid gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={action === "Added" ? "font-medium text-emerald-700 dark:text-emerald-300" :
          action === "Removed" ? "font-medium text-red-700 dark:text-red-300" : "font-medium text-amber-800 dark:text-amber-300"}>{action}</span>
        {action === "Updated" ? <span className="font-medium">{label}</span> :
          <ValueChange before={action === "Removed" ? label : undefined} after={action === "Added" ? label : undefined} afterLabel="New value" />}
      </div>
      {values?.length ? (
        <dl className="grid gap-1 pl-2">
          {values.map(({ field, before, after }) => (
            <div key={field} className="flex flex-wrap items-center gap-1.5">
              <dt className="text-muted-foreground">{field}</dt>
              <dd><ValueChange before={before} after={after} afterLabel="New value" /></dd>
            </div>
          ))}
        </dl>
      ) : null}
    </li>
  )
}

/** The graph before and after one day, compared: what was added, removed or updated (lasting changes only). */
function DayChanges({ workspaceId, day, category }: { workspaceId: string; day: string; category?: ReplayHover["category"] }) {
  const before = useQuery(snapshotQuery(workspaceId, endOfPreviousDay(day)))
  const after = useQuery(snapshotQuery(workspaceId, endOfDay(day)))
  const changes = useMemo(() => before.data && after.data
    ? compareSnapshots(before.data, after.data).filter((change) => !category || change.category === category || (category === "attributes" && change.medpicc))
    : [], [before.data, after.data, category])
  if (before.isPending || after.isPending) return <p role="status" className="text-muted-foreground">Loading changes…</p>
  if (before.isError || after.isError) return (
    <Button size="sm" variant="ghost" className="w-fit" onClick={() => { void before.refetch(); void after.refetch() }}>Retry loading changes</Button>
  )
  if (!changes.length) return <p className="text-muted-foreground">No lasting changes on this day.</p>
  return (
    <ul aria-label="Changes on this day" className="grid gap-2 wrap-anywhere">
      {changes.slice(0, 30).map((change) => <ChangeRow key={`${change.id}:${change.category}`} change={change} />)}
      {changes.length > 30 ? <li className="text-muted-foreground">+{changes.length - 30} more</li> : null}
    </ul>
  )
}

const changeLabels = { added: "Added", removed: "Removed", updated: "Updated", recorded: "Recorded" }

/** Octopilot's recap of one day's recorded steps; each change opens that moment on the graph. */
function DayRecap({ workspaceId, day, onOpen }: { workspaceId: string; day: string; onOpen: (change: TimelineChange) => void }) {
  const result = useQuery({
    queryKey: [...graphKeys.all(workspaceId), "replay", "day-recap", day],
    queryFn: ({ signal }) => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/ai/timeline/recap", {
      params: { path: { workspace_id: workspaceId }, query: { day } },
      signal,
    })),
    staleTime: 15_000,
    retry: false,
  })
  return (
    <section aria-label="Octopilot timeline summary" className="grid gap-1.5 rounded-lg bg-ink-soft/60 p-2.5 wrap-anywhere">
      <h3 className="flex items-center gap-1.5 font-semibold"><OctopusAiIcon className="size-4" /> Octopilot summary</h3>
      {result.isPending ? <p role="status">Reading the day’s recorded steps…</p> :
        result.isError ? <Button size="sm" variant="ghost" className="w-fit" onClick={() => void result.refetch()}>Retry loading recap</Button> : <>
          <p className="text-[13px] leading-relaxed">{result.data.message}</p>
          {result.data.changes?.length ? (
            <ol aria-label="Recorded changes" className="grid gap-1">
              {result.data.changes.map((change) => (
                <li key={`${change.at}:${change.kind}:${change.id}:${change.action}:${change.detail ?? ""}`} className="flex flex-wrap items-baseline gap-x-2 border-l pl-2">
                  <time dateTime={change.at} className="tabular-nums text-muted-foreground">{formatTime.format(new Date(change.at))}</time>
                  <button type="button" className="text-left underline underline-offset-2" onClick={() => onOpen(change)}>
                    {changeLabels[change.action]} · {change.label}
                  </button>
                  {change.detail ? <span>{change.detail}</span> : null}
                </li>
              ))}
            </ol>
          ) : null}
          {result.data.truncated ? <p className="text-muted-foreground">This recap shows a subset of the day’s changes.</p> : null}
        </>}
    </section>
  )
}
