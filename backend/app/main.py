"""FastAPI application factory: middleware, exception handlers, router registration."""

from __future__ import annotations

import asyncio
import contextlib
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.ext import api_ext
from app.api.v1 import api_v1
from app.api.v1.health import router as health_router
from app.core.config import settings
from app.core.errors import register_exception_handlers
from app.core.logging import configure_logging, get_logger
from app.services import app_settings

logger = get_logger("app.main")

# Security headers applied to every response (reverse proxy handles TLS/HSTS in prod).
_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "X-XSS-Protection": "0",
}


class BodySizeLimitMiddleware:
    """Reject any request body over the ``max_request_body_bytes`` setting (413).

    Default safety net so no endpoint accepts unbounded uploads: per-file rules
    (photo/BA, see ``services/files.py``) still apply their own smaller caps, but they
    only run *after* the body has been read — this middleware is what stops an abusive
    multi-GB body from being buffered at all. Honest clients are cut off by the
    ``Content-Length`` check before any transfer; chunked/lying clients are cut off
    mid-stream as soon as the counted bytes exceed the cap.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    @staticmethod
    def _max_bytes() -> int:
        """The live cap: admin-overridable (app_settings), .env default as fallback."""
        try:
            return app_settings.get_all_cached()["max_request_body_bytes"]
        except Exception:  # noqa: BLE001 — a settings read must never 500 a request
            return settings.MAX_REQUEST_BODY_BYTES

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        max_bytes = self._max_bytes()

        declared = next((v for k, v in scope.get("headers", []) if k == b"content-length"), None)
        if declared is not None:
            try:
                if int(declared) > max_bytes:
                    response = JSONResponse(
                        status_code=413,
                        content={
                            "error": {
                                "code": "payload_too_large",
                                "message": "Fichier ou requête trop volumineux.",
                                "details": {"max_bytes": max_bytes},
                            }
                        },
                    )
                    await response(scope, receive, send)
                    return
            except ValueError:
                pass  # malformed header — let the server/framework reject it

        received = 0

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > max_bytes:
                    # Must be an HTTPException: FastAPI re-raises those from body
                    # parsing (anything else is swallowed into a generic 400). The
                    # registered handler maps 413 to the payload_too_large envelope.
                    raise StarletteHTTPException(413, "Fichier ou requête trop volumineux.")
            return message

        await self.app(scope, limited_receive, send)


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next) -> Response:
        response = await call_next(request)
        for key, value in _SECURITY_HEADERS.items():
            response.headers.setdefault(key, value)
        return response


# Scheduled member-status changes (mandate handover) are applied on their due day by
# this in-process sweep: once at startup, then hourly, so a change lands within the
# hour of the changeover day without any external scheduler.
_STATUS_SWEEP_SECONDS = 3600.0


def _apply_due_status_changes_once() -> None:
    from app.core.db import SessionLocal
    from app.services import handover

    with SessionLocal() as db:
        applied = handover.apply_due_status_changes(db)
        db.commit()
    if applied:
        logger.info("Applied %d scheduled member status change(s)", applied)


async def _status_change_sweeper() -> None:
    from app.services import server_events

    while True:
        try:
            _apply_due_status_changes_once()
        except Exception as exc:  # noqa: BLE001 — the sweep must survive to retry
            logger.exception("Scheduled status sweep failed")
            try:
                # Reporting the failure must not become the failure: this write hits the
                # very database whose unavailability is the likeliest cause of the sweep
                # error, and an exception escaping here would kill the loop for good —
                # the deferred statuses would then never be applied until a restart.
                server_events.record(
                    source="handover",
                    message="Échec de l'application des changements de statut programmés",
                    detail=str(exc),
                )
            except Exception:  # noqa: BLE001
                logger.exception("Could not record the scheduled status sweep failure")
        await asyncio.sleep(_STATUS_SWEEP_SECONDS)


@asynccontextmanager
async def _lifespan(app: FastAPI):
    logger.info(
        "ETIC Members API starting (env=%s, auth_mode=%s)",
        settings.APP_ENV,
        settings.AUTH_MODE,
    )
    # Materialise the default application settings so the app_settings table is
    # self-describing and external readers (backup scripts) always find a row.
    # Idempotent and never overwrites an admin override.
    try:
        from app.core.db import SessionLocal
        from app.services import app_settings

        with SessionLocal() as db:
            app_settings.ensure_defaults(db)
    except Exception:  # startup must not crash if the DB is briefly unavailable
        logger.exception("Failed to ensure default application settings")
    sweeper = asyncio.create_task(_status_change_sweeper())
    yield
    sweeper.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await sweeper
    logger.info("ETIC Members API shutting down")


def create_app() -> FastAPI:
    configure_logging()

    # NOTE (prod): protect /docs, /redoc and /openapi.json behind auth + an admin
    # permission and/or an IP allowlist (cahier §17.2). Disabled entirely in production
    # unless explicitly re-enabled behind such protection.
    docs_enabled = not settings.is_production
    app = FastAPI(
        title="ETIC Members API",
        version="0.1.0",
        description=(
            "Central members & RBAC API for the ETIC association. "
            "Authentication via Google OpenID Connect; authorization via RBAC "
            "(members -> groups -> permissions)."
        ),
        docs_url="/docs" if docs_enabled else None,
        redoc_url="/redoc" if docs_enabled else None,
        openapi_url="/openapi.json" if docs_enabled else None,
        lifespan=_lifespan,
    )

    # Innermost of the custom middleware so its 413 responses still get CORS +
    # security headers from the layers added below.
    app.add_middleware(BodySizeLimitMiddleware)
    # CORS — cahier §16.1.1: never the sole security mechanism.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_middleware(SecurityHeadersMiddleware)

    register_exception_handlers(app)

    app.include_router(health_router)  # /health at root
    app.include_router(api_v1)  # /api/v1/* (admin API — session tokens)
    app.include_router(api_ext)  # /api/ext/v1/* (satellite API — app credentials + app tokens)

    return app


app = create_app()
