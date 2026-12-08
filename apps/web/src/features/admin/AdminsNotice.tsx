import type { Member } from "@/api/types"
import { PermissionDeniedState } from "@/components/states/States"

/** Non-admin view of /admin/* (UI_DESIGN §3j): explains the restriction and names the administrators. */
export function AdminOnlyState({ members }: { members?: Member[] }) {
  const admins = members?.filter((m) => m.role === "admin") ?? []
  return (
    <PermissionDeniedState>
      <p>Ask an administrator if you need a change to members or the audit log.</p>
      {admins.length > 0 ? (
        <p className="mt-2">
          Administrators: {admins.map((a) => a.display_name || a.email).join(", ")}
        </p>
      ) : null}
    </PermissionDeniedState>
  )
}
