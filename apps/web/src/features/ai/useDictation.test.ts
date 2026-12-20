import { act, renderHook } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { useDictation } from "./useDictation"

class FakeRecognition {
  static last: FakeRecognition | null = null
  lang = ""
  continuous = false
  interimResults = false
  onresult: ((event: unknown) => void) | null = null
  onend: (() => void) | null = null
  onerror: ((event: { error: string }) => void) | null = null
  start = vi.fn()
  stop = vi.fn(() => this.onend?.())
  constructor() { FakeRecognition.last = this }
}

afterEach(() => vi.unstubAllGlobals())

describe("useDictation", () => {
  it("is hidden when the browser has no speech recognition", () => {
    const { result } = renderHook(() => useDictation("", () => {}))
    expect(result.current.supported).toBe(false)
  })

  it("appends what is said to the text already typed, and stops on request", () => {
    vi.stubGlobal("webkitSpeechRecognition", FakeRecognition)
    const setText = vi.fn()
    const { result } = renderHook(() => useDictation("Who leads", setText))
    expect(result.current.supported).toBe(true)
    act(() => result.current.toggle())
    expect(result.current.listening).toBe(true)
    const r = FakeRecognition.last!
    act(() => r.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: " the education project" }], { isFinal: true })] }))
    expect(setText).toHaveBeenLastCalledWith("Who leads the education project")
    act(() => result.current.toggle())
    expect(r.stop).toHaveBeenCalled()
    expect(result.current.listening).toBe(false)
  })

  it("says how to fix a blocked microphone", () => {
    vi.stubGlobal("webkitSpeechRecognition", FakeRecognition)
    const { result } = renderHook(() => useDictation("", () => {}))
    act(() => result.current.toggle())
    act(() => FakeRecognition.last!.onerror?.({ error: "not-allowed" }))
    expect(result.current.error).toBe("Allow the microphone for this site to dictate.")
  })
})
