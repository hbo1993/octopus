import { Link } from "@tanstack/react-router"
import { useMemo } from "react"

import type { NodeSummary, NodeType } from "@/api/types"
import { InternalOnlyTag } from "@/components/InternalOnlyTag"
import { TypeIcon } from "@/components/TypeIcon"
import { Badge } from "@/components/ui/badge"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useMembers } from "@/features/admin/api"
import { useNodeTypes } from "@/features/ontology/api"
import { formatDate } from "@/lib/format"

import { sortDefs } from "./defs"
import { PropertyValueView } from "./PropertyValueView"

/**
 * Read-only entity table (plan M1.3 decision 6). With `nodeType` set, one column per property definition of that
 * type in display order (the server lists only non-deprecated definitions), each cell rendered by
 * PropertyValueView so Unknown, Empty and Not applicable stay distinct. Rows must then come from
 * `with_properties=true`. Without a type the table shows the shared columns only.
 */
export function EntityTable({ workspaceId, nodeType, rows }: { workspaceId: string; nodeType: NodeType | null; rows: readonly NodeSummary[] }) {
  const types = useNodeTypes(workspaceId, { includeArchived: true })
  const iconByType = useMemo(() => new Map((types.data ?? []).map((t) => [t.id, t.icon])), [types.data])
  const defs = useMemo(() => (nodeType ? sortDefs(nodeType.properties) : []), [nodeType])
  const membersQuery = useMembers(workspaceId, { enabled: defs.some((d) => d.datatype === "user_ref") })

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
                  {/* Same wording as the entity page and graph inspector: Draft when the user chose
                      Save as draft, Incomplete when saved active but a required value is unknown. */}
                  {n.is_draft ? <Badge variant="outline">{n.saved_as_draft ? "Draft" : "Incomplete"}</Badge> : null}
                  {n.lifecycle === "archived" ? <Badge variant="outline">Archived</Badge> : null}
                  {n.distribution === "internal_only" ? <InternalOnlyTag /> : null}
                </span>
              </TableCell>
              {defs.map((d) => (
                <TableCell key={d.id} className="max-w-64 align-top whitespace-normal">
                  <PropertyValueView def={d} value={n.properties?.[d.key]} members={membersQuery.data} />
                </TableCell>
              ))}
              <TableCell className="tabular text-right text-muted-foreground">{formatDate(n.updated_at)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
