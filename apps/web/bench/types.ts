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

/**
 * CanvasNode base fields plus the raw ontology-level display data (shape, icon, badge keys, claim
 * dimensions, association participants). `src/bench/styleMap.ts` maps these onto the canvas contract.
 */
export interface BenchNode extends Omit<CanvasNode, "shape" | "iconKey" | "badges" | "claim" | "association"> {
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
  /** Raw nodes; convert with `toCanvasElements` before handing them to GraphCanvas. */
  elements: { nodes: BenchNode[]; edges: CanvasEdge[] }
  focusId: string
}
