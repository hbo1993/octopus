import { QueryClient } from "@tanstack/react-query"

import { ApiError } from "@/api/problem"

/** Never retry auth/permission/not-found answers; retry transient failures once. */
export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: (failureCount, error) => {
          if (error instanceof ApiError && error.status > 0 && error.status < 500) return false
          return failureCount < 1
        },
        refetchOnWindowFocus: false,
      },
      mutations: { retry: false },
    },
  })
}
