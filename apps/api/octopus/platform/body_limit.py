"""Request body size cap (pure ASGI, so it also bounds chunked uploads before parsing).

A declared Content-Length above the cap is rejected without reading the body; otherwise the
bytes actually received are counted and the request fails with 413 as soon as the cap is passed.
Responses use the Problem Details taxonomy (``validation_failed``, status 413).
"""

from __future__ import annotations

from typing import Final

from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from octopus.platform.errors import PayloadTooLarge, problem_response

MAX_BODY_BYTES: Final = 256 * 1024


class BodySizeLimitMiddleware:
    def __init__(self, app: ASGIApp, max_bytes: int = MAX_BODY_BYTES) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        for name, value in scope["headers"]:
            if name == b"content-length":
                try:
                    declared = int(value)
                except ValueError:
                    declared = 0
                if declared > self.max_bytes:
                    response = problem_response(
                        PayloadTooLarge.type_,
                        413,
                        PayloadTooLarge.title,
                        PayloadTooLarge.detail_text,
                    )
                    await response(scope, receive, send)
                    return
        received = 0

        async def limited() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    raise HTTPException(status_code=413)
            return message

        await self.app(scope, limited, send)
