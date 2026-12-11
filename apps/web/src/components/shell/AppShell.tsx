import { useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Boxes, ClipboardList, Columns3, Link2, Network, ScrollText, Shapes, Target, Users, type LucideIcon } from "lucide-react"
import { useEffect, type ReactNode } from "react"

import { isApiError } from "@/api/problem"
import { ErrorState, NotFoundState, PageSkeleton, RedirectingState } from "@/components/states/States"
import { Skeleton } from "@/components/ui/skeleton"
import type { GraphSearch } from "@/features/graph/viewState"
import { useMe } from "@/features/session/api"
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

type WorkspaceNavPath = "/w/$workspaceId/entities" | "/w/$workspaceId/opportunities" | "/w/$workspaceId/graph" | "/w/$workspaceId/change-sets" | "/w/$workspaceId/admin/members" | "/w/$workspaceId/admin/node-types" | "/w/$workspaceId/admin/relationship-types" | "/w/$workspaceId/admin/audit" | "/w/$workspaceId/admin/groups"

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

function ShellFrame({ topCenter, children, nav }: { topCenter?: ReactNode; children: ReactNode; nav?: ReactNode }) {
  const me = useMe()
  return (
    <div className="flex h-svh flex-col">
      <SkipLink />
      <TopBar center={topCenter} right={me.data ? <UserMenu me={me.data} /> : <Skeleton className="size-7 rounded-full" />} />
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
 * Admin nav is hidden for non-admins; the server remains the authority.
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

  const isAdmin = workspace.data?.role === "admin"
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
    <nav aria-label="Workspace" className="flex shrink-0 items-center gap-3 overflow-x-auto border-b bg-sidebar px-3 py-1.5">
      <div className="flex shrink-0 items-center gap-0.5">
        <NavItem to="/w/$workspaceId/graph" workspaceId={workspaceId} icon={Network} search={graphSearch}>
          Graph
        </NavItem>
        <NavItem to="/w/$workspaceId/entities" workspaceId={workspaceId} icon={Boxes}>
          Entities
        </NavItem>
        <NavItem to="/w/$workspaceId/opportunities" workspaceId={workspaceId} icon={Target}>
          Opportunities
        </NavItem>
        <NavItem to="/w/$workspaceId/change-sets" workspaceId={workspaceId} icon={ClipboardList}>
          Change sets
        </NavItem>
      </div>
      {isAdmin ? (
        <div className="flex shrink-0 items-center gap-0.5 border-l pl-3" role="group" aria-labelledby="nav-admin">
          <span id="nav-admin" className="px-2 eyebrow text-fg-faint">
            Admin
          </span>
          <NavItem to="/w/$workspaceId/admin/members" workspaceId={workspaceId} icon={Users}>
            Members
          </NavItem>
          <NavItem to="/w/$workspaceId/admin/node-types" workspaceId={workspaceId} icon={Shapes}>
            Node types
          </NavItem>
          <NavItem to="/w/$workspaceId/admin/relationship-types" workspaceId={workspaceId} icon={Link2}>
            Relationship types
          </NavItem>
          <NavItem to="/w/$workspaceId/admin/groups" workspaceId={workspaceId} icon={Columns3}>
            Groups
          </NavItem>
          <NavItem to="/w/$workspaceId/admin/audit" workspaceId={workspaceId} icon={ScrollText}>
            Audit log
          </NavItem>
        </div>
      ) : null}
    </nav>
  )

  let body: ReactNode = children
  if (isApiError(workspace.error, "unauthenticated")) body = <RedirectingState />
  else if (workspace.error) body = <ErrorState error={workspace.error} onRetry={() => void workspace.refetch()} />
  else if (workspace.isPending) body = <PageSkeleton />

  return (
    <ShellFrame topCenter={switcher} nav={nav}>
      {body}
    </ShellFrame>
  )
}
