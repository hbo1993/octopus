import { useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Boxes, Building2, Flag, ListChecks, Network, Target, type LucideIcon } from "lucide-react"
import { useEffect, type ReactNode } from "react"

import { isApiError } from "@/api/problem"
import type { Workspace } from "@/api/types"
import { ErrorState, NotFoundState, PageSkeleton, RedirectingState } from "@/components/states/States"
import { Skeleton } from "@/components/ui/skeleton"
import type { GraphSearch } from "@/features/graph/viewState"
import { useMe } from "@/features/session/api"
import { SelfNodeDialog } from "@/features/workspaces/SelfNodeDialog"
import {
  isUuid,
  lastWorkspace,
  removeOtherWorkspaceQueries,
  useWorkspace,
  useWorkspaces,
} from "@/features/workspaces/api"

import { TopBar, SkipLink } from "./TopBar"
import { UserMenu } from "./UserMenu"
import { WorkspaceSwitcher } from "./WorkspaceSwitcher"

type WorkspaceNavPath =
  | "/w/$workspaceId/client"
  | "/w/$workspaceId/entities"
  | "/w/$workspaceId/opportunities"
  | "/w/$workspaceId/graph"
  | "/w/$workspaceId/tasks"
  | "/w/$workspaceId/milestones"

function NavItem({
  to,
  workspaceId,
  icon: Icon,
  search,
  children,
}: {
  to: WorkspaceNavPath
  workspaceId: string
  icon: LucideIcon
  search?: GraphSearch
  children: ReactNode
}) {
  return (
    <Link
      to={to}
      params={{ workspaceId }}
      search={search}
      activeOptions={{ includeSearch: false }}
      className="flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      activeProps={{ className: "bg-surface-3 !text-foreground font-semibold", "aria-current": "page" }}
    >
      <Icon aria-hidden className="size-4" />
      {children}
    </Link>
  )
}

function ShellFrame({ topCenter, children, nav, workspace }: {
  topCenter?: ReactNode
  children: ReactNode
  nav?: ReactNode
  workspace?: Workspace
}) {
  const me = useMe()
  return (
    <div className="flex h-svh flex-col">
      <SkipLink />
      <TopBar center={topCenter} right={me.data ? <UserMenu me={me.data} workspace={workspace} /> : <Skeleton className="size-7 rounded-full" />} />
      {nav}
      <main id="main" tabIndex={-1} className="min-h-0 min-w-0 flex-1 overflow-auto focus:outline-none">
        {children}
      </main>
    </div>
  )
}

/** Shell for org-level pages (workspace picker). */
export function PlainShell({ children }: { children: ReactNode }) {
  return <ShellFrame>{children}</ShellFrame>
}

/**
 * Workspace shell: top bar with switcher + data flag, management links, route outlet.
 * The account menu shows workspace tools based on the current role.
 */
export function AppShell({ workspaceId, children, graphSearch }: { workspaceId: string; children: ReactNode; graphSearch?: GraphSearch }) {
  const queryClient = useQueryClient()
  const valid = isUuid(workspaceId)
  const me = useMe()
  const workspaces = useWorkspaces()
  const workspace = useWorkspace(workspaceId, { enabled: valid })
  const notFound = !valid || isApiError(workspace.error, "not_found")

  // Workspace is the security boundary: drop every other workspace's cached data on entry/switch.
  useEffect(() => {
    removeOtherWorkspaceQueries(queryClient, valid ? workspaceId : null)
  }, [queryClient, workspaceId, valid])

  useEffect(() => {
    if (workspace.data) lastWorkspace.set(workspace.data.id)
  }, [workspace.data])

  useEffect(() => {
    if (notFound) {
      if (lastWorkspace.get() === workspaceId) lastWorkspace.clear()
      queryClient.removeQueries({ queryKey: ["w", workspaceId] })
    }
  }, [notFound, queryClient, workspaceId])

  if (notFound) {
    return (
      <PlainShell>
        <NotFoundState />
      </PlainShell>
    )
  }

  const switcher =
    workspace.data && workspaces.data ? (
      <WorkspaceSwitcher
        workspaces={workspaces.data}
        currentWorkspaceId={workspaceId}
        canCreateWorkspaces={me.data?.can_create_workspaces ?? false}
      />
    ) : (
      <Skeleton className="h-6 w-48" />
    )

  const nav = (
    <nav aria-label="Workspace" className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b bg-sidebar px-3 py-1.5">
      <NavItem to="/w/$workspaceId/client" workspaceId={workspaceId} icon={Building2}>
        Client
      </NavItem>
      <NavItem to="/w/$workspaceId/graph" workspaceId={workspaceId} icon={Network} search={graphSearch}>
        Graph
      </NavItem>
      <NavItem to="/w/$workspaceId/entities" workspaceId={workspaceId} icon={Boxes}>
        Entities
      </NavItem>
      <NavItem to="/w/$workspaceId/opportunities" workspaceId={workspaceId} icon={Target}>
        Opportunities
      </NavItem>
      <NavItem to="/w/$workspaceId/milestones" workspaceId={workspaceId} icon={Flag}>
        Milestones
      </NavItem>
      <NavItem to="/w/$workspaceId/tasks" workspaceId={workspaceId} icon={ListChecks}>
        Tasks
      </NavItem>
    </nav>
  )

  let body: ReactNode = children
  if (isApiError(workspace.error, "unauthenticated")) body = <RedirectingState />
  else if (workspace.error) body = <ErrorState error={workspace.error} onRetry={() => void workspace.refetch()} />
  else if (workspace.isPending) body = <PageSkeleton />

  return (
    <ShellFrame topCenter={switcher} nav={nav} workspace={workspace.data}>
      {body}
      {workspace.data && body === children ? <SelfNodeDialog key={workspace.data.id} workspace={workspace.data} /> : null}
    </ShellFrame>
  )
}
