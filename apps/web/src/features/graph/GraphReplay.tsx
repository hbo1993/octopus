import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { ArrowLeft, ChevronLeft, ChevronRight, Pause, Play } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"

import { api, unwrap } from "@/api/client"
import type { components } from "@/api/schema"
import { ErrorState, PageSkeleton } from "@/components/states/States"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ValueChange } from "@/components/ValueChange"
import { OctopusAiIcon } from "@/features/ai/OctopusAiIcon"
import { useChannelMap } from "@/features/channels/api"
import { useGroups } from "@/features/groups/api"
import { useNodeTypes, useRelationshipTypes } from "@/features/ontology/api"
import { GraphCanvas, type GraphCanvasHandle } from "@/graph/GraphCanvas"
import type { Positions } from "@/graph/positions"
import { seedFromString } from "@/graph/seed"

import { GraphLegend } from "./GraphLegend"
import { GroupedGraph, type ColumnLayout } from "./GroupedGraph"
import { NodeMenu } from "./NodeMenu"
import { graphKeys } from "./keys"
import { ImportantAround, ReplayHistogram, type ReplayHover } from "./ReplayHistogram"
import { compareSnapshots, emptySnapshot, endOfPreviousDay, type ReplayChange } from "./replayChanges"
import { replayDemoRecap, replayDemoSnapshot, replayDemoSteps } from "./replayDemo"
import { filterView, relationshipColorFor, toCanvasElements, type GraphFilters } from "./view"

const formatStep = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" })
const formatDay = new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeZone: "UTC" })

function useSnapshot(workspaceId: string, at: string | undefined, demo: boolean, retain = false) {
  return useQuery({
    queryKey: [...graphKeys.all(workspaceId), "replay", demo ? "demo" : "snapshot", at],
    queryFn: () => demo ? replayDemoSnapshot(at!) : unwrap(api.GET("/api/v1/workspaces/{workspace_id}/graph/replay/snapshot", {
      params: { path: { workspace_id: workspaceId }, query: { at: at! } },
    })),
    enabled: !!at,
    staleTime: 5_000,
    placeholderData: retain ? keepPreviousData : undefined,
  })
}

