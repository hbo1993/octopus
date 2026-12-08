/**
 * Single place mapping generated OpenAPI schema names to app-level types.
 * If `pnpm gen:api` renames schemas, update the aliases here only.
 */
import type { components } from "./schema"

type Schemas = components["schemas"]

export type Me = Schemas["MeOut"]
export type WorkspaceSummary = Schemas["WorkspaceSummary"]
export type Workspace = Schemas["WorkspaceOut"]
export type WorkspaceCreate = Schemas["CreateWorkspaceIn"]
export type Member = Schemas["MemberOut"]
export type MemberAdd = Schemas["AddMemberIn"]
export type MemberRoleChange = Schemas["ChangeRoleIn"]
export type AuditEvent = Schemas["AuditItem"]
export type AuditPage = Schemas["AuditPage"]
export type Role = Member["role"]
export type DataFlag = Workspace["data_flag"]

/** RFC 9457 Problem Details as returned by the API (not part of the OpenAPI schema yet). */
export type ProblemType =
  | "validation_failed"
  | "version_conflict"
  | "forbidden_action"
  | "not_found"
  | "confirmation_required"
  | "unauthenticated"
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
