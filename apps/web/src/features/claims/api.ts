import { useMutation, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import { errorMessage, isApiError } from "@/api/problem"
import type { ClaimRef, ClaimUpdate } from "@/api/types"
import { entityKeys } from "@/features/entities/api"
import { graphKeys } from "@/features/graph/keys"
import { ifMatch } from "@/features/ontology/api"
import { relationshipKeys } from "@/features/relationships/keys"
import { workspaceKeys } from "@/features/workspaces/api"

/**
 * A claim change bumps its owner's version (the node for node and property-value claims, the relationship for
 * relationship claims), so every view that holds the owner refetches: entity detail and lists, relationship lists and
 * details, graph views and the audit log.
 */
export function useInvalidateClaimOwners(workspaceId: string) {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: entityKeys.all(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: relationshipKeys.all(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.audit(workspaceId) })
  }
}

interface ClaimTarget {
  claimRef: ClaimRef
  /** The owner's version, sent as If-Match. */
  ownerVersion: number
}

function path(workspaceId: string, { kind, id }: ClaimRef) {
  return { workspace_id: workspaceId, kind, claim_id: id }
}

/** `graph.update_claim`: change claim type and/or verification (a dispute carries a reason in `note`). */
export function useUpdateClaim(workspaceId: string) {
  const invalidate = useInvalidateClaimOwners(workspaceId)
  return useMutation({
    mutationFn: ({ claimRef, ownerVersion, body }: ClaimTarget & { body: ClaimUpdate }) =>
      unwrap(
        api.PATCH("/api/v1/workspaces/{workspace_id}/claims/{kind}/{claim_id}", {
          params: { path: path(workspaceId, claimRef) },
          headers: ifMatch(ownerVersion),
          body,
        }),
      ),
    onSuccess: invalidate,
  })
}

/** `graph.reconfirm_claim`: record that the claim still holds. */
export function useReconfirmClaim(workspaceId: string) {
  const invalidate = useInvalidateClaimOwners(workspaceId)
  return useMutation({
    mutationFn: ({ claimRef, ownerVersion }: ClaimTarget) =>
      unwrap(
        api.POST("/api/v1/workspaces/{workspace_id}/claims/{kind}/{claim_id}/reconfirm", {
          params: { path: path(workspaceId, claimRef) },
          headers: ifMatch(ownerVersion),
        }),
      ),
    onSuccess: invalidate,
  })
}

const CLAIM_CODE_COPY: Record<string, string> = {
  claim_not_current: "This value was replaced. Reload to see the current value.",
  node_archived: "This entity is archived. Restore it to change its claims.",
  relationship_archived: "This relationship is archived. Restore it to change its claim.",
  assessment_not_allowed: "Assessments are recorded separately and can't be set as a claim type.",
  note_required: "Give a reason for disputing this claim.",
}

/** Copy for a failed claim change; null when there is nothing to show (no error, or a redirect to sign in). */
export function claimErrorCopy(error: unknown): string | null {
  if (!error || isApiError(error, "unauthenticated")) return null
  if (isApiError(error, "version_conflict")) return "This changed since you opened it. Reload to see the latest."
  if (isApiError(error) && error.code && CLAIM_CODE_COPY[error.code]) return CLAIM_CODE_COPY[error.code]
  return errorMessage(error)
}
