// Module augmentation for cytoscape-edgehandles 4.0 (API per its README).
import "cytoscape"

declare module "cytoscape" {
  interface EdgeHandlesOptions {
    canConnect?: (source: NodeSingular, target: NodeSingular) => boolean
    edgeParams?: (source: NodeSingular, target: NodeSingular) => ElementDefinition | Record<string, never>
    hoverDelay?: number
    snap?: boolean
    snapThreshold?: number
    snapFrequency?: number
    noEdgeEventsInDraw?: boolean
    disableBrowserGestures?: boolean
  }

  interface EdgeHandlesInstance {
    start(source: NodeSingular): void
    stop(): void
    enable(): void
    disable(): void
    enableDrawMode(): void
    disableDrawMode(): void
    destroy(): void
  }

  interface Core {
    edgehandles(options?: EdgeHandlesOptions): EdgeHandlesInstance
  }
}
