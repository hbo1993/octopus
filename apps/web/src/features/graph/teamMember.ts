import { useMemo } from "react"

import { useMembers } from "@/features/admin/api"
import { useWorkspace } from "@/features/workspaces/api"

import type { GraphView } from "./view"

/** The fields that tell whether a record is one of the team's own people. */
export interface TeamRecord {
  id: string
  groups?: readonly string[] | null
}

/**
 * A record is one of the team's own people (for example Unit8, the workspace's `team_group`) when it
 * belongs to the team group (case-insensitive) or it is a workspace member's own node. Power / interest
 * is a stakeholder lens on the client's people, so it is hidden for the team's own (product owner,
 * 2026-12-21). Display only: stored values are never changed.
 */
export function isTeamMember(
  node: TeamRecord,
  teamGroup: string | null | undefined,
  memberNodeIds: ReadonlySet<string>,
): boolean {
  if (memberNodeIds.has(node.id)) return true
  const team = teamGroup?.trim().toLocaleLowerCase()
  if (!team) return false
  return (node.groups ?? []).some((group) => group.trim().toLocaleLowerCase() === team)
}

/** `isTeamMember` bound to the workspace's team group and its members' own nodes. */
export function useIsTeamMember(workspaceId: string): (node: TeamRecord) => boolean {
  const workspace = useWorkspace(workspaceId)
  const members = useMembers(workspaceId)
  const teamGroup = workspace.data?.team_group
  const selfId = workspace.data?.self_node?.id
  return useMemo(() => {
    const ids = new Set<string>()
    for (const member of members.data ?? []) if (member.node_id) ids.add(member.node_id)
    if (selfId) ids.add(selfId)
    return (node: TeamRecord) => isTeamMember(node, teamGroup, ids)
  }, [members.data, teamGroup, selfId])
}

/** The view with power / interest left out of the team's own records (no badge, no lane). */
export function withoutTeamPowerInterest(view: GraphView, isTeam: (node: TeamRecord) => boolean): GraphView {
  let changed = false
  const nodes = new Map(view.nodes)
  for (const [id, node] of nodes) {
    if (node.power_interest && isTeam(node)) {
      nodes.set(id, { ...node, power_interest: null })
      changed = true
    }
  }
  return changed ? { ...view, nodes } : view
}
