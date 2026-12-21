import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { ImportantAround, ReplayHistogram, type ImportantItem } from "./ReplayHistogram"

const step = (day: string) => ({ at: `${day}T10:00:00Z`, day, changes: 1, daily_nodes: 1, daily_relationships: 0, daily_other: 0 })
const kickoff: ImportantItem = { kind: "event", id: "e1", date: "2026-03-02", title: "Kickoff", record_id: "e1", record_name: "Kickoff" }
const scope: ImportantItem = { kind: "note", id: "n1", date: "2026-03-04", title: "Signed the pilot scope.", record_id: "p1", record_name: "Demo PM" }
const later: ImportantItem = { kind: "event", id: "e2", date: "2027-01-01", title: "Out of range", record_id: "e2", record_name: "Out of range" }

describe("ReplayHistogram important markers", () => {
  it("marks important events and notes on their day and jumps there on click", async () => {
    const onPickDay = vi.fn()
    render(<ReplayHistogram steps={[step("2026-03-01"), step("2026-03-05")]} important={[kickoff, scope, later]}
      onPick={vi.fn()} onInspect={vi.fn()} onFocusDay={vi.fn()} onPickDay={onPickDay} />)
    const markers = screen.getByRole("list", { name: "Important events and notes" })
    expect(markers.querySelectorAll("button")).toHaveLength(2)  // the out-of-range event is not drawn
    const event = screen.getByRole("button", { name: /^Important event: Kickoff/ })
    expect(screen.getByRole("button", { name: /^Important note on Demo PM: Signed the pilot scope\./ })).toBeInTheDocument()
    await userEvent.click(event)
    expect(onPickDay).toHaveBeenCalledWith("2026-03-02")
  })

  it("draws no marker row without important items", () => {
    render(<ReplayHistogram steps={[step("2026-03-01")]} onPick={vi.fn()} onInspect={vi.fn()} onFocusDay={vi.fn()} />)
    expect(screen.queryByRole("list", { name: "Important events and notes" })).not.toBeInTheDocument()
  })

  it("lists what was important around a date", () => {
    render(<ImportantAround items={[kickoff, scope, later]} day="2026-03-03" />)
    const around = screen.getByRole("region", { name: "Important around this date" })
    expect(around).toHaveTextContent("Kickoff")
    expect(around).toHaveTextContent("Signed the pilot scope. · note on Demo PM")
    expect(around).not.toHaveTextContent("Out of range")
  })
})
