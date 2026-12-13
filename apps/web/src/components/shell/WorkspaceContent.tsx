import { Outlet, useRouterState } from "@tanstack/react-router"
import { lazy, Suspense, useState } from "react"

import { PageSkeleton } from "@/components/states/States"
import { parsePath, type GraphSearch } from "@/features/graph/viewState"

import { AppShell } from "./AppShell"

const WorkspaceGraph = lazy(() => import("@/features/graph/GraphPage").then(({ GraphPage }) => ({ default: GraphPage })))

export function WorkspaceContent({ workspaceId }: { workspaceId: string }) {
  const graphSearch = useRouterState({
    select: (state) => state.matches.find((match) => match.routeId === "/w/$workspaceId/graph")?.search as GraphSearch | undefined,
  })
  const [lastGraphSearch, setLastGraphSearch] = useState<GraphSearch>()
  const graphActive = graphSearch !== undefined
  if (graphSearch && graphSearch !== lastGraphSearch) setLastGraphSearch(graphSearch)
  const remembered = graphSearch ?? lastGraphSearch
  return (
    <AppShell workspaceId={workspaceId} graphSearch={remembered}>
      <div className="relative h-full">
        {remembered ? (
          <div className={graphActive ? "absolute inset-0" : "invisible pointer-events-none absolute inset-0"}
            inert={!graphActive}>
            <Suspense fallback={<PageSkeleton />}>
              <WorkspaceGraph key={workspaceId} workspaceId={workspaceId} focus={remembered.focus} depth={remembered.depth ?? 1}
                opportunityId={remembered.opportunity}
                path={parsePath(remembered.path)} asOf={remembered.asOf} citation={remembered.citation}
                assistant={remembered.assistant} replayAt={remembered.replayAt} replayItem={remembered.replayItem} active={graphActive} />
            </Suspense>
          </div>
        ) : null}
        {!graphActive ? <Outlet /> : null}
      </div>
    </AppShell>
  )
}
