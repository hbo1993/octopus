"""Domain errors rendered as RFC 9457 Problem Details."""

from __future__ import annotations

from typing import Any, ClassVar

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


def problem_response(
    type_: str, status: int, title: str, detail: str | None = None, **extra: Any
) -> JSONResponse:
    body: dict[str, Any] = {"type": type_, "title": title, "status": status}
    if detail:
        body["detail"] = detail
    body.update(extra)
    return JSONResponse(body, status_code=status, media_type=PROBLEM_JSON)


_HTTP_STATUS_TYPES = {401: Unauthenticated, 403: ForbiddenAction, 404: NotFound}


def install_error_handlers(app: FastAPI) -> None:
    async def domain_handler(_: Request, exc: Exception) -> JSONResponse:
        assert isinstance(exc, DomainError)
        return problem_response(exc.type_, exc.status, exc.title, exc.detail, **exc.extra)

    async def validation_handler(_: Request, exc: Exception) -> JSONResponse:
        assert isinstance(exc, RequestValidationError)
        # Echo locations and messages only; never echo submitted values.
        errors = [
            {"loc": [str(part) for part in err.get("loc", ())], "msg": str(err.get("msg", ""))}
            for err in exc.errors()
        ]
        return problem_response(
            ValidationFailed.type_, ValidationFailed.status, ValidationFailed.title, errors=errors
        )

    async def http_handler(_: Request, exc: Exception) -> JSONResponse:
        assert isinstance(exc, StarletteHTTPException)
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
