import createClient, { type Middleware } from "openapi-fetch"

import { ApiError, toApiError } from "./problem"
import type { paths } from "./schema"

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"])
export const CSRF_HEADER = "X-Octopus-CSRF"

let csrfToken: string | null = null
let csrfPromise: Promise<string> | null = null

/** Called whenever GET /api/v1/me succeeds so later writes reuse the session's token. */
export function setCsrfToken(token: string | null) {
  csrfToken = token
}

/** Full-page navigation to the IdP login; replaceable in tests. */
export const navigation = {
  toLogin(next: string) {
    window.location.assign(`/auth/login?next=${encodeURIComponent(next)}`)
  },
}

function currentPath() {
  return `${window.location.pathname}${window.location.search}`
}

async function fetchCsrfToken(): Promise<string> {
  if (csrfToken) return csrfToken
  csrfPromise ??= (async () => {
    const { data, error, response } = await api.GET("/api/v1/me")
    if (error || !data) throw toApiError(error, response)
    setCsrfToken(data.csrf_token)
    return data.csrf_token
  })().finally(() => {
    csrfPromise = null
  })
  return csrfPromise
}

const csrfMiddleware: Middleware = {
  async onRequest({ request }) {
    if (SAFE_METHODS.has(request.method.toUpperCase())) return request
    const token = await fetchCsrfToken()
    request.headers.set(CSRF_HEADER, token)
    return request
  },
}

const authMiddleware: Middleware = {
  onResponse({ response }) {
    if (response.status === 401) {
      setCsrfToken(null)
      navigation.toLogin(currentPath())
    }
    return response
  },
}

export const api = createClient<paths>({
  baseUrl: typeof window === "undefined" ? "http://localhost" : window.location.origin,
  credentials: "same-origin",
  // Resolve fetch at call time so tests can stub globalThis.fetch.
  fetch: (request) => globalThis.fetch(request),
})
api.use(authMiddleware, csrfMiddleware)

/**
 * Unwrap an openapi-fetch result: return data or throw an ApiError
 * (Problem Details). Network failures become `network_error`.
 */
export async function unwrap<T>(
  promise: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  let result: { data?: T; error?: unknown; response: Response }
  try {
    result = await promise
  } catch (cause) {
    if (cause instanceof ApiError) throw cause
    throw new ApiError({ status: 0, type: "network_error", title: "Network error" })
  }
  const { data, error, response } = result
  if (!response.ok || error !== undefined) throw toApiError(error, response)
  return data as T
}
