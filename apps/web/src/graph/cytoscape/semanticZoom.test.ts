import { describe, expect, it } from "vitest"

import { CLOSE_ENTER, CLOSE_EXIT, FAR_ENTER, FAR_EXIT, zoomBand } from "./semanticZoom"

describe("zoomBand", () => {
  it("splits at the midpoints without a current band", () => {
    expect(zoomBand(0.3)).toBe("far")
    expect(zoomBand(0.7)).toBe("normal")
    expect(zoomBand(1)).toBe("close")
  })

  it("keeps the current band between the enter and exit levels (no flicker)", () => {
    const between = (FAR_ENTER + FAR_EXIT) / 2
    expect(zoomBand(between, "far")).toBe("far")
    expect(zoomBand(between, "normal")).toBe("normal")
    const near = (CLOSE_ENTER + CLOSE_EXIT) / 2
    expect(zoomBand(near, "close")).toBe("close")
    expect(zoomBand(near, "normal")).toBe("normal")
  })

  it("changes band once past the exit level, jumping bands on a large zoom step", () => {
    expect(zoomBand(FAR_EXIT + 0.01, "far")).toBe("normal")
    expect(zoomBand(FAR_ENTER - 0.01, "normal")).toBe("far")
    expect(zoomBand(CLOSE_ENTER, "normal")).toBe("close")
    expect(zoomBand(CLOSE_EXIT - 0.01, "close")).toBe("normal")
    expect(zoomBand(2, "far")).toBe("close")
    expect(zoomBand(0.2, "close")).toBe("far")
  })
})
