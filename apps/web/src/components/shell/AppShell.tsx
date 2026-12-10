import { useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Boxes, ClipboardList, House, Link2, MessageSquare, Network, ScrollText, Shapes, Users, type LucideIcon } from "lucide-react"
import { useEffect, type ReactNode } from "react"

import { isApiError } from "@/api/problem"
import { ErrorState, NotFoundState, PageSkeleton, RedirectingState } from "@/components/states/States"
import { Skeleton } from "@/components/ui/skeleton"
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

type WorkspaceNavPath = "/w/$workspaceId/home" | "/w/$workspaceId/entities" | "/w/$workspaceId/graph" | "/w/$workspaceId/ai" | "/w/$workspaceId/change-sets" | "/w/$workspaceId/admin/members" | "/w/$workspaceId/admin/node-types" | "/w/$workspaceId/admin/relationship-types" | "/w/$workspaceId/admin/audit"

function NavItem({
  to,
  workspaceId,
  icon: Icon,
  children,
}: {
  to: WorkspaceNavPath
  workspaceId: string
  icon: LucideIcon
  children: ReactNode
}) {
  return (
    <Link
      to={to}
      params={{ workspaceId }}
      search={to === "/w/$workspaceId/ai" ? {} : undefined}
      className="flex h-8 items-center gap-2 rounded-full px-3 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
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
      <div className="flex min-h-0 flex-1">
        {nav}
        <main id="main" tabIndex={-1} className="min-w-0 flex-1 overflow-auto focus:outline-none">
          {children}
        </main>
      </div>
    </div>
  )
}

/** Shell for org-level pages (workspace picker). */
export function PlainShell({ children }: { children: ReactNode }) {
  return <ShellFrame>{children}</ShellFrame>
}

/**
 * Workspace shell: top bar with switcher + data flag, nav rail, route outlet.
 * Admin nav is hidden for non-admins; the server remains the authority.
 */
export function AppShell({ workspaceId, children }: { workspaceId: string; children: ReactNode }) {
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
    <nav aria-label="Workspace" className="flex w-52 shrink-0 flex-col gap-4 border-r bg-sidebar p-2">
      <div className="flex flex-col gap-0.5">
        <NavItem to="/w/$workspaceId/home" workspaceId={workspaceId} icon={House}>
          Home
        </NavItem>
        <NavItem to="/w/$workspaceId/entities" workspaceId={workspaceId} icon={Boxes}>
          Entities
        </NavItem>
        <NavItem to="/w/$workspaceId/graph" workspaceId={workspaceId} icon={Network}>
          Graph
        </NavItem>
        {workspace.data?.data_flag === "synthetic" ? (
          <NavItem to="/w/$workspaceId/ai" workspaceId={workspaceId} icon={MessageSquare}>
            Octopus AI
          </NavItem>
        ) : null}
        <NavItem to="/w/$workspaceId/change-sets" workspaceId={workspaceId} icon={ClipboardList}>
          Change sets
        </NavItem>
      </div>
      {isAdmin ? (
        <div className="flex flex-col gap-0.5" role="group" aria-labelledby="nav-admin">
          <span id="nav-admin" className="px-2 pb-1 eyebrow text-fg-faint">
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
