import { useQueryClient } from "@tanstack/react-query"
import { Link, useRouterState } from "@tanstack/react-router"
import { Boxes, Building2, ChevronDown, Flag, ListChecks, Network, Target, type LucideIcon } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"

import { isApiError } from "@/api/problem"
import type { Workspace } from "@/api/types"
import { ErrorState, NotFoundState, PageSkeleton, RedirectingState } from "@/components/states/States"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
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

type NavEntry = { to: WorkspaceNavPath; label: string; icon: LucideIcon; search?: GraphSearch }

const navLinkClass = "flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] px-2.5 text-[13px] font-medium text-white/70 transition-colors duration-120 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-white/60"

function NavItem({ entry, workspaceId }: { entry: NavEntry; workspaceId: string }) {
  const Icon = entry.icon
  return (
    <Link
      to={entry.to}
      params={{ workspaceId }}
      search={entry.search}
      activeOptions={{ includeSearch: false }}
      className={navLinkClass}
      activeProps={{ className: "!bg-white/[0.13] !text-white", "aria-current": "page" }}
    >
      <Icon aria-hidden className="size-4" />
      {entry.label}
    </Link>
  )
}

/** Rough rendered width of a nav item (icon, gap, padding and 13px label), to decide what fits before measuring. */
const itemWidth = (label: string) => 44 + label.length * 7.4

/** The entries that fit in `budget` px, in order, always keeping the active one. */
function fitEntries(entries: NavEntry[], activeIndex: number, budget: number) {
  let left = budget - (activeIndex >= 0 ? itemWidth(entries[activeIndex].label) : 0)
  const kept: NavEntry[] = []
  entries.forEach((entry, index) => {
    if (index === activeIndex) kept.push(entry)
    else if ((left -= itemWidth(entry.label) + 2) >= 0) kept.push(entry)
  })
  return kept
}

/**
 * Workspace navigation in the black header. Items that don't fit move into a "More" menu; the page you are
 * on always stays visible. Nothing scrolls sideways and every page stays reachable.
 */
function WorkspaceNav({ workspaceId, entries }: { workspaceId: string; entries: NavEntry[] }) {
  const box = useRef<HTMLElement>(null)
  const [width, setWidth] = useState(Number.POSITIVE_INFINITY)
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  useEffect(() => {
    const element = box.current
    if (!element || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const activeIndex = entries.findIndex((entry) => pathname.startsWith(entry.to.replace("$workspaceId", workspaceId)))
  const total = entries.reduce((sum, entry) => sum + itemWidth(entry.label) + 2, 0)
  const shown = total <= width ? entries : fitEntries(entries, activeIndex, width - 76)
  const overflow = entries.filter((entry) => !shown.includes(entry))
  return (
    <nav ref={box} aria-label="Workspace" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden">
      {shown.map((entry) => <NavItem key={entry.to} entry={entry} workspaceId={workspaceId} />)}
      {overflow.length ? (
        <DropdownMenu>
          <DropdownMenuTrigger className={cn(navLinkClass, "aria-expanded:bg-white/10 aria-expanded:text-white")}>
            More <ChevronDown aria-hidden className="size-3.5 opacity-70" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {overflow.map((entry) => (
              <DropdownMenuItem key={entry.to} asChild>
                <Link to={entry.to} params={{ workspaceId }} search={entry.search}>
                  <entry.icon aria-hidden /> {entry.label}
                </Link>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </nav>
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
      <TopBar center={topCenter} nav={nav} right={me.data ? <UserMenu me={me.data} workspace={workspace} /> : <Skeleton className="size-7 rounded-full" />} />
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
    <WorkspaceNav workspaceId={workspaceId} entries={[
      { to: "/w/$workspaceId/client", label: "Client", icon: Building2 },
      { to: "/w/$workspaceId/graph", label: "Graph", icon: Network, search: graphSearch },
      { to: "/w/$workspaceId/entities", label: "Entities", icon: Boxes },
      { to: "/w/$workspaceId/opportunities", label: "Opportunities", icon: Target },
      { to: "/w/$workspaceId/milestones", label: "Milestones", icon: Flag },
      { to: "/w/$workspaceId/tasks", label: "Tasks", icon: ListChecks },
    ]} />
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
