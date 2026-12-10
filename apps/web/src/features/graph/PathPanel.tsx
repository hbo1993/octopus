import { X } from "lucide-react"
import { useMemo } from "react"

import { errorMessage } from "@/api/problem"
import { Button } from "@/components/ui/button"

import { classifyGraphError, type GraphPaths } from "./api"
import { closeOnEscape } from "./panelKeys"
import { emptyPathsCopy, NOT_FOUND_COPY, pathSentence, TRUNCATED_PATHS_COPY } from "./paths"
import type { GraphView } from "./view"

function errorCopy(error: unknown): { title: string; text: string } {
  switch (classifyGraphError(error)) {
    case "not_found":
      return { title: "Not found", text: NOT_FOUND_COPY }
    case "node_archived":
      return { title: "Archived entity", text: "One of these entities is archived. Archived entities aren't searched." }
    case "traversal_timeout":
      return { title: "Too large to search in time", text: "Searching for connections took too long. Try again later." }
    default:
      return { title: "Couldn't find connections", text: errorMessage(error) }
  }
}

/**
 * The path view's side list (UI_DESIGN §3b path view): each path as a sentence read along the path.
 * Status text is plain: the page's live region announces it once. Esc inside the panel clears the path
 * (the page returns focus to the canvas), like the inspectors.
 */
export function PathPanel({
  paths,
  view,
  endNames,
  only,
  onOnly,
  onClear,
  error,
}: {
  /** The requested ends and the result once loaded. */
  paths: { from: string; to: string; data?: GraphPaths }
  view: GraphView
  /** Names for ends that are neither in view nor on a path (read separately by the page). */
  endNames?: ReadonlyMap<string, string>
  only: number | null
  onOnly: (index: number | null) => void
  onClear: () => void
  error: unknown
}) {
  const data = paths.data
  const nodes = useMemo(() => new Map([...view.nodes, ...(data?.nodes ?? []).map((n) => [n.id, n] as const)]), [view.nodes, data])
  const edges = useMemo(() => new Map([...view.edges, ...(data?.edges ?? []).map((e) => [e.id, e] as const)]), [view.edges, data])
  const name = (id: string) => nodes.get(id)?.display_name ?? endNames?.get(id) ?? "this entity"
  const failure = error ? errorCopy(error) : null

  return (
    <section
      role="region"
      aria-label="Paths"
      onKeyDown={(e) => closeOnEscape(e, onClear)}
      className="flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-l bg-card p-4 text-sm"
    >
      <div className="flex items-start justify-between gap-2">
        <h2 className="font-semibold">
          Paths from {name(paths.from)} to {name(paths.to)}
        </h2>
        <Button size="sm" variant="ghost" className="h-7 shrink-0" onClick={onClear}>
          <X aria-hidden /> Clear path
        </Button>
      </div>
      {failure ? (
        <div className="flex flex-col gap-1">
          <p className="font-medium">{failure.title}</p>
          <p className="text-muted-foreground">{failure.text}</p>
        </div>
      ) : !data ? (
        <p className="text-muted-foreground">
          Finding connections…
        </p>
      ) : data.paths.length === 0 ? (
        <p className="text-muted-foreground">
          {emptyPathsCopy(data)}
        </p>
      ) : (
        <>
          <ol className="flex flex-col gap-2">
            {data.paths.map((p, i) => (
              <li key={`${p.node_ids.join()}|${p.relationship_ids.join()}`} className="flex flex-col gap-1.5 rounded-md border p-2">
                <span className="text-xs text-muted-foreground">
                  {p.relationship_ids.length} {p.relationship_ids.length === 1 ? "step" : "steps"}
                </span>
                <p data-path-sentence>{pathSentence(p, nodes, edges)}</p>
                <span>
                  <Button size="sm" variant={only === i ? "default" : "outline"} className="h-7" aria-pressed={only === i} onClick={() => onOnly(only === i ? null : i)}>
                    Show only this path
                  </Button>
                </span>
              </li>
            ))}
          </ol>
          {data.truncated ? <p className="text-xs text-muted-foreground">{TRUNCATED_PATHS_COPY}</p> : null}
        </>
      )}
    </section>
  )
}
