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
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.logging import get_logger, get_request_id

logger = get_logger("app.errors")

_INTERNAL_MESSAGE = "Erreur interne du serveur."


def _format_traceback(exc: BaseException) -> str:
    return "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))


def _record_incident(scope: Scope, **kwargs: Any) -> None:
    """Persist an HTTP-triggered incident to the ``server_events`` table.

    The request id goes into ``context`` (free JSON column): it links the row to the log lines
    of the same request without a migration.

    Imported lazily to avoid a circular import (services -> db -> settings) at
    module load, and wrapped so incident recording never breaks the response.
    """
    try:
        from app.services import server_events

        request_id = get_request_id()
        server_events.record(
            http_method=scope.get("method"),
            path=scope.get("path"),
            context={"request_id": request_id} if request_id else None,
            **kwargs,
        )
    except Exception:  # pragma: no cover - defensive
        logger.exception("Failed to record server incident")


# Set in the ASGI scope once the exception net has logged and recorded an unhandled
# exception, so the ``Exception`` handler, called afterwards by Starlette's
# ServerErrorMiddleware with the same exception, does not do it a second time.
_SCOPE_EXCEPTION_RECORDED = "eticmembers.exception_recorded"


def _record_unhandled(scope: Scope, exc: BaseException) -> None:
    """Log the real error server-side and record it, trace included — never in the response."""
    logger.error(
        "Unhandled exception on %s %s",
        scope.get("method"),
        scope.get("path"),
        exc_info=exc,
    )
    _record_incident(
        scope,
        level="critical",
        source="exception",
        message=f"{type(exc).__name__}: {exc}",
        detail=_format_traceback(exc),
        status_code=500,
    )
    scope[_SCOPE_EXCEPTION_RECORDED] = True


class ExceptionNetMiddleware:
    """Turns an unhandled exception into the standard 500 **from inside** the middleware stack.

    The ``Exception`` handler alone is not enough: Starlette calls it from its
    ServerErrorMiddleware, which sits outside every user middleware. A 500 produced there
    crosses neither CORS nor the security headers nor the request id: the admin's browser sees
    an opaque network error instead of the API's message. Installed as the innermost
    middleware (``main.create_app``), this net answers before those layers.

    The exception is then **relayed**: the server (which closes the request with its own log
    line) and ``TestClient`` still see it. The scope marker keeps the ``Exception`` handler from
    logging and recording it again: exactly one ``server_events`` row.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        response_started = False

        async def send_tracking(message: Message) -> None:
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self.app(scope, receive, send_tracking)
        except Exception as exc:
            _record_unhandled(scope, exc)
            # Headers already sent: nothing coherent can follow, the server cuts the
            # connection rather than us writing a second body.
            if not response_started:
                await _internal_error_response()(scope, receive, send)
            raise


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
    """The error body. ``details`` is always present (``{}`` when empty), as in ETIC Docs and
    etic_auth: a client reads ``error.details.x`` without testing the key first."""
    return {"error": {"code": code, "message": message, "details": details or {}}}


def _internal_error_response() -> JSONResponse:
    return JSONResponse(status_code=500, content=_envelope("internal_error", _INTERNAL_MESSAGE))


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
                request.scope,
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
        if exc.status_code >= 500:
            # A 5xx detail is written by a library for its own logs, not for the client.
            logger.error("HTTP %d on %s: %s", exc.status_code, request.url.path, exc.detail)
            message = _INTERNAL_MESSAGE
        else:
            message = exc.detail if isinstance(exc.detail, str) else "Erreur."
        # ``headers`` carries what the status requires (``Allow`` of a 405, ``WWW-Authenticate``…).
        return JSONResponse(
            status_code=exc.status_code,
            content=_envelope(code, message),
            headers=exc.headers,
        )

    @app.exception_handler(Exception)
    async def _unhandled_handler(request: Request, exc: Exception) -> JSONResponse:
        # Last resort, for what escapes even the exception net (an exception raised by a
        # middleware above it). The usual case was already logged and recorded by
        # ExceptionNetMiddleware: the marker avoids a second trace and a second incident.
        if not request.scope.get(_SCOPE_EXCEPTION_RECORDED):
            _record_unhandled(request.scope, exc)
        return _internal_error_response()
