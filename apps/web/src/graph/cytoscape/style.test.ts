import cytoscape from "cytoscape"
import { describe, expect, it } from "vitest"

import { buildStylesheet, readCanvasTheme } from "./style"

describe("buildStylesheet", () => {
  it("draws arrowheads for directed relationships and none for symmetric ones", () => {
    const cy = cytoscape({
      headless: true,
      styleEnabled: true,
      style: buildStylesheet(readCanvasTheme()),
      elements: [
        { data: { id: "a", label: "A" } },
        { data: { id: "b", label: "B" } },
        { data: { id: "directed", source: "a", target: "b", label: "leads", symmetric: false } },
        { data: { id: "symmetric", source: "a", target: "b", label: "works with", symmetric: true } },
      ],
    })
    expect(cy.getElementById("directed").style("target-arrow-shape")).toBe("triangle")
    expect(cy.getElementById("symmetric").style("target-arrow-shape")).toBe("none")
    expect(cy.getElementById("symmetric").style("source-arrow-shape")).toBe("none")
    cy.destroy()
  })
})
