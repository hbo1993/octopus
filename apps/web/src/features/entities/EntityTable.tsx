import { Link } from "@tanstack/react-router"
import { Pencil } from "lucide-react"
import { useMemo } from "react"

import { errorMessage } from "@/api/problem"
import type { Member, NodeSummary, NodeType, PropertyDef } from "@/api/types"
import { TypeIcon } from "@/components/TypeIcon"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useMembers } from "@/features/admin/api"
import { useNodeTypes } from "@/features/ontology/api"
import { formatDate } from "@/lib/format"

import { sortDefs } from "./defs"
import { PropertyValueView } from "./PropertyValueView"

/**
 * Entity table (plan M1.3 decision 6). With `typeKey` set, one column per property definition of that
 * type in display order (the server lists only non-deprecated definitions), each cell rendered by
 * PropertyValueView so Unknown, Empty and Not applicable stay distinct. Rows must then come from
 * `with_properties=true`. Without a type the table shows the shared columns only. While the type's definitions
 * load, or when they fail to load, the rows stay readable with the shared columns and a status or error says so.
 */
export function EntityTable({ workspaceId, typeKey, rows, canEdit = false }: { workspaceId: string; typeKey: string | null; rows: readonly NodeSummary[]; canEdit?: boolean }) {
  const types = useNodeTypes(workspaceId, { includeArchived: true })
  const iconByType = useMemo(() => new Map((types.data ?? []).map((t) => [t.id, t.icon])), [types.data])
  const nodeType = (typeKey !== null && types.data?.find((t) => t.key === typeKey)) || null
  const defs = useMemo(() => (nodeType ? sortDefs(nodeType.properties) : []), [nodeType])
  const membersQuery = useMembers(workspaceId, { enabled: defs.some((d) => d.datatype === "user_ref") })
  const columns = typeKey === null || nodeType ? "ready" : types.error ? "error" : types.isPending ? "loading" : "ready"

  return (
    <div className="flex flex-col gap-2">
      {columns === "loading" ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading this type's columns…
        </p>
      ) : columns === "error" ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            Couldn't load this type's columns. {errorMessage(types.error)}
            <Button size="sm" variant="outline" onClick={() => void types.refetch()}>
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      <EntityRows workspaceId={workspaceId} nodeType={nodeType} defs={defs} rows={rows} iconByType={iconByType} members={membersQuery.data} canEdit={canEdit} />
    </div>
  )
}

function EntityRows({
  workspaceId,
  nodeType,
  defs,
  rows,
  iconByType,
  members,
  canEdit,
}: {
  workspaceId: string
  nodeType: NodeType | null
  defs: PropertyDef[]
  rows: readonly NodeSummary[]
  iconByType: Map<string, string | null>
  members: readonly Member[] | undefined
  canEdit: boolean
}) {
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <Table aria-label={nodeType ? `Entities of type ${nodeType.label}` : "Entities"}>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            {nodeType ? null : <TableHead>Type</TableHead>}
            <TableHead>Status</TableHead>
            {defs.map((d) => (
              <TableHead key={d.id}>{d.label}</TableHead>
            ))}
            <TableHead className="text-right">Updated</TableHead>
            {canEdit ? <TableHead className="w-10"><span className="sr-only">Actions</span></TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((n) => (
            <TableRow key={n.id}>
              <TableCell className="font-medium">
                <Link
                  to="/w/$workspaceId/entities/$nodeId"
                  params={{ workspaceId, nodeId: n.id }}
                  className="hover:underline focus-visible:underline"
                >
                  {n.display_name}
                </Link>
              </TableCell>
              {nodeType ? null : (
                <TableCell className="text-muted-foreground">
                  <span className="flex items-center gap-1.5">
                    <TypeIcon iconKey={iconByType.get(n.type.id)} className="size-3.5" />
                    {n.type.label}
                  </span>
                </TableCell>
              )}
              <TableCell>
                <span className="flex gap-1.5">
                  {/* Status is Draft, Incomplete or Archived only (origin has its own filter). Same wording
                      as the entity page and graph inspector: Draft when the user chose Save as draft,
                      Incomplete when saved active but a required value is unknown. */}
                  {n.is_draft ? <Badge variant="outline">{n.saved_as_draft ? "Draft" : "Incomplete"}</Badge> : null}
                  {n.lifecycle === "archived" ? <Badge variant="outline">Archived</Badge> : null}
                </span>
              </TableCell>
              {defs.map((d) => (
                <TableCell key={d.id} className="max-w-64 align-top whitespace-normal">
                  <PropertyValueView def={d} value={n.properties?.[d.key]} members={members} />
                </TableCell>
              ))}
              <TableCell className="tabular text-right text-muted-foreground">{formatDate(n.updated_at)}</TableCell>
              {canEdit ? (
                <TableCell className="w-10 text-right">
                  {n.lifecycle !== "archived" ? (
                    <Button asChild size="icon-sm" variant="ghost" className="text-muted-foreground hover:text-foreground">
                      <Link to="/w/$workspaceId/entities/$nodeId" params={{ workspaceId, nodeId: n.id }} search={{ edit: true }}
                        aria-label={`Edit ${n.display_name}`} title="Edit">
                        <Pencil aria-hidden />
                      </Link>
                    </Button>
                  ) : null}
                </TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
