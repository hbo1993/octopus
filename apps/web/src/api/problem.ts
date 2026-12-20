import type { ProblemDetails, ProblemType } from "./types"

const KNOWN_TYPES: readonly ProblemType[] = [
  "validation_failed",
  "version_conflict",
  "forbidden_action",
  "not_found",
  "confirmation_required",
  "unauthenticated",
  "ai_unavailable",
  "ai_rate_limited",
]

/** One located validation error from a 422 response (`loc` is e.g. ["properties", key] or ["display_name"]). */
export interface FieldError {
  loc: (string | number)[]
  code: string
  msg: string
}

function parseFieldErrors(errors: unknown): FieldError[] {
  if (!Array.isArray(errors)) return []
  const out: FieldError[] = []
  for (const item of errors) {
    if (typeof item !== "object" || item === null) continue
    const { loc, code, msg } = item as Record<string, unknown>
    if (!Array.isArray(loc)) continue
    out.push({
      loc: loc.filter((part): part is string | number => typeof part === "string" || typeof part === "number"),
      code: typeof code === "string" ? code : "invalid",
      msg: typeof msg === "string" ? msg : "",
    })
  }
  return out
}

/** Error thrown by API helpers. Carries the Problem Details `type` and request ID only — never response bodies with record content. */
export class ApiError extends Error {
  readonly status: number
  readonly type: ProblemType | "network_error" | "unknown"
  readonly detail: string | null
  readonly requestId: string | null
  readonly fieldErrors: FieldError[]
  /** Machine-readable sub-code of a 422 (e.g. `duplicate_relationship`), when the server sends one. */
  readonly code: string | null
  /** IDs of records that block the request (e.g. the existing duplicate relationship). */
  readonly conflictingIds: string[]
  /** Which endpoint a `cardinality_violation` counts on, when the server says. */
  readonly side: "source" | "target" | null
  /** The change set item a refused apply stopped on, when the server says. */
  readonly itemId: string | null
  /** Field labels the server names (e.g. a task's `fields_still_missing`). */
  readonly labels: string[]

  constructor(args: {
    status: number
    type: ApiError["type"]
    title: string
    detail?: string | null
    requestId?: string | null
    fieldErrors?: FieldError[]
    code?: string | null
    conflictingIds?: string[]
    side?: "source" | "target" | null
    itemId?: string | null
    labels?: string[]
  }) {
    super(args.title)
    this.name = "ApiError"
    this.status = args.status
    this.type = args.type
    this.detail = args.detail ?? null
    this.requestId = args.requestId ?? null
    this.fieldErrors = args.fieldErrors ?? []
    this.code = args.code ?? null
    this.conflictingIds = args.conflictingIds ?? []
    this.side = args.side ?? null
    this.itemId = args.itemId ?? null
    this.labels = args.labels ?? []
  }
}

function isProblem(value: unknown): value is ProblemDetails {
  return typeof value === "object" && value !== null && "type" in value && "status" in value
}

/** Normalise a Problem Details type. Servers may send a bare key or a URI ending in the key. */
function normaliseType(raw: string): ApiError["type"] {
  const key = raw.split(/[/#:]/).pop() ?? raw
  return (KNOWN_TYPES as readonly string[]).includes(key) ? (key as ProblemType) : "unknown"
}

function fallbackType(status: number): ApiError["type"] {
  if (status === 401) return "unauthenticated"
  if (status === 403) return "forbidden_action"
  if (status === 404) return "not_found"
  if (status === 409) return "version_conflict"
  if (status === 422 || status === 400) return "validation_failed"
  return "unknown"
}

export function toApiError(error: unknown, response: Response): ApiError {
  const requestId = response.headers.get("x-request-id")
  if (isProblem(error)) {
    const type = normaliseType(String(error.type))
    const extra = error as unknown as Record<string, unknown>
    return new ApiError({
      status: response.status,
      type: type === "unknown" ? fallbackType(response.status) : type,
      title: error.title ?? "Request failed",
      detail: error.detail ?? null,
      requestId,
      fieldErrors: parseFieldErrors(error.errors),
      code: typeof extra.code === "string" ? extra.code : null,
      conflictingIds: Array.isArray(extra.conflicting_ids)
        ? extra.conflicting_ids.filter((id): id is string => typeof id === "string")
        : [],
      side: extra.side === "source" || extra.side === "target" ? extra.side : null,
      itemId: typeof extra.item_id === "string" ? extra.item_id : null,
      labels: Array.isArray(extra.labels) ? extra.labels.filter((l): l is string => typeof l === "string") : [],
    })
  }
  return new ApiError({
    status: response.status,
    type: fallbackType(response.status),
    title: "Request failed",
    requestId,
  })
}

/** User-facing copy per Problem Details type (UI_DESIGN §2.3). */
export const PROBLEM_COPY: Record<ApiError["type"], string> = {
  validation_failed: "Some of the information isn't valid. Check the fields and try again.",
  version_conflict: "This changed while you were working. Reload to see the latest version.",
  forbidden_action: "Your role doesn't allow this action.",
  not_found: "We couldn't find that.",
  confirmation_required: "This action needs an explicit confirmation.",
  unauthenticated: "Your session has ended. Redirecting to sign in…",
  ai_unavailable: "Octopilot is unavailable right now. Try again in a moment.",
  ai_rate_limited: "Octopilot has reached its usage limit for now. Wait a minute and try again.",
  network_error: "Octopus can't reach the server. Check your connection and try again.",
  unknown: "Something went wrong on our side. Try again in a moment.",
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    // These details are fixed server-side sentences ("This section took too long. Try again."), never record content.
    if ((error.type === "validation_failed" || error.type === "ai_unavailable") && error.detail) return error.detail
    return PROBLEM_COPY[error.type]
  }
  return PROBLEM_COPY.unknown
}

export function isApiError(error: unknown, type?: ApiError["type"]): error is ApiError {
  return error instanceof ApiError && (type === undefined || error.type === type)
}
