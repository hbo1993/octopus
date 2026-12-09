import { Link } from "@tanstack/react-router"

/**
 * Octopus logo (CSS-masked PNG so it follows currentColor) + wordmark in the heading face.
 * The logo is decorative; the link keeps its accessible name.
 */
export function Brand() {
  return (
    <Link
      to="/workspaces"
      className="flex items-center gap-2 rounded-full px-1 font-heading text-base font-bold tracking-tight"
      aria-label="Octopus — all workspaces"
    >
      <span aria-hidden className="brand-logo size-6" />
      <span>Octopus</span>
    </Link>
  )
}
