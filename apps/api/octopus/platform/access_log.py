"""Access-log hygiene: never record query strings (e.g. /auth/callback?code=…&state=…)."""

from __future__ import annotations

import logging

ACCESS_LOGGER = "uvicorn.access"


class StripQueryStringFilter(logging.Filter):
    """Drops the query string from uvicorn access records (args: client, method, path, ver, st)."""

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) >= 3 and isinstance(args[2], str):
            record.args = (*args[:2], args[2].split("?", 1)[0], *args[3:])
        return True


def install_access_log_filter() -> None:
    logger = logging.getLogger(ACCESS_LOGGER)
    if not any(isinstance(f, StripQueryStringFilter) for f in logger.filters):
        logger.addFilter(StripQueryStringFilter())
