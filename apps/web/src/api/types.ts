/**
 * Single place mapping generated OpenAPI schema names to app-level types.
 * If `pnpm gen:api` renames schemas, update the aliases here only.
 */
import type { components } from "./schema"

export type Schemas = components["schemas"]

export type Me = Schemas["MeOut"]
export type WorkspaceSummary = Schemas["WorkspaceSummary"]
export type Workspace = Schemas["WorkspaceOut"]
export type WorkspaceCreate = Schemas["CreateWorkspaceIn"]
export type Member = Schemas["MemberOut"]
export type MemberAdd = Schemas["AddMemberIn"]
export type MemberRoleChange = Schemas["ChangeRoleIn"]
export type AuditEvent = Schemas["AuditItem"]
export type AuditPage = Schemas["AuditPage"]
export type NodeType = Schemas["NodeTypeOut"]
export type NodeTypeCreate = Schemas["CreateNodeTypeIn"]
export type NodeTypeUpdate = Schemas["UpdateNodeTypeIn"]
export type PropertyDef = Schemas["PropertyDefOut"]
export type PropertyDefCreate = Schemas["AddPropertyDefIn"]
export type PropertyDefUpdate = Schemas["UpdatePropertyDefIn"]
export type PropertyOption = Schemas["OptionOut"]
export type OptionInput = Schemas["OptionIn"]
export type RelationshipType = Schemas["RelationshipTypeOut"]
export type RelationshipTypeCreate = Schemas["CreateRelationshipTypeIn"]
export type RelationshipTypeUpdate = Schemas["UpdateRelationshipTypeIn"]
export type EndpointType = Schemas["EndpointTypeOut"]
export type ParticipantDef = Schemas["ParticipantDefOut"]
export type ParticipantDefCreate = Schemas["AddParticipantDefIn"]
export type ParticipantDefUpdate = Schemas["UpdateParticipantDefIn"]
export type Participant = Schemas["ParticipantOut"]
export type ParticipantInput = Schemas["ParticipantIn"]
export type Node = Schemas["NodeOut"]
export type NodeSummary = Schemas["NodeSummary"]
export type NodePage = Schemas["NodePage"]
export type NodeCreate = Schemas["CreateNodeIn"]
export type NodeUpdate = Schemas["UpdateNodeIn"]
export type PropertyValue = Schemas["PropertyValueOut"]
export type Claim = Schemas["ClaimOut"]
export type ClaimUpdate = Schemas["UpdateClaimIn"]
export type ClaimChange = Schemas["ClaimChangeOut"]
export type ClaimKind = "node" | "relationship" | "property_value"
/** Addresses one claim of any kind (the server's `ClaimRef`). */
export interface ClaimRef {
  kind: ClaimKind
  id: string
}
export type Evidence = Schemas["EvidenceOut"]
export type EvidenceList = Schemas["EvidenceList"]
export type EvidenceAttach = Schemas["AttachEvidenceIn"]
export type EvidenceSummary = Schemas["EvidenceSummary"]
export type EvidenceTarget = Schemas["EvidenceTarget"]
export type ClaimHistory = Schemas["ClaimHistory"]
export type HistoryEntry = Schemas["HistoryEntry"]
export type SourceType = Evidence["source_type"]
/** The owner whose evidence list is read: a node (with its property values') or a relationship. */
export interface EvidenceOwner {
  kind: "node" | "relationship"
  id: string
}
export type DuplicateCandidate = Schemas["DuplicateCandidate"]
/** Canonical property write: a value, an explicit Empty, or an explicit None ("not applicable"). Unknown is the absence of a value. */
export type PropertyInput = Schemas["ValueInput"] | Schemas["EmptyInput"] | Schemas["NoneInput"]
export type Datatype = PropertyDefCreate["datatype"]
export type Role = Member["role"]

/** RFC 9457 Problem Details as returned by the API (not part of the OpenAPI schema yet). */
export type ProblemType =
  | "validation_failed"
  | "version_conflict"
  | "forbidden_action"
  | "not_found"
  | "confirmation_required"
  | "unauthenticated"
  | "ai_unavailable"
  | "ai_rate_limited"
export interface ProblemDetails {
  type: ProblemType | (string & {})
  title: string
  status: number
  detail?: string
  instance?: string
  errors?: unknown
}

export const ROLES: readonly Role[] = ["viewer", "editor", "admin"]

export const ROLE_LABEL: Record<Role, string> = {
  viewer: "Viewer",
  editor: "Editor",
  admin: "Admin",
}
