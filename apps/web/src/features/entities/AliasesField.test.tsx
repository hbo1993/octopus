import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { describe, expect, it, vi } from "vitest"

import { ApiError } from "@/api/problem"

import { mapFieldErrors } from "./api"
import { AliasesField } from "./AliasesField"

function Harness({ initial = [], errors = {}, onSubmit = () => {} }: { initial?: string[]; errors?: Record<number, string>; onSubmit?: () => void }) {
  const [value, setValue] = useState<string[]>(initial)
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit()
      }}
    >
      <AliasesField value={value} onChange={setValue} errors={errors} />
      <output data-testid="value">{JSON.stringify(value)}</output>
    </form>
  )
}

describe("AliasesField", () => {
  it("adds and removes aliases by keyboard", async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<Harness onSubmit={onSubmit} />)

    const input = screen.getByRole("textbox", { name: /add alias/i })
    await user.type(input, "  D. PM {Enter}")
    await user.type(input, "PM Demo{Enter}")
    expect(onSubmit).not.toHaveBeenCalled() // Enter adds, it does not submit the form
    expect(screen.getByTestId("value")).toHaveTextContent('["D. PM","PM Demo"]')
    expect(input).toHaveValue("")
    await user.type(input, "   {Enter}") // blank adds nothing
    expect(screen.getByTestId("value")).toHaveTextContent('["D. PM","PM Demo"]')

    const remove = screen.getByRole("button", { name: "Remove alias D. PM" })
    remove.focus()
    await user.keyboard("{Enter}")
    expect(screen.getByTestId("value")).toHaveTextContent('["PM Demo"]')
    expect(screen.queryByRole("button", { name: "Remove alias D. PM" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Remove alias PM Demo" })).toBeInTheDocument()
  })

  it("shows a located error on its alias", () => {
    render(<Harness initial={["Demo PM", "Other"]} errors={{ 0: "This alias repeats the name or another alias." }} />)
    const item = screen.getByRole("listitem", { name: "Demo PM" })
    expect(item).toHaveAccessibleDescription("This alias repeats the name or another alias.")
  })

  it("maps [aliases, i] errors by index, with numeric or string positions", () => {
    const error = new ApiError({
      status: 422,
      type: "validation_failed",
      title: "Validation failed",
      fieldErrors: [
        { loc: ["aliases", 1], code: "duplicate_alias", msg: "" },
        { loc: ["body", "aliases", "0"], code: "invalid_characters", msg: "Text contains invalid characters." },
      ],
    })
    const mapped = mapFieldErrors(error)
    expect(mapped.aliases).toEqual({ 1: "This alias repeats the name or another alias.", 0: "Text contains invalid characters." })
    expect(mapped.other).toEqual([])
  })
})
