import type { CanvasEdge, CanvasNode } from "../src/graph/types.ts"

export type BenchDatasetName = "S" | "M" | "L" | "hub" | "parallel" | "labels"

export interface BenchNodeType {
  key: string
  label: string
  color: string
  shape: string
  iconKey: string
  /** Association node types model a relationship that itself carries facts (two participants). */
  association: boolean
}

export interface BenchRelationshipType {
  key: string
  forwardLabel: string
  inverseLabel: string
  symmetric: boolean
  /** null = any node type. */
  sourceTypes: string[] | null
  targetTypes: string[] | null
}

export interface BenchClaim {
  claimType: "fact" | "observation" | "assessment" | "assumption" | "proposal"
  verification: "unverified" | "verified" | "disputed"
}

/** CanvasNode plus the display fields the benchmark needs (shape, icon, badges, claim, association). */
export interface BenchNode extends CanvasNode {
  shape: string
  iconKey: string
  badges: string[]
  claim: BenchClaim | null
  association: { participants: [string, string] } | null
}

export interface BenchDataset {
  name: BenchDatasetName
  seed: number
  ontology: { nodeTypes: BenchNodeType[]; relationshipTypes: BenchRelationshipType[] }
  /** Structurally a GraphElements (BenchNode extends CanvasNode). */
  elements: { nodes: BenchNode[]; edges: CanvasEdge[] }
  focusId: string
}
