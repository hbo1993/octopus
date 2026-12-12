import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { ArrowLeft, ChevronLeft, ChevronRight, Pause, Play } from "lucide-react"
import { useEffect, useMemo, useState } from "react"

import { api, unwrap } from "@/api/client"
import type { components } from "@/api/schema"
import { ErrorState, PageSkeleton } from "@/components/states/States"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useNodeTypes, useRelationshipTypes } from "@/features/ontology/api"
import { GraphCanvas } from "@/graph/GraphCanvas"
import type { Positions } from "@/graph/positions"
import { seedFromString } from "@/graph/seed"

import { graphKeys } from "./keys"
import { ReplayHistogram } from "./ReplayHistogram"
import { replayDemoSnapshot, replayDemoSteps } from "./replayDemo"
import { relationshipColorFor, toCanvasElements } from "./view"

type Snapshot = components["schemas"]["ReplaySnapshot"]
const formatStep = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" })
const empty: Snapshot = { nodes: [], edges: [], attributes: {}, truncated: false }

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

function snapshotEntries(snapshot: Snapshot) {
  const nodeNames = new Map(snapshot.nodes.map((node) => [node.id, node.display_name]))
  return [
    ...snapshot.nodes.map((node) => [
      node.id,
      { label: node.display_name, value: JSON.stringify([node, snapshot.attributes[node.id]]) },
    ] as const),
    ...snapshot.edges.map((edge) => [
      edge.id,
      {
        label: [nodeNames.get(edge.source_id), edge.label, nodeNames.get(edge.target_id)].join(" · "),
        value: JSON.stringify(edge),
      },
    ] as const),
  ]
}

function compare(before: Snapshot, after: Snapshot) {
  const old = new Map(snapshotEntries(before))
  const changes: { id: string; label: string; action: "Added" | "Updated" | "Removed" }[] = []
  for (const [id, next] of snapshotEntries(after)) {
    const prior = old.get(id)
    if (prior?.value !== next.value) {
      const label = prior && prior.label !== next.label ? `${prior.label} → ${next.label}` : next.label
      changes.push({ id, label, action: prior ? "Updated" : "Added" })
    }
    old.delete(id)
  }
  for (const [id, item] of old) changes.push({ id, label: item.label, action: "Removed" })
  return changes
}

export function GraphReplay({ workspaceId, onExit }: { workspaceId: string; onExit: () => void }) {
  const [demo, setDemo] = useState(false)
  return <ReplayPlayer key={String(demo)} workspaceId={workspaceId} demo={demo}
    onToggleDemo={() => setDemo(!demo)} onExit={onExit} />
}

function ReplayPlayer({ workspaceId, demo, onToggleDemo, onExit }: {
  workspaceId: string
  demo: boolean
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
  const steps = useMemo(() => demo ? replayDemoSteps :
    timeline.data?.pages.flatMap((page) => page.steps).reverse() ?? [], [demo, timeline.data])
  const [openedAt] = useState(Date.now)
  const [active, setActive] = useState<string>()
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [selection, setSelection] = useState<string[]>([])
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
  const historical = current.data ?? empty
  const changes = useMemo(
    () => current.data && !current.isPlaceholderData && (previous.data || !previousAt)
      ? compare(previous.data ?? empty, current.data) : [],
    [current.data, current.isPlaceholderData, previous.data, previousAt],
  )
  const view = useMemo(() => ({
    nodes: new Map(historical.nodes.map((node) => [node.id, node])),
    edges: new Map(historical.edges.map((edge) => [edge.id, edge])),
    total: historical.nodes.length,
    capped: historical.truncated,
  }), [historical])
  const selected = selection[0]
  const selectedNode = view.nodes.get(selected)
  const selectedEdge = view.edges.get(selected)
  const elements = useMemo(() => {
    const icons = new Map((nodeTypes.data ?? []).map((type) => [type.id, type.icon]))
    const subtitles = new Map((nodeTypes.data ?? []).flatMap((type) => type.properties.map((prop) => [prop.id, prop] as const)))
    return toCanvasElements(view, icons, {
      secondaryProperties: subtitles,
      relationshipColor: relationshipColorFor(relationshipTypes.data ?? []),
    })
  }, [view, nodeTypes.data, relationshipTypes.data])

  useEffect(() => {
    if (!playing || !nextAt || !current.isSuccess || current.isPlaceholderData) return
    const timer = window.setTimeout(() => setActive(nextAt), 1600 / speed)
    return () => window.clearTimeout(timer)
  }, [playing, nextAt, speed, current.isSuccess, current.isPlaceholderData])

  const go = (when: string | undefined) => {
    setPlaying(false)
    if (when) setActive(when)
  }

  return (
    <section aria-label="Graph time travel" className="flex h-full min-h-0 flex-col">
      <header className="grid shrink-0 gap-2 border-b bg-card px-3 py-2">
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
        <ReplayHistogram steps={steps} day={at?.slice(0, 10)} onPick={go} />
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
      </header>
      {!demo && timeline.isError ? <ErrorState error={timeline.error} onRetry={() => void timeline.refetch()} /> :
        current.isError ? <ErrorState error={current.error} onRetry={() => void current.refetch()} /> :
        (!demo && timeline.isPending) || (!!at && current.isPending) ? <PageSkeleton /> : (
          <div className="relative flex min-h-0 flex-1 flex-col">
            {historical.truncated ? <p className="px-3 py-1 text-xs text-muted-foreground">This snapshot exceeds the display limit of 300 entities or 5,000 relationships.</p> : null}
            {historical.nodes.length ? (
              <GraphCanvas label="Historical graph" className="bg-background" elements={elements} positions={positions}
                layout={{ strategy: "incremental", seed: seedFromString(workspaceId), fitRevision: at, animate: false }}
                selection={selection} activeId={selectedNode?.id ?? selectedEdge?.id ?? historical.nodes[0]?.id}
                interaction={{ connect: false, dragPin: false, openOnTap: true }}
                overlays={{ halos: changes.filter((change) => change.action !== "Removed").map((change) => change.id) }}
                on={{ select: setSelection, activate: (id) => setSelection([id]), connectRequest: () => {}, expandRequest: () => {},
                  keyCommand: () => {}, positionsChanged: (delta) => setPositions((prior) => ({ ...prior, ...delta })) }} />
            ) : <p className="p-4 text-sm text-muted-foreground">No entities at this time.</p>}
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
                {changes.map(({ id, action, label }) => <li key={id} className="flex items-baseline gap-1.5 py-0.5">
                  <span className={action === "Added" ? "font-medium text-emerald-700 dark:text-emerald-300" :
                    action === "Removed" ? "font-medium text-red-700 dark:text-red-300" :
                    "font-medium text-amber-800 dark:text-amber-300"}>{action}</span>
                  <span>{label}</span>
                </li>)}
              </ul>
            </details> : null}
          </div>
        )}
    </section>
  )
}
