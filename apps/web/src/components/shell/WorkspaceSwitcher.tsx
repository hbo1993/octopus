import { useNavigate } from "@tanstack/react-router"
import { ChevronsUpDown, LayoutGrid, Plus } from "lucide-react"
import { useState } from "react"

import { ROLE_LABEL, type WorkspaceSummary } from "@/api/types"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useModShiftHotkey } from "@/lib/useHotkey"


export interface WorkspaceSwitcherProps {
  /** Only the caller's memberships (server-filtered). */
  workspaces: WorkspaceSummary[]
  currentWorkspaceId: string
  canCreateWorkspaces: boolean
}

export function WorkspaceSwitcher({ workspaces, currentWorkspaceId, canCreateWorkspaces }: WorkspaceSwitcherProps) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const current = workspaces.find((w) => w.id === currentWorkspaceId)

  useModShiftHotkey("w", () => setOpen(true))

  const select = (workspaceId: string) => {
    setOpen(false)
    if (workspaceId === currentWorkspaceId) return
    void navigate({ to: "/w/$workspaceId/graph", params: { workspaceId } })
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 min-w-0 max-w-full gap-1.5 px-2 text-[13px] font-medium sm:max-w-[22rem] text-header-fg/90 hover:bg-white/10 hover:text-white aria-expanded:bg-white/10 aria-expanded:text-white"
          aria-keyshortcuts="Meta+Shift+W Control+Shift+W"
        >
          {/* The accessible name contains the visible text (WCAG 2.5.3 label in name; axe label-content-name-mismatch). */}
          <span className="sr-only">Switch workspace, current:</span>
          <span className="min-w-0 truncate">{current?.name ?? "Workspace"}</span>
          <ChevronsUpDown aria-hidden className="size-3.5 text-white/50" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80 max-w-[calc(100vw-1rem)]">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          Your workspaces
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={currentWorkspaceId} onValueChange={select}>
          {workspaces.map((workspace) => (
            <DropdownMenuRadioItem key={workspace.id} value={workspace.id} className="gap-2">
              <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
              <span className="w-12 text-right text-xs text-muted-foreground">{ROLE_LABEL[workspace.role]}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void navigate({ to: "/workspaces" })}>
          <LayoutGrid aria-hidden /> All workspaces
          <DropdownMenuShortcut>⌘⇧W</DropdownMenuShortcut>
        </DropdownMenuItem>
        {canCreateWorkspaces ? (
          <DropdownMenuItem onSelect={() => void navigate({ to: "/workspaces", search: { create: true } })}>
            <Plus aria-hidden /> Create workspace
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