function ReplayChangeRow({ change }: { change: ReplayChange }) {
  const { action, label, values } = change
  return (
    <li className="grid gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={action === "Added" ? "font-medium text-emerald-700 dark:text-emerald-300" :
          action === "Removed" ? "font-medium text-red-700 dark:text-red-300" :
          "font-medium text-amber-800 dark:text-amber-300"}>{action}</span>
        {action === "Updated" ? <span className="font-medium">{label}</span> :
          <ValueChange before={action === "Removed" ? label : undefined}
            after={action === "Added" ? label : undefined} afterLabel="New value" />}
      </div>
      {values?.length ? (
        <dl className="grid gap-1">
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

function ReplayDayDetails({ workspaceId, demo, inspect }: {
  workspaceId: string
  demo: boolean
  inspect: ReplayHover
}) {
  const before = useSnapshot(workspaceId, endOfPreviousDay(inspect.day), demo)
  const after = useSnapshot(workspaceId, `${inspect.day}T23:59:59.999999Z`, demo)
  const pending = before.isPending || after.isPending
  const failed = before.isError || after.isError
  const changes = useMemo(() => before.data && after.data
    ? compareSnapshots(before.data, after.data).filter((change) => !inspect.category || change.category === inspect.category ||
      (inspect.category === "attributes" && change.medpicc))
    : [], [before.data, after.data, inspect.category])
  const date = formatDay.format(new Date(inspect.day))
  return (
    <section aria-label="Day highlights"
      className="grid gap-1 rounded-md border bg-background p-2 text-xs wrap-anywhere">
      <h2 className="font-semibold">
        {inspect.category ? `${inspect.category[0].toUpperCase()}${inspect.category.slice(1)} highlights` : "Day highlights"} · {date}
      </h2>
      {pending ? <p>Loading changes…</p> : failed ? (
        <Button size="sm" variant="ghost" className="w-fit" onClick={() => { void before.refetch(); void after.refetch() }}>
          Retry loading changes
        </Button>
      ) : changes.length ? (
        <ul className="grid max-h-28 gap-2 overflow-auto" aria-label="Highlights">
          {changes.slice(0, 5).map((change) => (
            <ReplayChangeRow key={`${change.id}:${change.category}`} change={change} />
          ))}
          {changes.length > 5 ? <li>+{changes.length - 5} more</li> : null}
        </ul>
      ) : <p>No lasting {inspect.category === "attributes" ? "attribute" : inspect.category === "entities" ? "entity" :
        inspect.category === "relationships" ? "relationship" : "graph"} changes visible in these snapshots.</p>}
      {!pending && !failed ? <p className="text-muted-foreground">
        Compares the graph before and after {date}.{before.data?.truncated || after.data?.truncated ? " The snapshots are limited to the records displayed." : ""}
      </p> : null}
    </section>
  )
}

const changeLabels = { added: "Added", removed: "Removed", updated: "Updated", recorded: "Recorded" }

function ReplayDayRecap({ workspaceId, demo, day, onOpen }: {
  workspaceId: string
  demo: boolean
  day: string
  onOpen: (change: components["schemas"]["TimelineChange"]) => void
}) {
  const result = useQuery({
    queryKey: [...graphKeys.all(workspaceId), "replay", demo ? "demo-recap" : "day-recap", day],
    queryFn: ({ signal }) => demo ? replayDemoRecap(day) :
      unwrap(api.GET("/api/v1/workspaces/{workspace_id}/ai/timeline/recap", {
        params: { path: { workspace_id: workspaceId }, query: { day } },
        signal,
      })),
    staleTime: 15_000,
    retry: false,
  })

  return (
    <section aria-label="Octopilot timeline summary" className="grid gap-1.5 rounded-md border bg-background p-2 text-xs wrap-anywhere">
      <h2 className="font-semibold">Octopilot summary · {formatDay.format(new Date(day))}</h2>
      {result.isPending ? <p role="status">Reading the day’s recorded steps…</p> :
        result.isError ? <Button size="sm" variant="ghost" className="w-fit" onClick={() => void result.refetch()}>
          Retry loading recap
        </Button> : <>
          <p className="text-sm leading-relaxed">{result.data.message}</p>
          {result.data.changes?.length ? (
            <ol aria-label="Recorded changes" className="grid max-h-28 gap-1 overflow-auto">
              {result.data.changes.map((change) => (
                <li key={`${change.at}:${change.kind}:${change.id}:${change.action}:${change.detail ?? ""}`}
                  className="flex flex-wrap items-baseline gap-x-2 border-l pl-2">
                  <time dateTime={change.at} className="text-muted-foreground">
                    {new Date(change.at).toLocaleTimeString(undefined, { timeZone: "UTC", timeStyle: "medium" })} UTC
                  </time>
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

export function GraphReplay({ workspaceId, initialAt, initialItem, initialFilters, initialLayout, onExit }: {
  workspaceId: string
  initialAt?: string
  initialItem?: string
  initialFilters: GraphFilters
  initialLayout?: ColumnLayout
  onExit: () => void
}) {
  const [demo, setDemo] = useState(false)
  return <ReplayPlayer key={String(demo)} workspaceId={workspaceId} demo={demo}
    initialAt={demo ? undefined : initialAt} initialItem={demo ? undefined : initialItem}
    initialFilters={initialFilters} initialLayout={initialLayout} onToggleDemo={() => setDemo(!demo)} onExit={onExit} />
}

function ReplayPlayer({ workspaceId, demo, initialAt, initialItem, initialFilters, initialLayout, onToggleDemo, onExit }: {
  workspaceId: string
  demo: boolean
  initialAt?: string
  initialItem?: string
  initialFilters: GraphFilters
  initialLayout?: ColumnLayout
  onToggleDemo: () => void
  onExit: () => void
}) {
  const timeline = useInfiniteQuery({
    queryKey: [...graphKeys.all(workspaceId), "replay", "timeline"],
    enabled: !demo,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/graph/replay/timeline", {
      params: { path: { workspace_id: workspaceId }, query: { before: pageParam } },
    })),
    getNextPageParam: (last) => last.next_before ?? undefined,
  })
  // Important events and notes, marked on the timeline (the demo has none).
  const important = useQuery({
    queryKey: [...graphKeys.all(workspaceId), "replay", "important"],
    enabled: !demo,
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/timeline/important", {
      params: { path: { workspace_id: workspaceId } },
    })),
  })
  const importantItems = demo ? [] : important.data?.items ?? []
  const steps = useMemo(() => demo ? replayDemoSteps :
    timeline.data?.pages.flatMap((page) => page.steps).reverse() ?? [], [demo, timeline.data])
  const [openedAt] = useState(Date.now)
  const [active, setActive] = useState(initialAt)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [hover, setHover] = useState<ReplayHover>()
  const [focusedDay, setFocusedDay] = useState<string>()
  const [pinnedDay, setPinnedDay] = useState<string>()
  const [summaryDay, setSummaryDay] = useState<string>()
  const [selection, setSelection] = useState<string[]>(() => initialItem ? [initialItem] : [])
  const [positions, setPositions] = useState<Positions>({})
  const at = active ?? (demo ? steps[0]?.at :
    steps.findLast((step) => Date.parse(step.at) <= openedAt)?.at ?? steps[0]?.at)
  const index = steps.findIndex((step) => step.at === at)
  const previousAt = index < 0 && at
    ? steps.findLast((step) => Date.parse(step.at) < Date.parse(at))?.at
    : steps[index - 1]?.at
  const nextAt = index < 0 && at
    ? steps.find((step) => Date.parse(step.at) > Date.parse(at))?.at
    : steps[index + 1]?.at
  const current = useSnapshot(workspaceId, at, demo, true)
  const previous = useSnapshot(workspaceId, previousAt, demo)
  const nodeTypes = useNodeTypes(workspaceId, { includeArchived: true })
  const relationshipTypes = useRelationshipTypes(workspaceId, { includeArchived: true })
  const historical = current.data ?? emptySnapshot
  const changes = useMemo(
    () => current.data && !current.isPlaceholderData && (previous.data || !previousAt)
      ? compareSnapshots(previous.data ?? emptySnapshot, current.data) : [],
    [current.data, current.isPlaceholderData, previous.data, previousAt],
  )
  const fullView = useMemo(() => ({
    nodes: new Map(historical.nodes.map((node) => [node.id, node])),
    edges: new Map(historical.edges.map((edge) => [edge.id, edge])),
    total: historical.nodes.length,
    capped: historical.truncated,
  }), [historical])
  const [filters, setFilters] = useState(initialFilters)
  const [layout, setLayout] = useState(initialLayout)
  const [search, setSearch] = useState("")
  const [menu, setMenu] = useState<{ id: string; x: number; y: number }>()
  const canvas = useRef<GraphCanvasHandle>(null)
  const [centerRequest, setCenterRequest] = useState<{ id: string }>()
  useEffect(() => {
    if (centerRequest) canvas.current?.center(centerRequest.id)
  }, [centerRequest])
  const [visibilityHistory, setVisibilityHistory] = useState<Array<{
    allowed: ReadonlySet<string> | null
    hidden: ReadonlySet<string>
  }>>([])
  const [emptyVisibility] = useState(() => ({ allowed: null, hidden: new Set<string>() }))
  const visibility = visibilityHistory.at(-1) ?? emptyVisibility
  const setVisibility = (next: (typeof visibilityHistory)[number]) =>
    setVisibilityHistory((history) => [...history, next])
  const undoVisibility = () => setVisibilityHistory((history) => history.slice(0, -1))
  const groups = useGroups(workspaceId, layout === "group" && !demo)
  // Channels are joined from the current list (archived ones included), like the live graph.
  const channels = useChannelMap(workspaceId, !demo)
  const view = useMemo(() => filterView(fullView, filters, visibility), [fullView, filters, visibility])
  const iconMap = useMemo(() => new Map((nodeTypes.data ?? []).map((type) => [type.id, type.icon])), [nodeTypes.data])
  const colorFor = useMemo(() => relationshipColorFor(relationshipTypes.data ?? []), [relationshipTypes.data])
  const types = [...new Map([...fullView.nodes.values()].map((node) => [node.type.id, node.type])).values()]
  const relationships = [...new Map([...fullView.edges.values()].map((edge) => [edge.type_key, {
    key: edge.type_key, label: edge.label, symmetric: edge.is_symmetric, color: colorFor(edge.type_key),
  }])).values()]
  const matches = search.trim() ? [...view.nodes.values()].filter((node) =>
    node.display_name.toLowerCase().includes(search.trim().toLowerCase())).slice(0, 8) : []
  const openMenu = (id: string, point: { x: number; y: number }) => {
    if (view.nodes.has(id)) setMenu({ id, ...point })
  }
  function expand(id: string) {
    if (!visibility.allowed || !fullView.nodes.has(id)) return
    const allowed = new Set(visibility.allowed)
    for (const edge of fullView.edges.values()) {
      if (filters.relationshipTypes.has(edge.type_key)) continue
      if (edge.source_id === id) allowed.add(edge.target_id)
      if (edge.target_id === id) allowed.add(edge.source_id)
    }
    setVisibility({ ...visibility, allowed })
  }
  const selected = selection[0]
  const selectedNode = view.nodes.get(selected)
  const selectedEdge = view.edges.get(selected)
  const elements = useMemo(() => {
    const subtitles = new Map((nodeTypes.data ?? []).flatMap((type) => type.properties.map((prop) => [prop.id, prop] as const)))
    return toCanvasElements(view, iconMap, {
      secondaryProperties: subtitles,
      relationshipColor: colorFor,
      channels,
    })
  }, [view, nodeTypes.data, iconMap, colorFor, channels])

  useEffect(() => {
    if (!playing || !nextAt || !current.isSuccess || current.isPlaceholderData) return
    const timer = window.setTimeout(() => setActive(nextAt), 1600 / speed)
    return () => window.clearTimeout(timer)
  }, [playing, nextAt, speed, current.isSuccess, current.isPlaceholderData])

  const go = (when: string | undefined) => {
    setPlaying(false)
    setPinnedDay(undefined)
    setSummaryDay(undefined)
    if (when) setActive(when)
  }

  const previewDay = focusedDay ?? pinnedDay
  const inspected = hover ?? (previewDay ? { day: previewDay } : undefined)
  const summaryTarget = inspected?.day ?? at?.slice(0, 10)
  return (
    <section aria-label="Graph time travel" className="flex h-full min-h-0 flex-col" onKeyDown={(event) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "z" &&
          visibilityHistory.length && !(event.target instanceof HTMLInputElement)) {
        event.preventDefault()
        undoVisibility()
      }
    }}>
      <header className="order-last grid max-h-[42svh] shrink-0 gap-2 overflow-auto border-t bg-card px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={onExit}><ArrowLeft aria-hidden /> Back to live graph</Button>
          <Button variant={demo ? "secondary" : "outline"} size="sm" onClick={onToggleDemo}>
            {demo ? "My graph history" : "Try replay demo"}
          </Button>
          <Button variant="outline" size="icon-sm" aria-label="Previous change" onClick={() => go(previousAt)} disabled={!previousAt}>
            <ChevronLeft aria-hidden />
          </Button>
          <Button variant="outline" size="icon-sm" aria-label={playing && nextAt ? "Pause replay" : "Play replay"} disabled={steps.length < 2}
            onClick={() => {
              if (playing && nextAt) {
                setPlaying(false)
                return
              }
              if (!active || !nextAt) setActive(steps[0]?.at)
              setPinnedDay(undefined)
              setSummaryDay(undefined)
              setPlaying(true)
            }}>
            {playing && nextAt ? <Pause aria-hidden /> : <Play aria-hidden />}
          </Button>
          <Button variant="outline" size="icon-sm" aria-label="Next change" onClick={() => go(nextAt)} disabled={!nextAt}>
            <ChevronRight aria-hidden />
          </Button>
          <label className="flex items-center gap-1.5 text-xs">
            Speed
            <select aria-label="Playback speed" value={speed} onChange={(event) => setSpeed(Number(event.target.value))}
              className="h-8 rounded-md border bg-background px-2">
              {[0.25, 0.5, 1, 2, 4].map((rate) => <option key={rate} value={rate}>{rate}×</option>)}
            </select>
          </label>
          <time className="text-sm font-medium tabular-nums" dateTime={at}>
            {at ? `${formatStep.format(new Date(at))} UTC` : "Graph history"}
          </time>
          <label className="ml-auto flex items-center gap-2 text-xs">
            Jump to date
            <Input aria-label="Jump to date" type="date" value={at?.slice(0, 10) ?? ""}
              onChange={(event) => {
                if (event.target.value) go(`${event.target.value}T23:59:59.999999Z`)
              }} className="h-8 w-auto" />
          </label>
        </div>
        {demo ? <p className="text-xs font-medium">Demo · Project Atlas</p> : null}
        <ReplayHistogram steps={steps} day={at?.slice(0, 10)} onInspect={setHover} onFocusDay={setFocusedDay}
          onPick={(step) => {
            go(step.at)
            setPinnedDay(step.day)
          }}
          important={importantItems}
          onPickDay={(markerDay) => {
            go(`${markerDay}T23:59:59.999999Z`)
            setPinnedDay(markerDay)
          }}
          preview={inspected || importantItems.length ? (
            <>
              {inspected ? <ReplayDayDetails workspaceId={workspaceId} demo={demo} inspect={inspected} /> : null}
              {summaryTarget ? <ImportantAround items={importantItems} day={summaryTarget} /> : null}
            </>
          ) : undefined}
          actions={summaryTarget ? (
            <Button size="sm" variant="outline" className="w-fit" aria-label="Octopilot — summarize day"
              aria-expanded={summaryDay === summaryTarget} onClick={() => {
                setPlaying(false)
                setSummaryDay((prior) => prior === summaryTarget ? undefined : summaryTarget)
              }}>
              <OctopusAiIcon className="size-4" /> Summarize with Octopilot
            </Button>
          ) : null} />
        {steps.length > 1 ? <input aria-label="Graph timeline" type="range" min={0} max={steps.length - 1}
          value={index >= 0 ? index : Math.max(0, steps.findIndex((step) => step.at === previousAt))}
          aria-valuetext={at ? `${formatStep.format(new Date(at))} UTC` : undefined}
          onChange={(event) => go(steps[Number(event.target.value)]?.at)} /> : null}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span role="status">{current.isFetching ? "Loading graph…" :
            `${historical.nodes.length} ${historical.nodes.length === 1 ? "entity" : "entities"} · ${historical.edges.length} ${historical.edges.length === 1 ? "relationship" : "relationships"}`}</span>
          {steps.length > 1 && index >= 0 ? <span>Step {index + 1} of {steps.length}</span> : null}
          {!demo && !timeline.isPending && steps.length === 1 ? <span>One recorded step. Try the replay demo to see a longer history.</span> : null}
          {!demo && timeline.hasNextPage ? <Button variant="ghost" size="sm" disabled={timeline.isFetchingNextPage}
            onClick={() => void timeline.fetchNextPage()}>Load earlier changes</Button> : null}
        </div>
        {summaryDay ? <ReplayDayRecap workspaceId={workspaceId} demo={demo} day={summaryDay} onOpen={(change) => {
          setPlaying(false)
          setActive(change.view_at)
          setSelection([change.id])
        }} /> : null}
      </header>
      <div className="relative z-20 flex shrink-0 flex-wrap items-center gap-2 border-b bg-card px-3 py-2">
        <div className="relative">
          <Input id="historical-search" aria-label="Search historical entities" placeholder="Search historical entities" value={search}
            onChange={(event) => setSearch(event.target.value)} />
          {search.trim() ? <ul aria-label="Historical search results" className="absolute top-full left-0 z-30 w-full rounded-md border bg-card p-1 shadow">
            {matches.length ? matches.map((node) => <li key={node.id}>
              <Button size="sm" variant="ghost" className="w-full justify-start" onClick={() => {
                setSelection([node.id])
                setCenterRequest({ id: node.id })
                setSearch("")
              }}>{node.display_name}</Button>
            </li>) : <li className="p-2 text-xs">No visible entities match.</li>}
          </ul> : null}
        </div>
        <select aria-label="Historical graph layout" className="h-8 rounded-md border bg-background px-2 text-sm"
          value={layout ?? ""} onChange={(event) => setLayout(event.target.value === "group" ? "group" : event.target.value === "type" ? "type" : undefined)}>
          <option value="">Free layout</option><option value="group">By group</option><option value="type">By node type</option>
        </select>
        {visibilityHistory.length ? <Button size="sm" variant="outline" onClick={undoVisibility}>Undo</Button> : null}
        {visibility.allowed || visibility.hidden.size ? <Button size="sm" variant="outline"
          onClick={() => setVisibility({ allowed: null, hidden: new Set() })}>Show all nodes</Button> : null}
      </div>
      <GraphLegend nodes={types} relationships={relationships} icons={iconMap} filters={filters} onChange={setFilters} />
      {!demo && timeline.isError ? <ErrorState error={timeline.error} onRetry={() => void timeline.refetch()} /> :
        current.isError ? <ErrorState error={current.error} onRetry={() => void current.refetch()} /> :
        (!demo && timeline.isPending) || (!!at && current.isPending) ? <PageSkeleton /> : (
          <div className="relative flex min-h-0 flex-1 flex-col">
            {historical.truncated ? <p className="px-3 py-1 text-xs text-muted-foreground">This snapshot exceeds the display limit of 300 entities or 5,000 relationships.</p> : null}
            {layout && view.nodes.size ? (
              <GroupedGraph layout={layout} groups={demo ? undefined : groups.data} view={view} elements={elements}
                expandedView={at ?? ""} fit selection={selection} overlays={{ halos: changes.filter((change) => change.action !== "Removed").map((change) => change.id) }}
                onNode={(id, extend) => setSelection(extend ? selection.includes(id) ? selection.filter((item) => item !== id) : [...selection, id] : [id])}
                onEdge={(id) => setSelection([id])} onNodeMenu={openMenu} />
            ) : view.nodes.size ? (
              <GraphCanvas ref={canvas} label="Historical graph" className="bg-background" elements={elements} positions={positions}
                layout={{ strategy: "incremental", seed: seedFromString(workspaceId), fitRevision: `${at}:${visibilityHistory.length}`, animate: false }}
                selection={selection} activeId={selectedNode?.id ?? selectedEdge?.id ?? view.nodes.keys().next().value}
                interaction={{ connect: false, dragPin: false, openOnTap: true }}
                overlays={{ halos: changes.filter((change) => change.action !== "Removed").map((change) => change.id) }}
                on={{ select: setSelection, activate: (id) => setSelection([id]), connectRequest: () => {}, expandRequest: expand, nodeMenu: openMenu,
                  keyCommand: (command) => {
                    if (command === "expand" && selectedNode) expand(selectedNode.id)
                    if (command === "focus" && selectedNode) canvas.current?.center(selectedNode.id)
                    if (command === "clear") setSelection([])
                  }, positionsChanged: (delta) => setPositions((prior) => ({ ...prior, ...delta })) }} />
            ) : <p className="p-4 text-sm text-muted-foreground">{historical.nodes.length ? "No entities match the current view." : "No entities at this time."}</p>}
            {selectedNode || selectedEdge ? (
              <aside aria-label="Historical details" className="absolute inset-x-2 bottom-10 max-h-[45%] overflow-auto rounded-md border bg-card p-3 text-sm shadow sm:inset-x-auto sm:right-3 sm:w-64">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-semibold">{selectedNode?.display_name ?? selectedEdge?.label}</h2>
                  <Button variant="ghost" size="sm" onClick={() => setSelection([])}>Close</Button>
                </div>
                {selectedNode ? <dl className="grid gap-1 break-words">
                  <div><dt className="text-xs text-muted-foreground">Type</dt><dd>{selectedNode.type.label}</dd></div>
                  {selectedNode.groups?.length ? <div><dt className="text-xs text-muted-foreground">Groups</dt><dd>{selectedNode.groups.join(", ")}</dd></div> : null}
                  {Object.entries(historical.attributes[selected] ?? {}).map(([key, value]) => (
                    <div key={key}><dt className="text-xs text-muted-foreground">{key}</dt><dd>{typeof value === "string" ? value : JSON.stringify(value) ?? "—"}</dd></div>
                  ))}
                </dl> : selectedEdge ? <p>{view.nodes.get(selectedEdge.source_id)?.display_name} → {view.nodes.get(selectedEdge.target_id)?.display_name}</p> : null}
              </aside>
            ) : null}
            {changes.length ? <details className="shrink-0 border-t bg-card p-2 text-xs">
              <summary className="cursor-pointer font-medium">{changes.length} {changes.length === 1 ? "change" : "changes"} from previous step</summary>
              <ul className="my-1 max-h-32 overflow-auto">
                {changes.map((change) => (
                  <ReplayChangeRow key={`${change.id}:${change.category}`} change={change} />
                ))}
              </ul>
            </details> : null}
          </div>
        )}
      {menu && view.nodes.has(menu.id) ? <NodeMenu x={menu.x} y={menu.y} count={1}
        onExpand={() => expand(menu.id)}
        onIsolate={() => setVisibility({ ...visibility, allowed: new Set([menu.id]) })}
        onHide={() => setVisibility({ ...visibility, hidden: new Set([...visibility.hidden, menu.id]) })}
        onClose={() => setMenu(undefined)}
        onRestoreFocus={() => document.getElementById("historical-search")?.focus()} /> : null}
    </section>
  )
}
