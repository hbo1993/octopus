import { useQueryClient } from "@tanstack/react-query"
import { LogOut, Monitor, Moon, Sun } from "lucide-react"
import { toast } from "sonner"

import { setCsrfToken } from "@/api/client"
import { errorMessage } from "@/api/problem"
import type { Me } from "@/api/types"
import { useTheme, type ThemePreference } from "@/app/theme"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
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

function initials(me: Me) {
  const source = me.display_name || me.email
  return source
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("")
}

export function UserMenu({ me }: { me: Me }) {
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
        <Button variant="ghost" size="icon-sm" className="rounded-full text-header-fg hover:bg-white/15 hover:text-white aria-expanded:bg-white/15" aria-label={`Account: ${me.display_name || me.email}, initials ${initials(me)}`}>
          {/* The name includes the visible initials, so speech input can say them (WCAG 2.5.3; axe label-content-name-mismatch). */}
          <span className="grid size-7 place-items-center rounded-full bg-white text-[11px] font-bold text-black">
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
