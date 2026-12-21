import cytoscape, { type ElementDefinition } from "cytoscape"
import { describe, expect, it } from "vitest"

import type { CanvasNode } from "../types"
import { associationEdgeData, nodeData } from "./elements"
import { applyOverlays } from "./overlays"
import { buildStylesheet, LABEL_MAX_WIDTH_PX, readCanvasTheme } from "./style"
import { mainLabelShown, sublabelInBand, syncSublabels } from "./sublabels"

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

  it("claim pending dashed; disputed warns", () => {
    const cy = headless([
      { data: nodeData(node("p", { claim: "pending" })) },
      { data: nodeData(node("d", { claim: "disputed" })) },
    ])
    expect(cy.getElementById("p").style("border-style")).toBe("dashed")
    expect(cy.getElementById("p").style("label")).toBe("Pending · \u2068Demo p\u2069")
    expect(cy.getElementById("d").style("border-style")).toBe("solid")
    expect(cy.getElementById("d").style("label")).toBe("⚠ \u2068Demo d\u2069")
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
    expect(parseFloat(cy.getElementById("a").style("min-zoomed-font-size"))).toBe(6.5)
    cy.destroy()
  })
})

describe("node type appearance", () => {
  const look = (extra: Partial<NonNullable<CanvasNode["look"]>> = {}) => ({
    width: 38, height: 38, iconPx: 21, border: "none" as const, fill: "solid" as const, ...extra,
  })

  it("defaults add no fields, so existing nodes draw exactly as before", () => {
    expect(nodeData(node("a", { color: "#336699" }))).not.toHaveProperty("w")
  })

  it("draws the configured shape and size", () => {
    const cy = headless([{ data: nodeData(node("a", { color: "#336699", shape: "hexagon", look: look() })) }])
    const n = cy.getElementById("a")
    expect(n.style("shape")).toBe("hexagon")
    expect(n.width()).toBe(38)
    cy.destroy()
  })

  it("draws borders in a darker shade of the type colour, never black", () => {
    const cy = headless([{ data: nodeData(node("a", { color: "#336699", look: look({ border: "dashed" }) })) }])
    const n = cy.getElementById("a")
    expect(n.style("border-style")).toBe("dashed")
    expect(n.style("border-color")).not.toMatch(/rgb\(0, ?0, ?0\)/)
    expect(n.style("border-color")).not.toBe(n.style("background-color"))
    cy.destroy()
  })

  it("tinted and outline fills keep the colour on the border", () => {
    const cy = headless([
      { data: nodeData(node("t", { color: "#336699", look: look({ fill: "tinted" }) })) },
      { data: nodeData(node("o", { color: "#336699", look: look({ fill: "outline" }) })) },
    ])
    expect(Number(cy.getElementById("t").style("background-opacity"))).toBeLessThan(1)
    expect(cy.getElementById("o").style("border-color")).toBe(cy.getElementById("t").style("border-color"))
    cy.destroy()
  })

  it("selection adds a ring outside the shape and leaves the type's border alone", () => {
    const cy = headless([{ data: nodeData(node("a", { color: "#336699", look: look({ border: "dashed" }) })) }])
    const n = cy.getElementById("a")
    const before = n.style("border-color")
    n.addClass("is-selected")
    expect(n.style("border-color")).toBe(before)
    expect(n.style("border-style")).toBe("dashed")
    expect(parseFloat(n.style("outline-width"))).toBeGreaterThan(0)
    cy.destroy()
  })

  it("a hidden label still appears when the node is selected", () => {
    const cy = headless([{ data: nodeData(node("a", { look: look({ hideLabel: true }) })) }])
    const n = cy.getElementById("a")
    expect(Number(n.style("text-opacity"))).toBe(0)
    n.addClass("is-selected")
    expect(Number(n.style("text-opacity"))).toBe(1)
    cy.destroy()
  })

  it("draws the name as the label (13px semibold, fg) and carries the secondary line as sublabel", () => {
    const data = nodeData(node("a", { secondaryLabel: "Demo type" }))
    expect(data.label).toBe("Demo a")
    expect(data.sublabel).toBe("Demo type")
    const cy = headless([{ data }])
    const n = cy.getElementById("a")
    expect(n.style("label")).toBe("Demo a")
    expect(n.style("font-size")).toBe("13px")
    expect(String(n.style("font-weight"))).toBe("600")
    cy.destroy()
  })

  it("the secondary line shows only while the main label does", () => {
    const cy = headless(
      [
        { data: nodeData(node("a", { secondaryLabel: "Type" })) },
        { data: nodeData(node("h", { secondaryLabel: "Type", look: { width: 34, height: 34, iconPx: 16, border: "none", fill: "solid", hideLabel: true } })) },
        { data: nodeData(node("hub", { secondaryLabel: "Call", hub: true })) },
      ],
      { labelZoomThreshold: 0.5 },
    )
    const a = cy.getElementById("a")
    const h = cy.getElementById("h")
    const hub = cy.getElementById("hub")
    expect(mainLabelShown(a, 1)).toBe(true)
    // Level of detail: under the zoom threshold the name hides, so the secondary line does too.
    expect(mainLabelShown(a, 0.4)).toBe(false)
    expect(mainLabelShown(h, 1)).toBe(false)
    h.addClass("hover")
    expect(mainLabelShown(h, 1)).toBe(true)
    expect(mainLabelShown(hub, 1)).toBe(false)
    hub.addClass("is-selected")
    expect(mainLabelShown(hub, 1)).toBe(true)
    a.style("display", "none")
    expect(mainLabelShown(a, 1)).toBe(false)
    cy.destroy()
  })

  it("syncs aria-hidden, non-interactive sublabel spans; dimmed nodes fade; hidden ones drop", () => {
    const cy = headless([{ data: nodeData(node("a", { secondaryLabel: "Demo type" })) }, { data: nodeData(node("b")) }])
    const layer = document.createElement("div")
    const spans = new Map<string, HTMLSpanElement>()
    const seen = new Set<string>()
    syncSublabels(cy, layer, spans, seen)
    expect([...seen]).toEqual(["sub:a"])
    const span = spans.get("sub:a")!
    expect(span.textContent).toBe("Demo type")
    expect(span.getAttribute("aria-hidden")).toBe("true")
    expect(span.style.pointerEvents).toBe("none")
    expect(span.style.fontSize).toBe("11px")
    expect(span.style.opacity).toBe("1")
    cy.getElementById("a").addClass("ov-dim")
    syncSublabels(cy, layer, spans, new Set())
    expect(span.style.opacity).toBe("0.25")
    cy.getElementById("a").style("display", "none")
    const after = new Set<string>()
    syncSublabels(cy, layer, spans, after)
    expect(after.size).toBe(0)
    cy.destroy()
  })
})

