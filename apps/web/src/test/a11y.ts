import { screen } from "@testing-library/react"

/** The rendered text a sighted user sees: text content without screen-reader-only or aria-hidden parts. */
export function visibleText(element: HTMLElement): string {
  const clone = element.cloneNode(true) as HTMLElement
  clone.querySelectorAll(".sr-only, [aria-hidden='true']").forEach((n) => n.remove())
  return (clone.textContent ?? "").replace(/\s+/g, " ").trim()
}

/** The computed accessible name of the only button whose name matches ``pattern``. */
export function accessibleNameOfButton(pattern: RegExp): { element: HTMLElement; name: string } {
  let name = ""
  const element = screen.getByRole("button", {
    name: (computed) => {
      if (!pattern.test(computed)) return false
      name = computed
      return true
    },
  })
  return { element, name }
}
