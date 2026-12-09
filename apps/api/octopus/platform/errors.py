"""Domain errors rendered as RFC 9457 Problem Details."""

from __future__ import annotations

import re
from typing import Any, ClassVar, Final

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

PROBLEM_JSON = "application/problem+json"


class DomainError(Exception):
    type_: ClassVar[str] = "about:blank"
    status: ClassVar[int] = 500
    title: ClassVar[str] = "Internal error"

    def __init__(self, detail: str | None = None, **extra: Any) -> None:
        super().__init__(detail or self.title)
        self.detail = detail
        self.extra = extra


class NotFound(DomainError):
    type_ = "not_found"
    status = 404
    title = "Not found"


class ForbiddenAction(DomainError):
    type_ = "forbidden_action"
    status = 403
    title = "Action not permitted"


class ValidationFailed(DomainError):
    type_ = "validation_failed"
    status = 422
    title = "Validation failed"


class PayloadTooLarge(ValidationFailed):
    status = 413
    # Body-size middleware raises a Starlette HTTPException(413); this documents the shape.
    detail_text: ClassVar[str] = "Request body too large"


class VersionConflict(DomainError):
    type_ = "version_conflict"
    status = 409
    title = "Version conflict"


class ConfirmationRequired(DomainError):
    type_ = "confirmation_required"
    status = 409
    title = "Confirmation required"


class Unauthenticated(DomainError):
    type_ = "unauthenticated"
    status = 401
    title = "Authentication required"


# Lost races reported by PostgreSQL: deadlock_detected and serialization_failure. The command's
# transaction has been rolled back, so the caller sees the same answer as a stale If-Match.
CONCURRENCY_SQLSTATES: Final = frozenset({"40P01", "40001"})


def is_concurrency_failure(exc: BaseException) -> bool:
    """True when a driver error carries a deadlock or serialization-failure SQLSTATE."""
    orig = getattr(exc, "orig", None)
    code = getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)
    return code in CONCURRENCY_SQLSTATES


def problem_response(
    type_: str, status: int, title: str, detail: str | None = None, **extra: Any
) -> JSONResponse:
    body: dict[str, Any] = {"type": type_, "title": title, "status": status}
    if detail:
        body["detail"] = detail
    body.update(extra)
    return JSONResponse(body, status_code=status, media_type=PROBLEM_JSON)


# Request-validation errors are reduced to a fixed code and a fixed message per code. Pydantic's
# own messages echo submitted values (for example union_tag_invalid), so they are never copied.
_CODE_BY_PYDANTIC_TYPE: Final = {
    "missing": "required",
    "extra_forbidden": "unknown_field",
    "string_too_short": "too_short",
    "string_too_long": "too_long",
    "too_short": "too_few_items",
    "too_long": "too_many_items",
    "string_pattern_mismatch": "invalid_format",
    "json_invalid": "invalid_json",
    "string_unicode": "invalid_characters",
    "union_tag_invalid": "invalid_input",
    "union_tag_not_found": "invalid_input",
    "literal_error": "invalid_choice",
    "enum": "invalid_choice",
}
_MESSAGES: Final = {
    "required": "Field is required.",
    "unknown_field": "Unknown field.",
    "too_short": "Value is too short.",
    "too_long": "Value is too long.",
    "too_few_items": "Too few items.",
    "too_many_items": "Too many items.",
    "invalid_format": "Value is not in the expected format.",
    "invalid_json": "Request body is not valid JSON.",
    "invalid_input": "Input is not valid.",
    "invalid_choice": "Value is not an allowed choice.",
    "invalid_type": "Value has the wrong type.",
    "out_of_range": "Value is out of range.",
    "invalid_value": "Value is not valid.",
    "invalid_characters": "Text contains invalid characters.",
    "too_many_properties": "Too many properties.",
    "too_many_constraints": "Too many constraints.",
    "unknown_icon": "Icon is not in the curated icon set.",
    "invalid_date": "Date or precision is invalid.",
    "invalid_bound": "This bound is not allowed here.",
    "range_order": "The start must not be after the end.",
}
_CUSTOM_CODES: Final = frozenset(
    {
        "invalid_characters",
        "too_many_properties",
        "too_many_constraints",
        "unknown_icon",
        "invalid_date",
        "invalid_bound",
        "range_order",
    }
)
_SAFE_LOC: Final = re.compile(r"[A-Za-z0-9_.\-]{1,63}")


def safe_loc_part(part: object) -> str:
    """A location segment is echoed only when it is short and plain; keys may be user input."""
    text = str(part)
    return text if _SAFE_LOC.fullmatch(text) else "<key>"


def _code_for(kind: str) -> str:
    if kind in _CUSTOM_CODES:
        return kind
    if kind in _CODE_BY_PYDANTIC_TYPE:
        return _CODE_BY_PYDANTIC_TYPE[kind]
    if kind.endswith("_type"):
        return "invalid_type"
    if kind.endswith("_parsing") or kind.startswith(("uuid_", "url_")):
        return "invalid_format"
    if kind.startswith(("greater_than", "less_than", "multiple_of", "finite_number")):
        return "out_of_range"
    return "invalid_value"


_HTTP_STATUS_TYPES = {401: Unauthenticated, 403: ForbiddenAction, 404: NotFound}


def install_error_handlers(app: FastAPI) -> None:
    async def domain_handler(_: Request, exc: Exception) -> JSONResponse:
        assert isinstance(exc, DomainError)
        return problem_response(exc.type_, exc.status, exc.title, exc.detail, **exc.extra)

    async def validation_handler(_: Request, exc: Exception) -> JSONResponse:
        assert isinstance(exc, RequestValidationError)
        # Locations (sanitized), a stable code and a fixed message; never submitted values.
        errors: list[dict[str, Any]] = []
        for err in exc.errors():  # only type and loc are read; input/ctx/msg never are
            code = _code_for(str(err.get("type", "")))
            errors.append(
                {
                    "loc": [safe_loc_part(part) for part in err.get("loc", ())],
                    "code": code,
                    "msg": _MESSAGES.get(code, _MESSAGES["invalid_value"]),
                }
            )
        return problem_response(
            ValidationFailed.type_, ValidationFailed.status, ValidationFailed.title, errors=errors
        )

    async def http_handler(_: Request, exc: Exception) -> JSONResponse:
        assert isinstance(exc, StarletteHTTPException)
        if exc.status_code == 413:
            return problem_response(
                ValidationFailed.type_,
                413,
                ValidationFailed.title,
                PayloadTooLarge.detail_text,
            )
        mapped = _HTTP_STATUS_TYPES.get(exc.status_code)
        if mapped is not None:
            return problem_response(mapped.type_, mapped.status, mapped.title)
        return problem_response("about:blank", exc.status_code, str(exc.detail))

    async def unhandled_handler(_: Request, __: Exception) -> JSONResponse:
        # Generic body only: no message, exception type or traceback reaches the client.
        # (Starlette re-raises afterwards so the server still logs the error.)
        return problem_response("internal_error", 500, "Internal error")

    app.add_exception_handler(DomainError, domain_handler)
    app.add_exception_handler(RequestValidationError, validation_handler)
    app.add_exception_handler(StarletteHTTPException, http_handler)
    app.add_exception_handler(Exception, unhandled_handler)
