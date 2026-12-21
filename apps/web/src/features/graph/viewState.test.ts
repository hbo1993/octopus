import { describe, expect, it } from "vitest"

import { parseGraphSearch } from "./viewState"

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

describe("viewState", () => {
  it("parseGraphSearch keeps well-formed values and ignores old path links", () => {
    // Find Path was removed: an old `path` (and its `asOf`) in a bookmarked URL is dropped, not an error.
    expect(parseGraphSearch({ focus: A, path: `${A},${B}`, asOf: "2026-01-01" })).toEqual({ focus: A })
    expect(parseGraphSearch({ focus: "nope", depth: 3 })).toEqual({})
    expect(parseGraphSearch({ focus: A, depth: 2 })).toEqual({ focus: A, depth: 2 })
    expect(parseGraphSearch({ focus: A, depth: "2" })).toEqual({ focus: A, depth: 2 })
    expect(parseGraphSearch({ focus: A, depth: 1 })).toEqual({ focus: A })
  })
})
