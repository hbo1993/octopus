import { describe, expect, it } from "vitest"

import { seededPositions, seededRandom, seedFromString } from "./seed"

describe("layout seed", () => {
  it("derives a stable seed from the focus id", () => {
    expect(seedFromString("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")).toBe(seedFromString("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"))
    expect(seedFromString("a")).not.toBe(seedFromString("b"))
  })

  it("PRNG is reproducible for a seed", () => {
    const a = seededRandom(42)
    const b = seededRandom(42)
    const seqA = [a(), a(), a()]
    expect([b(), b(), b()]).toEqual(seqA)
    for (const v of seqA) expect(v >= 0 && v < 1).toBe(true)
  })

  it("starting positions are reproducible and independent of element order", () => {
    const first = seededPositions(["n1", "n2", "n3"], 7)
    expect(seededPositions(["n3", "n1", "n2"], 7)).toEqual(first)
    expect(seededPositions(["n1", "n2", "n3"], 8)).not.toEqual(first)
    expect(Object.keys(first).sort()).toEqual(["n1", "n2", "n3"])
  })
})
