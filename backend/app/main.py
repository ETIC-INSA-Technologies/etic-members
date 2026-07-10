"""FastAPI application factory: middleware, exception handlers, router registration."""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from app.api.ext import api_ext
from app.api.v1 import api_v1
from app.api.v1.health import router as health_router
from app.core.config import settings
from app.core.errors import register_exception_handlers
from app.core.logging import configure_logging, get_logger

logger = get_logger("app.main")

# Security headers applied to every response (reverse proxy handles TLS/HSTS in prod).
_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "X-XSS-Protection": "0",
}


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next) -> Response:
        response = await call_next(request)
        for key, value in _SECURITY_HEADERS.items():
            response.headers.setdefault(key, value)
        return response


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
    yield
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
