import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import { errorMessage, isApiError } from "@/api/problem"
import type { ClaimRef, ClaimUpdate, EvidenceAttach, EvidenceOwner } from "@/api/types"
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

/**
 * Under the entity keys, so every node change (a superseded value moves its evidence to "on a previous value") and
 * every claim change refetches the lists too.
 */
export const evidenceKeys = {
  all: (workspaceId: string) => [...entityKeys.all(workspaceId), "evidence"] as const,
  owner: (workspaceId: string, owner: EvidenceOwner) => [...evidenceKeys.all(workspaceId), owner.kind, owner.id] as const,
}

/** The evidence of a node (with its property values', every lifecycle) or of a relationship; readable by every member. */
export function useEvidence(workspaceId: string, owner: EvidenceOwner, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    enabled,
    queryKey: evidenceKeys.owner(workspaceId, owner),
    queryFn: () =>
      owner.kind === "node"
        ? unwrap(
            api.GET("/api/v1/workspaces/{workspace_id}/nodes/{node_id}/evidence", {
              params: { path: { workspace_id: workspaceId, node_id: owner.id } },
            }),
          )
        : unwrap(
            api.GET("/api/v1/workspaces/{workspace_id}/relationships/{relationship_id}/evidence", {
              params: { path: { workspace_id: workspaceId, relationship_id: owner.id } },
            }),
          ),
  })
}

/** Under the entity keys, so every node, relationship and claim change refetches an open history. */
export const historyKeys = {
  owner: (workspaceId: string, owner: EvidenceOwner) => [...entityKeys.all(workspaceId), "history", owner.kind, owner.id] as const,
}

/** The supersede history of a node (with its property values') or of a relationship; readable by every member. */
export function useHistory(workspaceId: string, owner: EvidenceOwner, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    enabled,
    queryKey: historyKeys.owner(workspaceId, owner),
    queryFn: () =>
      owner.kind === "node"
        ? unwrap(
            api.GET("/api/v1/workspaces/{workspace_id}/nodes/{node_id}/history", {
              params: { path: { workspace_id: workspaceId, node_id: owner.id } },
            }),
          )
        : unwrap(
            api.GET("/api/v1/workspaces/{workspace_id}/relationships/{relationship_id}/history", {
              params: { path: { workspace_id: workspaceId, relationship_id: owner.id } },
            }),
          ),
  })
}

/**
 * `graph.attach_evidence`: one new evidence item on a claim. It does not change the owner's version, but every view
 * showing a claim's evidence count or an evidence list (and the delete preview) refetches.
 */
export function useAttachEvidence(workspaceId: string) {
  const queryClient = useQueryClient()
  const invalidateOwners = useInvalidateClaimOwners(workspaceId)
  return useMutation({
    mutationFn: (body: EvidenceAttach) => unwrap(api.POST("/api/v1/workspaces/{workspace_id}/evidence", { params: { path: { workspace_id: workspaceId } }, body })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: evidenceKeys.all(workspaceId) })
      invalidateOwners()
    },
  })
}

const CLAIM_CODE_COPY: Record<string, string> = {
  claim_not_current: "This value was replaced. Reload to see the current value.",
  claim_disputed: "Resolve the dispute before reconfirming this claim.",
  node_archived: "This entity is archived. Restore it to change its claims.",
  relationship_archived: "This relationship is archived. Restore it to change its claim.",
  assessment_not_allowed: "Assessments are recorded separately and can't be set as a claim type.",
  note_required: "Give a reason for disputing this claim.",
  evidence_empty: "Give a title, a text or a reference.",
  invalid_url: "A link must start with http:// or https://.",
}

/** Copy for a failed claim change; null when there is nothing to show (no error, or a redirect to sign in). */
export function claimErrorCopy(error: unknown): string | null {
  if (!error || isApiError(error, "unauthenticated")) return null
  if (isApiError(error, "version_conflict")) return "This changed since you opened it. Reload to see the latest."
  if (isApiError(error) && error.code && CLAIM_CODE_COPY[error.code]) return CLAIM_CODE_COPY[error.code]
  return errorMessage(error)
}