describe("semantic zoom bands", () => {
  const els = (): ElementDefinition[] => [
    { data: nodeData(node("a", { secondaryLabel: "Type" })) },
    { data: nodeData(node("b", { secondaryLabel: "Type" })) },
    { data: nodeData(node("f", { focus: true })) },
    { data: nodeData(node("h", { look: { width: 34, height: 34, iconPx: 16, border: "none", fill: "solid", hideLabel: true } })) },
    { data: { id: "e", source: "a", target: "b", label: "leads", symmetric: false } },
  ]
  const opacity = (cy: cytoscape.Core, id: string) => Number(cy.getElementById(id).style("text-opacity"))

  it("far: names hide except on selected, hovered, active, AI-highlighted and focus nodes; no edge labels", () => {
    const cy = headless(els(), { band: "far", edgeLabels: true })
    expect(opacity(cy, "a")).toBe(0)
    expect(opacity(cy, "f")).toBe(1)
    expect(cy.getElementById("e").style("label")).toBe("")
    cy.getElementById("a").addClass("ov-highlight")
    expect(opacity(cy, "a")).toBe(1)
    cy.getElementById("b").addClass("ov-ai")
    expect(opacity(cy, "b")).toBe(1)
    // A type whose label is hidden keeps its own rule: hover, selection or keyboard focus only.
    cy.getElementById("h").addClass("ov-highlight")
    expect(opacity(cy, "h")).toBe(0)
    cy.getElementById("h").addClass("is-selected")
    expect(opacity(cy, "h")).toBe(1)
    cy.getElementById("e").addClass("hover")
    expect(cy.getElementById("e").style("label")).toBe("leads")
    cy.destroy()
  })

  it("normal and close: names show and the Edge labels preference applies", () => {
    for (const band of ["normal", "close"] as const) {
      const cy = headless(els(), { band, edgeLabels: true })
      expect(opacity(cy, "a")).toBe(1)
      expect(opacity(cy, "h")).toBe(0)
      expect(cy.getElementById("e").style("label")).toBe("leads")
      cy.destroy()
    }
  })

  it("secondary lines: none far, hovered/selected/active only in normal, all when close", () => {
    const cy = headless(els())
    const a = cy.getElementById("a")
    const b = cy.getElementById("b")
    expect(sublabelInBand(a, "close")).toBe(true)
    expect(sublabelInBand(a, "normal")).toBe(false)
    b.addClass("is-selected")
    expect(sublabelInBand(b, "normal")).toBe(true)
    expect(sublabelInBand(b, "far")).toBe(false)
    const layer = document.createElement("div")
    const seen = new Set<string>()
    syncSublabels(cy, layer, new Map(), seen, "normal")
    expect([...seen]).toEqual(["sub:b"])
    cy.destroy()
  })
})

describe("merged events", () => {
  const merged = (extra: Partial<CanvasNode> = {}) => associationEdgeData({
    ...node("ev", { iconKey: "mail", mergedCount: 2, ...extra }),
    association: { sourceId: "p1", targetId: "p2", title: "2 emails, latest · Demo event · 21 Dec 2026" },
  })

  it("draws only the marker and count; the long description shows on hover, not while selected", () => {
    const cy = headless([{ data: nodeData(node("p1")) }, { data: nodeData(node("p2")) }, { data: merged() }], { edgeLabels: true })
    const ev = cy.getElementById("ev")
    expect(ev.style("label")).toBe("")
    ev.addClass("is-selected")
    ev.addClass("is-active")
    ev.addClass("ov-highlight")
    expect(ev.style("label")).toBe("")
    ev.addClass("hover")
    expect(ev.style("label")).toBe("2 emails, latest · Demo event · 21 Dec 2026")
    cy.destroy()
  })

  it("without a channel icon keeps the association glyph, never the description", () => {
    const data = merged({ iconKey: undefined })
    const cy = headless([{ data: nodeData(node("p1")) }, { data: nodeData(node("p2")) }, { data }])
    const ev = cy.getElementById("ev")
    ev.addClass("is-selected")
    expect(ev.style("label")).toBe(data.glyph)
    cy.destroy()
  })

  it("a merged event hub shows its name on hover only", () => {
    const cy = headless([{ data: nodeData(node("hub", { hub: true, mergedCount: 3 })) }])
    const hub = cy.getElementById("hub")
    hub.addClass("is-selected")
    expect(Number(hub.style("text-opacity"))).toBe(0)
    hub.addClass("hover")
    expect(Number(hub.style("text-opacity"))).toBe(1)
    cy.destroy()
  })
})
