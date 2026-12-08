import { Plus, UserMinus, Users } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import { errorMessage, isApiError } from "@/api/problem"
import { ROLE_LABEL, ROLES, type Member, type Role } from "@/api/types"
import {
  EmptyState,
  ErrorState,
  NotFoundState,
  RedirectingState,
  TableSkeleton,
} from "@/components/states/States"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useWorkspace } from "@/features/workspaces/api"
import { formatDate } from "@/lib/format"

import { AdminOnlyState } from "./AdminsNotice"
import { AddMemberDialog } from "./AddMemberDialog"
import { useChangeMemberRole, useMembers, useRemoveMember } from "./api"

const LAST_ADMIN_REASON = "A workspace needs at least one administrator"

export function MembersPage({ workspaceId }: { workspaceId: string }) {
  const workspace = useWorkspace(workspaceId)
  const members = useMembers(workspaceId)
  const changeRole = useChangeMemberRole(workspaceId)
  const removeMember = useRemoveMember(workspaceId)
  const [addOpen, setAddOpen] = useState(false)
  const [removing, setRemoving] = useState<Member | null>(null)

  if (isApiError(members.error, "unauthenticated")) return <RedirectingState />
  if (isApiError(members.error, "not_found")) return <NotFoundState />
  if (workspace.data && workspace.data.role !== "admin") return <AdminOnlyState members={members.data} />
  if (isApiError(members.error, "forbidden_action")) return <AdminOnlyState />

  const adminCount = members.data?.filter((m) => m.role === "admin").length ?? 0
  const isLastAdmin = (m: Member) => m.role === "admin" && adminCount <= 1
  const name = (m: Member) => m.display_name || m.email

  const onRoleChange = (member: Member, role: Role) => {
    if (role === member.role) return
    changeRole.mutate(
      { userId: member.user_id, role },
      {
        onSuccess: () => toast.success(`${name(member)} is now ${ROLE_LABEL[role]}`),
        onError: (error) => toast.error(errorMessage(error)),
      },
    )
  }

  const confirmRemove = () => {
    if (!removing) return
    const member = removing
    removeMember.mutate(member, {
      onSuccess: () => toast.success(`${name(member)} was removed from this workspace`),
      onError: (error) => toast.error(errorMessage(error)),
      onSettled: () => setRemoving(null),
    })
  }

  let body
  if (members.error) body = <ErrorState error={members.error} onRetry={() => void members.refetch()} />
  else if (members.isPending) body = <TableSkeleton label="Loading members" />
  else if (members.data.length === 0)
    body = (
      <EmptyState icon={Users} title="No members">
        Add people who need to work in this workspace.
      </EmptyState>
    )
  else
    body = (
      <div className="overflow-hidden rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead className="w-44">Role</TableHead>
              <TableHead className="w-32">Added</TableHead>
              <TableHead className="w-14">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.data.map((member) => {
              const locked = isLastAdmin(member)
              return (
                <TableRow key={member.user_id}>
                  <TableCell>
                    <div className="flex flex-col">
                      <span className="font-medium">{name(member)}</span>
                      <span className="text-xs text-muted-foreground">{member.email}</span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Select
                      value={member.role}
                      disabled={locked || changeRole.isPending}
                      onValueChange={(value) => onRoleChange(member, value as Role)}
                    >
                      <SelectTrigger
                        size="sm"
                        className="w-32"
                        aria-label={`Role for ${name(member)}`}
                        aria-describedby={locked ? `last-admin-${member.user_id}` : undefined}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ROLES.map((r) => (
                          <SelectItem key={r} value={r}>
                            {ROLE_LABEL[r]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {locked ? (
                      <span id={`last-admin-${member.user_id}`} className="mt-1 block text-[11px] text-muted-foreground">
                        Only administrator
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="tabular text-muted-foreground">{formatDate(member.added_at)}</TableCell>
                  <TableCell className="text-right">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        {/* span keeps the tooltip reachable when the button is disabled */}
                        <span tabIndex={locked ? 0 : -1} className="inline-flex rounded-md">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            disabled={locked}
                            aria-label={locked ? `Remove ${name(member)} (${LAST_ADMIN_REASON})` : `Remove ${name(member)}`}
                            onClick={() => setRemoving(member)}
                          >
                            <UserMinus aria-hidden />
                          </Button>
                        </span>
                      </TooltipTrigger>
                      <TooltipContent>{locked ? LAST_ADMIN_REASON : "Remove member"}</TooltipContent>
                    </Tooltip>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
    )

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-6 py-8">
      <header className="flex items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-fg-faint">Admin</p>
          <h1 className="text-xl font-semibold tracking-tight">
            Members
            {members.data ? (
              <span className="tabular ml-2 text-sm font-normal text-muted-foreground">{members.data.length}</span>
            ) : null}
          </h1>
          <p className="text-sm text-muted-foreground">Everyone listed here sees everything in this workspace.</p>
        </div>
        <Button size="sm" onClick={() => setAddOpen(true)}>
          <Plus aria-hidden /> Add member
        </Button>
      </header>

      {body}

      <AddMemberDialog workspaceId={workspaceId} open={addOpen} onOpenChange={setAddOpen} />

      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing ? name(removing) : "member"}?</AlertDialogTitle>
            <AlertDialogDescription>
              They will lose access to this workspace{workspace.data ? ` (${workspace.data.name})` : ""}. Their past
              changes stay in the audit log. You can add them again later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={(event) => {
                event.preventDefault()
                confirmRemove()
              }}
              disabled={removeMember.isPending}
            >
              {removeMember.isPending ? "Removing…" : "Remove member"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
