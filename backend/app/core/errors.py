"""Standard error envelope + global exception handlers (ARCHITECTURE.md §8, cahier §11.2).

Every error response has the shape::

    { "error": { "code": "...", "message": "...", "details": {...} } }

Feature agents raise :class:`AppError`. Framework/validation/unhandled errors are mapped
here so nothing leaks stack traces, secrets or DB internals.
"""

from __future__ import annotations

import traceback
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.logging import get_logger

logger = get_logger("app.errors")


def _format_traceback(exc: BaseException) -> str:
    return "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))


def _record_incident(request: Request, **kwargs: Any) -> None:
    """Persist an HTTP-triggered incident to the ``server_events`` table.

    Imported lazily to avoid a circular import (services -> db -> settings) at
    module load, and wrapped so incident recording never breaks the response.
    """
    try:
        from app.services import server_events

        server_events.record(
            http_method=request.method,
            path=request.url.path,
            **kwargs,
        )
    except Exception:  # pragma: no cover - defensive
        logger.exception("Failed to record server incident")


# Map HTTP status codes to stable error codes for framework-raised errors.
_STATUS_CODE_MAP: dict[int, str] = {
    400: "bad_request",
    401: "unauthenticated",
    403: "forbidden",
    404: "not_found",
    405: "method_not_allowed",
    409: "conflict",
    413: "payload_too_large",
    422: "validation_error",
    429: "rate_limited",
    500: "internal_error",
}


class AppError(Exception):
    """Application-level error carrying the standard envelope fields.

    ``code`` is a stable machine string, ``message`` is user-facing (no internals),
    ``http_status`` is the HTTP code, ``details`` is an optional JSON-serialisable dict,
    ``headers`` optional HTTP headers sent with the response (``Retry-After`` on a 429).
    """

    def __init__(
        self,
        code: str,
        message: str,
        http_status: int = 400,
        details: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.http_status = http_status
        self.details = details or {}
        self.headers = headers


def _envelope(code: str, message: str, details: dict[str, Any] | None = None) -> dict[str, Any]:
    body: dict[str, Any] = {"error": {"code": code, "message": message}}
    if details:
        body["error"]["details"] = details
    return body


def error_response(exc: AppError) -> JSONResponse:
    """The standard envelope for ``exc`` — also used where no exception handler runs (the
    rate-limit middleware sits outside FastAPI's)."""
    return JSONResponse(
        status_code=exc.http_status,
        content=_envelope(exc.code, exc.message, exc.details),
        headers=exc.headers,
    )


def unauthenticated(message: str = "Authentification requise.", **details: Any) -> AppError:
    return AppError("unauthenticated", message, 401, details or None)


def forbidden(message: str = "Permission insuffisante.", **details: Any) -> AppError:
    return AppError("forbidden", message, 403, details or None)


# The external API (``/api/ext/v1``) gives its two 403 causes distinct codes: a satellite must
# tell "our application was revoked" (configuration, alert an admin) from "this member is
# disabled" (show it to the user) without parsing a French message.
def application_revoked() -> AppError:
    return AppError("application_revoked", "Application révoquée.", 403)


def member_disabled() -> AppError:
    return AppError("member_disabled", "Compte désactivé.", 403)


def rate_limited(retry_after: float) -> AppError:
    """429 with the wait in whole seconds (rounded up, at least 1), in the body and in the
    ``Retry-After`` header RFC 6585 prescribes."""
    seconds = max(1, int(retry_after) + 1)
    return AppError(
        "rate_limited",
        "Trop de tentatives. Réessayez dans quelques instants.",
        429,
        {"retry_after_seconds": seconds},
        headers={"Retry-After": str(seconds)},
    )


def not_found(message: str = "Ressource introuvable.", **details: Any) -> AppError:
    return AppError("not_found", message, 404, details or None)


def conflict(message: str = "Conflit de cohérence.", **details: Any) -> AppError:
    return AppError("conflict", message, 409, details or None)


def register_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error_handler(request: Request, exc: AppError) -> JSONResponse:
        if exc.http_status >= 500:
            logger.error("AppError %s: %s", exc.code, exc.message)
            _record_incident(
                request,
                level="error",
                source="exception",
                message=f"{exc.code}: {exc.message}",
                status_code=exc.http_status,
            )
        return error_response(exc)

    @app.exception_handler(RequestValidationError)
    async def _validation_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
        # Sanitise pydantic errors: keep field location & type, drop raw input values.
        details = {
            "errors": [
                {
                    "loc": list(err.get("loc", [])),
                    "type": err.get("type"),
                    "msg": err.get("msg"),
                }
                for err in exc.errors()
            ]
        }
        return JSONResponse(
            status_code=422,
            content=_envelope("validation_error", "Données invalides.", details),
        )

    @app.exception_handler(StarletteHTTPException)
    async def _http_exception_handler(
        request: Request, exc: StarletteHTTPException
    ) -> JSONResponse:
        code = _STATUS_CODE_MAP.get(exc.status_code, "error")
        message = exc.detail if isinstance(exc.detail, str) else "Erreur."
        return JSONResponse(status_code=exc.status_code, content=_envelope(code, message))

    @app.exception_handler(Exception)
    async def _unhandled_handler(request: Request, exc: Exception) -> JSONResponse:
        # Log the real error server-side; never leak internals to the client.
        logger.exception("Unhandled exception on %s %s", request.method, request.url.path)
        _record_incident(
            request,
            level="critical",
            source="exception",
            message=f"{type(exc).__name__}: {exc}",
            detail=_format_traceback(exc),
            status_code=500,
        )
        return JSONResponse(
            status_code=500,
            content=_envelope("internal_error", "Erreur interne du serveur."),
        )
