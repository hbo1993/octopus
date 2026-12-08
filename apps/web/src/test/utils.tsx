import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router"
import { render } from "@testing-library/react"
import type { ReactNode } from "react"

import { TooltipProvider } from "@/components/ui/tooltip"

export function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity, gcTime: Infinity },
      mutations: { retry: false },
    },
  })
}

/**
 * Render `ui` inside a real TanStack Router (memory history) and Query client.
 * A splat route accepts any navigation so tests can assert on the resulting location.
 */
export async function renderWithProviders(
  ui: ReactNode,
  { initialPath = "/", queryClient = createTestQueryClient() }: { initialPath?: string; queryClient?: QueryClient } = {},
) {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        {ui}
        <Outlet />
      </>
    ),
  })
  const splat = createRoute({ getParentRoute: () => rootRoute, path: "$", component: () => null })
  const index = createRoute({ getParentRoute: () => rootRoute, path: "/", component: () => null })
  const router = createRouter({
    routeTree: rootRoute.addChildren([index, splat]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  })
  await router.load()
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {/* eslint-disable-next-line @typescript-eslint/no-explicit-any -- test router has its own route tree */}
        <RouterProvider router={router as any} />
      </TooltipProvider>
    </QueryClientProvider>,
  )
  return { ...utils, router, queryClient }
}

export function jsonResponse(body: unknown, status = 200) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": status >= 400 ? "application/problem+json" : "application/json" },
  })
}
