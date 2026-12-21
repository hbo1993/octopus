import { useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ClipboardList, Columns3, FileUp, Link2, LogOut, Map, Monitor, Moon, ScrollText, Shapes, Sun, Users } from "lucide-react"
import { toast } from "sonner"

import { setCsrfToken } from "@/api/client"
import { errorMessage } from "@/api/problem"
import type { Me, Workspace } from "@/api/types"
import { useTheme, type ThemePreference } from "@/app/theme"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { logout } from "@/features/session/api"
import { lastWorkspace } from "@/features/workspaces/api"
import { clearGraphSession } from "@/graph/positions"

const adminLinks = [
  { label: "Node types", to: "/w/$workspaceId/admin/node-types", icon: Shapes },
  { label: "Relationship types", to: "/w/$workspaceId/admin/relationship-types", icon: Link2 },
  { label: "Groups", to: "/w/$workspaceId/admin/groups", icon: Columns3 },
  { label: "Members", to: "/w/$workspaceId/admin/members", icon: Users },
  { label: "Audit log", to: "/w/$workspaceId/admin/audit", icon: ScrollText },
] as const

function initials(me: Me) {
  const source = me.display_name || me.email
  return source
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("")
}

export function UserMenu({ me, workspace }: { me: Me; workspace?: Pick<Workspace, "id" | "role"> }) {
  const queryClient = useQueryClient()
  const { preference, setPreference } = useTheme()

  const signOut = async () => {
    try {
      await logout()
    } catch {
      // The cached CSRF token may be stale (e.g. another tab signed in again):
      // drop it so the client fetches the session's current token, then retry once.
      setCsrfToken(null)
      try {
        await logout()
      } catch (error) {
        toast.error(errorMessage(error))
        return
      }
    }
    queryClient.clear()
    setCsrfToken(null)
    lastWorkspace.clear()
    clearGraphSession()
    window.location.assign("/")
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="rounded-full text-header-fg hover:bg-white/10 hover:text-white aria-expanded:bg-white/10 aria-expanded:ring-2 aria-expanded:ring-white/25" aria-label={`Account: ${me.display_name || me.email}, initials ${initials(me)}`}>
          {/* The name includes the visible initials, so speech input can say them (WCAG 2.5.3; axe label-content-name-mismatch). */}
          <span className="grid size-[26px] place-items-center rounded-full bg-gradient-to-b from-white to-zinc-200 text-[10.5px] font-semibold tracking-wide text-black ring-1 ring-white/20">
            {initials(me)}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="flex flex-col gap-0.5">
          <span className="truncate font-semibold">{me.display_name || me.email}</span>
          <span className="truncate text-xs font-normal text-muted-foreground">{me.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {workspace ? (
          <>
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Workspace</DropdownMenuLabel>
            <DropdownMenuGroup aria-label="Workspace">
              <DropdownMenuItem asChild>
                <Link to="/w/$workspaceId/change-sets" params={{ workspaceId: workspace.id }}>
                  <ClipboardList aria-hidden /> Change sets
                </Link>
              </DropdownMenuItem>
              {workspace.role === "admin" || workspace.role === "editor" ? (
                <DropdownMenuItem asChild>
                  <Link to="/w/$workspaceId/import" params={{ workspaceId: workspace.id }}>
                    <FileUp aria-hidden /> Import a file
                  </Link>
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuGroup>
            {workspace.role === "admin" ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Administration</DropdownMenuLabel>
                <DropdownMenuGroup aria-label="Administration">
                  {adminLinks.map(({ label, to, icon: Icon }) => (
                    <DropdownMenuItem key={to} asChild>
                      <Link to={to} params={{ workspaceId: workspace.id }}>
                        <Icon aria-hidden /> {label}
                      </Link>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </>
            ) : null}
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuItem asChild>
          {workspace ? (
            <Link to="/w/$workspaceId/roadmap" params={{ workspaceId: workspace.id }}>
              <Map aria-hidden /> Roadmap
            </Link>
          ) : (
            <Link to="/roadmap">
              <Map aria-hidden /> Roadmap
            </Link>
          )}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          Theme <DropdownMenuShortcut>⌘⇧L</DropdownMenuShortcut>
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={preference} onValueChange={(value) => setPreference(value as ThemePreference)}>
          <DropdownMenuRadioItem value="system">
            <Monitor aria-hidden /> System
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="light">
            <Sun aria-hidden /> Light
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">
            <Moon aria-hidden /> Dark
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void signOut()}>
          <LogOut aria-hidden /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
