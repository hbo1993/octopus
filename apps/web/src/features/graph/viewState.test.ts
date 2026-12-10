import { describe, expect, it } from "vitest"

import { parseGraphSearch, parsePath, pathParam } from "./viewState"

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"

describe("viewState", () => {
  it("parseGraphSearch drops malformed paths", () => {
    expect(parseGraphSearch({ focus: A, path: `${A},${B}` })).toEqual({ focus: A, path: `${A},${B}` })
    for (const path of [A, `${A},${A}`, `${A},${A.toUpperCase()}`, `${A},not-a-uuid`, `${A},${B},${C}`, `${A},`, "", 42, [A, B], null]) {
      expect(parseGraphSearch({ focus: A, path })).toEqual({ focus: A })
    }
    // focus and depth keep their CP3 rules.
    expect(parseGraphSearch({ focus: "nope", depth: 3 })).toEqual({})
    expect(parseGraphSearch({ focus: A, depth: 2 })).toEqual({ focus: A, depth: 2 })
    expect(parseGraphSearch({ focus: A, depth: "2" })).toEqual({ focus: A, depth: 2 })
    expect(parseGraphSearch({ focus: A, depth: 1 })).toEqual({ focus: A })
  })

  it("pathParam and parsePath round-trip", () => {
    expect(parsePath(pathParam(A, B))).toEqual([A, B])
    expect(parsePath(pathParam(B, A))).toEqual([B, A])
    expect(parsePath(undefined)).toBeUndefined()
    expect(parsePath(`${A},${A}`)).toBeUndefined()
  })
})
