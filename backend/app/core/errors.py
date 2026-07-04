"""Standard error envelope + global exception handlers (ARCHITECTURE.md §8, cahier §11.2).

Every error response has the shape::

    { "error": { "code": "...", "message": "...", "details": {...} } }

Feature agents raise :class:`AppError`. Framework/validation/unhandled errors are mapped
here so nothing leaks stack traces, secrets or DB internals.
"""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.logging import get_logger

logger = get_logger("app.errors")

# Map HTTP status codes to stable error codes for framework-raised errors.
_STATUS_CODE_MAP: dict[int, str] = {
    400: "bad_request",
    401: "unauthenticated",
    403: "forbidden",
    404: "not_found",
    405: "method_not_allowed",
    409: "conflict",
    422: "validation_error",
    429: "rate_limited",
    500: "internal_error",
}


class AppError(Exception):
    """Application-level error carrying the standard envelope fields.

    ``code`` is a stable machine string, ``message`` is user-facing (no internals),
    ``http_status`` is the HTTP code, ``details`` is an optional JSON-serialisable dict.
    """

    def __init__(
        self,
        code: str,
        message: str,
        http_status: int = 400,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.http_status = http_status
        self.details = details or {}


def _envelope(code: str, message: str, details: dict[str, Any] | None = None) -> dict[str, Any]:
    body: dict[str, Any] = {"error": {"code": code, "message": message}}
    if details:
        body["error"]["details"] = details
    return body


# --- Common ready-made errors (convenience for feature agents) ---------------


def unauthenticated(message: str = "Authentification requise.", **details: Any) -> AppError:
    return AppError("unauthenticated", message, 401, details or None)


def forbidden(message: str = "Permission insuffisante.", **details: Any) -> AppError:
    return AppError("forbidden", message, 403, details or None)


def not_found(message: str = "Ressource introuvable.", **details: Any) -> AppError:
    return AppError("not_found", message, 404, details or None)


def conflict(message: str = "Conflit de cohérence.", **details: Any) -> AppError:
    return AppError("conflict", message, 409, details or None)


def register_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error_handler(request: Request, exc: AppError) -> JSONResponse:
        if exc.http_status >= 500:
            logger.error("AppError %s: %s", exc.code, exc.message)
        return JSONResponse(
            status_code=exc.http_status,
            content=_envelope(exc.code, exc.message, exc.details),
        )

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
        return JSONResponse(
            status_code=500,
            content=_envelope("internal_error", "Erreur interne du serveur."),
        )
