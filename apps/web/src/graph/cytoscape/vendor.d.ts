// Minimal typings for the untyped Cytoscape extensions we use (APIs per their READMEs:
// cytoscape-fcose 2.2, cytoscape-edgehandles 4.0).

declare module "cytoscape-fcose" {
  import type { Ext } from "cytoscape"
  const fcose: Ext
  export default fcose
}

declare module "cytoscape-edgehandles" {
  import type { Ext } from "cytoscape"
  const edgehandles: Ext
  export default edgehandles
}
