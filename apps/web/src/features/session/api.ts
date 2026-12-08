import { queryOptions, useQuery } from "@tanstack/react-query"

import { api, setCsrfToken, unwrap } from "@/api/client"

export const meQueryOptions = queryOptions({
  queryKey: ["me"] as const,
  queryFn: async () => {
    const me = await unwrap(api.GET("/api/v1/me"))
    setCsrfToken(me.csrf_token)
    return me
  },
  staleTime: 5 * 60_000,
})

export function useMe() {
  return useQuery(meQueryOptions)
}

export async function logout() {
  await unwrap(api.POST("/auth/logout"))
}
