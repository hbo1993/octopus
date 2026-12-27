import { GroupsPage } from "@/features/groups/GroupsPage"
import type { QueryClient } from "@tanstack/react-query"
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
} from "@tanstack/react-router"

import { isApiError } from "@/api/problem"
import { PlainShell } from "@/components/shell/AppShell"
import { WorkspaceContent } from "@/components/shell/WorkspaceContent"
import { ErrorState, NotFoundState, PageSkeleton, RedirectingState } from "@/components/states/States"
import { ClientPage } from "@/features/client/ClientPage"
import { AuditPage } from "@/features/admin/AuditPage"
import { MembersPage } from "@/features/admin/MembersPage"
import { ChangeSetsPage } from "@/features/changesets/ChangeSetsPage"
import { EntitiesPage } from "@/features/entities/EntitiesPage"
import { EntityPage } from "@/features/entities/EntityPage"
import { OpportunitiesPage, OpportunityPage } from "@/features/opportunities/OpportunitiesPage"
import { MilestonesPage } from "@/features/milestones/MilestonesPage"
import { TasksPage } from "@/features/tasks/TasksPage"
import { ImportPage } from "@/features/bootstrap/ImportPage"
import { NodeTypesPage } from "@/features/ontology/NodeTypesPage"
import { RelationshipTypesPage } from "@/features/ontology/RelationshipTypesPage"
import { parseGraphSearch } from "@/features/graph/viewState"
import { isUuid, lastWorkspace, workspacesQueryOptions } from "@/features/workspaces/api"
import { WorkspacesPage } from "@/features/workspaces/WorkspacesPage"

interface RouterContext {
  queryClient: QueryClient
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  notFoundComponent: () => (
    <PlainShell>
      <NotFoundState />
    </PlainShell>
  ),
  errorComponent: ({ error, reset }) =>
    isApiError(error, "unauthenticated") ? (
      <RedirectingState />
    ) : (
      <PlainShell>
        <ErrorState error={error} onRetry={reset} />
      </PlainShell>
    ),
  pendingComponent: PageSkeleton,
})

/** `/` → last workspace (if still a member) or the workspace picker. */
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: async ({ context }) => {
    const workspaces = await context.queryClient.ensureQueryData(workspacesQueryOptions)
    const last = lastWorkspace.get()
    if (last && workspaces.some((w) => w.id === last)) {
      throw redirect({ to: "/w/$workspaceId/graph", params: { workspaceId: last }, replace: true })
    }
    throw redirect({ to: "/workspaces", replace: true })
  },
})

const workspacesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/workspaces",
  validateSearch: (search: Record<string, unknown>): { create?: boolean } =>
    search.create === true || search.create === "true" ? { create: true } : {},
  component: function WorkspacesRouteComponent() {
    const { create } = workspacesRoute.useSearch()
    return (
      <PlainShell>
        <WorkspacesPage createOpen={create === true} />
      </PlainShell>
    )
  },
})

const RoadmapPage = lazyRouteComponent(() => import("@/features/roadmap/RoadmapPage"), "RoadmapPage")
const roadmapRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/roadmap",
  component: () => (
    <PlainShell>
      <RoadmapPage />
    </PlainShell>
  ),
})

const workspaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/w/$workspaceId",
  component: function WorkspaceLayout() {
    const { workspaceId } = workspaceRoute.useParams()
    return <WorkspaceContent key={workspaceId} workspaceId={workspaceId} />
  },
  // An unknown page inside a workspace keeps the workspace header and menu (rendered in its Outlet).
  notFoundComponent: () => <NotFoundState />,
})

const workspaceRoadmapRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "roadmap",
  component: RoadmapPage,
})

const workspaceIndexRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/",
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/w/$workspaceId/graph", params, replace: true })
  },
})

const homeRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "home",
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/w/$workspaceId/graph", params, replace: true })
  },
})

const entitiesRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "entities",
  component: function EntitiesRouteComponent() {
    const { workspaceId } = entitiesRoute.useParams()
    return <EntitiesPage workspaceId={workspaceId} />
  },
})

const opportunitiesRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "opportunities",
  component: function OpportunitiesRouteComponent() {
    const { workspaceId } = opportunitiesRoute.useParams()
    return <OpportunitiesPage workspaceId={workspaceId} />
  },
})

const tasksRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "tasks",
  component: function TasksRouteComponent() {
    const { workspaceId } = tasksRoute.useParams()
    return <TasksPage workspaceId={workspaceId} />
  },
})

const clientRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "client",
  component: function ClientRouteComponent() {
    const { workspaceId } = clientRoute.useParams()
    return <ClientPage workspaceId={workspaceId} />
  },
})

const milestonesRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "milestones",
  component: function MilestonesRouteComponent() {
    const { workspaceId } = milestonesRoute.useParams()
    return <MilestonesPage workspaceId={workspaceId} />
  },
})

const importRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "import",
  component: function ImportRouteComponent() {
    const { workspaceId } = importRoute.useParams()
    return <ImportPage key={workspaceId} workspaceId={workspaceId} />
  },
})

const opportunityRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "opportunities/$opportunityId",
  component: function OpportunityRouteComponent() {
    const { workspaceId, opportunityId } = opportunityRoute.useParams()
    return <OpportunityPage key={opportunityId} workspaceId={workspaceId} opportunityId={opportunityId} />
  },
})

const entityRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "entities/$nodeId",
  // ?edit=1 opens the record in edit mode (the Entities list's Edit action).
  validateSearch: (search: Record<string, unknown>): { edit?: boolean } =>
    search.edit === true || search.edit === 1 || search.edit === "1" || search.edit === "true" ? { edit: true } : {},
  component: function EntityRouteComponent() {
    const { workspaceId, nodeId } = entityRoute.useParams()
    const { edit } = entityRoute.useSearch()
    return <EntityPage workspaceId={workspaceId} nodeId={nodeId} startEditing={edit === true} />
  },
})

/** Focused graph (lazy chunk: the graph library stays out of the main bundle). */
const graphRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "graph",
  validateSearch: parseGraphSearch,
})

const aiRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "ai",
  validateSearch: (search: Record<string, unknown>): { focus?: string } =>
    typeof search.focus === "string" && isUuid(search.focus) ? { focus: search.focus } : {},
  beforeLoad: ({ params, search }) => {
    throw redirect({ to: "/w/$workspaceId/graph", params, search: { focus: search.focus, assistant: true }, replace: true })
  },
})

const changeSetsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "change-sets",
  validateSearch: (search: Record<string, unknown>): { proposal?: string } =>
    typeof search.proposal === "string" && isUuid(search.proposal) ? { proposal: search.proposal } : {},
  component: function ChangeSetsRouteComponent() {
    const { workspaceId } = changeSetsRoute.useParams()
    const { proposal } = changeSetsRoute.useSearch()
    const navigate = changeSetsRoute.useNavigate()
    return <ChangeSetsPage key={workspaceId} workspaceId={workspaceId} proposalId={proposal}
      select={(id) => { void navigate({ search: { proposal: id } }) }} />
  },
})

const adminRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "admin",
})

const adminIndexRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/",
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/w/$workspaceId/admin/members", params, replace: true })
  },
})

const membersRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "members",
  component: function MembersRouteComponent() {
    const { workspaceId } = membersRoute.useParams()
    return <MembersPage workspaceId={workspaceId} />
  },
})

const auditRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "audit",
  component: function AuditRouteComponent() {
    const { workspaceId } = auditRoute.useParams()
    return <AuditPage workspaceId={workspaceId} />
  },
})

const nodeTypesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "node-types",
  component: function NodeTypesRouteComponent() {
    const { workspaceId } = nodeTypesRoute.useParams()
    return <NodeTypesPage workspaceId={workspaceId} />
  },
})

const groupsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "groups",
  component: function GroupsRouteComponent() {
    const { workspaceId } = groupsRoute.useParams()
    return <GroupsPage key={workspaceId} workspaceId={workspaceId} />
  },
})

const relationshipTypesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "relationship-types",
  component: function RelationshipTypesRouteComponent() {
    const { workspaceId } = relationshipTypesRoute.useParams()
    return <RelationshipTypesPage workspaceId={workspaceId} />
  },
})

/**
 * Dev-only graph benchmark (UI_DESIGN §5). `import.meta.env.DEV` is statically false in production
 * builds, so the route, the lazy BenchPage chunk and the fixtures are tree-shaken (tested in
 * bench/productionBuild.test.ts).
 */
const benchRoutes = import.meta.env.DEV
  ? [
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/__bench",
        component: lazyRouteComponent(() => import("@/bench/BenchPage"), "BenchPage"),
      }),
    ]
  : []

export const routeTree = rootRoute.addChildren([
  ...benchRoutes,
  indexRoute,
  workspacesRoute,
  roadmapRoute,
  workspaceRoute.addChildren([
    workspaceIndexRoute,
    workspaceRoadmapRoute,
    homeRoute,
    entitiesRoute,
    entityRoute,
    opportunitiesRoute,
    tasksRoute,
    milestonesRoute,
    clientRoute,
    importRoute,
    opportunityRoute,
    graphRoute,
    aiRoute,
    changeSetsRoute,
    adminRoute.addChildren([adminIndexRoute, membersRoute, nodeTypesRoute, groupsRoute, relationshipTypesRoute, auditRoute]),
  ]),
])

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: "intent",
    scrollRestoration: true,
  })
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>
  }
}
