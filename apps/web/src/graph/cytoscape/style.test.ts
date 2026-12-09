import cytoscape, { type ElementDefinition } from "cytoscape"
import { describe, expect, it } from "vitest"

import type { CanvasNode } from "../types"
import { associationEdgeData, nodeData } from "./elements"
import { applyOverlays } from "./overlays"
import { buildStylesheet, LABEL_MAX_WIDTH_PX, readCanvasTheme } from "./style"

const node = (id: string, extra: Partial<CanvasNode> = {}): CanvasNode => ({
  id,
  label: `Demo ${id}`,
  typeKey: "thing",
  color: null,
  isDraft: false,
  ...extra,
})

function headless(elements: ElementDefinition[], options?: Parameters<typeof buildStylesheet>[1]) {
  return cytoscape({ headless: true, styleEnabled: true, style: buildStylesheet(readCanvasTheme(), options), elements })
}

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

  it("keeps CP3 nodes unchanged: no optional fields, circle, plain label", () => {
    const plain = node("a", { color: "#336699" })
    expect(Object.keys(nodeData(plain)).sort()).toEqual(["color", "draft", "id", "label", "typeKey"])
    const cy = headless([{ data: nodeData(plain) }])
    expect(cy.getElementById("a").style("shape")).toBe("ellipse")
    expect(cy.getElementById("a").style("label")).toBe("Demo a")
    cy.destroy()
  })

  it("node labels never ellipsise in the library", () => {
    // nodeLabel truncates at the logical end inside a bidi isolate; Cytoscape's ellipsis would cut RTL names on the wrong side.
    const cy = headless([{ data: nodeData(node("a")) }])
    const n = cy.getElementById("a")
    expect(n.style("text-wrap")).not.toBe("ellipsis")
    // Pixel backstop: wrap at whitespace only (Cytoscape's "anywhere" and "ellipsis" split by UTF-16 unit and
    // would break emoji); generous enough that 32 Latin graphemes stay on one line.
    expect(n.style("text-wrap")).toBe("wrap")
    expect(n.style("text-overflow-wrap")).toBe("whitespace")
    expect(parseFloat(n.style("text-max-width"))).toBe(LABEL_MAX_WIDTH_PX)
    cy.destroy()
  })

  it("renders the ontology shape", () => {
    const cy = headless([{ data: nodeData(node("a", { shape: "diamond" })) }, { data: nodeData(node("b", { shape: "hexagon" })) }])
    expect(cy.getElementById("a").style("shape")).toBe("diamond")
    expect(cy.getElementById("b").style("shape")).toBe("hexagon")
    cy.destroy()
  })

  it("badges render: up to two glyphs lead the label", () => {
    const cy = headless([{ data: nodeData(node("a", { badges: ["★", "⚑", "◉"] })) }])
    expect(cy.getElementById("a").style("label")).toBe("★ ⚑ \u2068Demo a\u2069")
    cy.destroy()
  })

  it("claim pending dashed; disputed warns; internal shows the outbound-blocked glyph", () => {
    const cy = headless([
      { data: nodeData(node("p", { claim: "pending" })) },
      { data: nodeData(node("d", { claim: "disputed" })) },
      { data: nodeData(node("i", { claim: "internal" })) },
    ])
    expect(cy.getElementById("p").style("border-style")).toBe("dashed")
    expect(cy.getElementById("p").style("label")).toBe("Pending · \u2068Demo p\u2069")
    expect(cy.getElementById("d").style("border-style")).toBe("solid")
    expect(cy.getElementById("d").style("label")).toBe("⚠ \u2068Demo d\u2069")
    expect(cy.getElementById("i").style("label")).toBe("⊘ \u2068Demo i\u2069")
    expect(cy.getElementById("i").style("label")).not.toMatch(/lock|private/i)
    cy.destroy()
  })

  it("association edge has midpoint glyph and no arrowhead; hover shows its name", () => {
    const assoc = node("as1", { label: "Demo Assignment", association: { sourceId: "a", targetId: "b" } })
    const cy = headless([{ data: nodeData(node("a")) }, { data: nodeData(node("b")) }, { data: associationEdgeData(assoc as never) }])
    const edge = cy.getElementById("as1")
    expect(edge.isEdge()).toBe(true)
    expect(edge.style("label")).toBe("⬡")
    expect(edge.style("target-arrow-shape")).toBe("none")
    edge.addClass("hover")
    expect(edge.style("label")).toBe("⬡ Demo Assignment")
    cy.destroy()
  })

  it("dimOthers lowers opacity of non-highlighted elements", () => {
    const cy = headless([
      { data: nodeData(node("a")) },
      { data: nodeData(node("b")) },
      { data: nodeData(node("c")) },
      { data: { id: "ab", source: "a", target: "b", label: "leads", symmetric: false } },
      { data: { id: "bc", source: "b", target: "c", label: "leads", symmetric: false } },
    ])
    applyOverlays(cy, { highlight: ["a"], dimOthers: true })
    expect(Number(cy.getElementById("a").style("opacity"))).toBe(1)
    expect(Number(cy.getElementById("b").style("opacity"))).toBe(0.25)
    expect(cy.getElementById("bc").style("line-style")).toBe("dotted")

    // Paths of node ids also light up the edges between consecutive nodes.
    applyOverlays(cy, { paths: [["a", "b"]], dimOthers: true })
    expect(cy.getElementById("ab").hasClass("ov-path")).toBe(true)
    expect(Number(cy.getElementById("ab").style("opacity"))).toBe(1)
    expect(Number(cy.getElementById("c").style("opacity"))).toBe(0.25)

    // Without dimOthers (or with nothing highlighted) nothing dims.
    applyOverlays(cy, { dimOthers: true })
    expect(cy.elements(".ov-dim")).toHaveLength(0)
    cy.destroy()
  })

  it("halos draw an underlay", () => {
    const cy = headless([{ data: nodeData(node("a")) }])
    applyOverlays(cy, { halos: ["a"] })
    expect(Number(cy.getElementById("a").style("underlay-opacity"))).toBeGreaterThan(0)
    cy.destroy()
  })

  it("lod label threshold hides labels below the zoom level via min-zoomed-font-size", () => {
    const cy = headless([{ data: nodeData(node("a")) }], { labelZoomThreshold: 0.5 })
    expect(parseFloat(cy.getElementById("a").style("min-zoomed-font-size"))).toBe(6)
    cy.destroy()
  })
})
