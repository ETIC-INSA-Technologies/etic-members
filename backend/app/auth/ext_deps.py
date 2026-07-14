"""FastAPI dependencies for the external API (``/api/ext/v1``).

Every external route authenticates the *calling application* first (mandatory
``X-Application-Code`` / ``X-Application-Secret`` headers — unlike ``get_calling_application``
in deps.py, absence is a 401, not "not a satellite"). Routes acting on behalf of a user
additionally require a Bearer app token whose audience is pinned to that same application:
a satellite can never wield another satellite's user tokens.

The admin dependencies (``get_current_member`` / ``require_permission``) are never used
here — the two APIs share no auth path (ARCHITECTURE.md « SSO et API externe »).
"""

from __future__ import annotations

import uuid
from collections.abc import Callable

from fastapi import Depends, Request
from sqlalchemy.orm import Session

from app.auth import app_tokens, satellite
from app.auth.deps import _extract_bearer_token
from app.core.config import settings
from app.core.db import get_db
from app.core.errors import AppError, forbidden
from app.models import Application, Member
from app.services import rbac


def require_application(request: Request, db: Session = Depends(get_db)) -> Application:
    """Authenticate the calling satellite application, or 401/403."""
    code = request.headers.get(satellite.APP_CODE_HEADER)
    secret = request.headers.get(satellite.APP_SECRET_HEADER)
    if not code or not secret:
        raise AppError("unauthenticated", "Identification application requise.", 401)
    return satellite.verify_app_secret(db, code, secret)


def require_app_permission(code: str) -> Callable[..., tuple[Application, set[str]]]:
    """Dependency factory for pure machine-to-machine routes (no user token).

    Authenticates the calling application and requires ``code`` to figure among its
    scopes (``rbac.app_visible_permission_codes``: own-prefix codes + codes attached via
    ``application_permissions`` — no wildcard, by contract). Returns ``(app, scopes)`` so
    the route can reuse the already-computed scope set (e.g. field-level gating) without
    a second query.
    """

    def dependency(
        db: Session = Depends(get_db),
        app: Application = Depends(require_application),
    ) -> tuple[Application, set[str]]:
        visible = rbac.app_visible_permission_codes(db, app)
        if code not in visible:
            raise forbidden(
                "L'application ne dispose pas de la permission requise.",
                required_permission=code,
            )
        return app, visible

    return dependency


def get_ext_member(
    request: Request,
    db: Session = Depends(get_db),
    app: Application = Depends(require_application),
) -> tuple[Member, Application]:
    """Resolve the member behind the Bearer app token, scoped to the calling application.

    401 when the token is missing/invalid/expired/minted for another app or its member no
    longer exists; 403 when the member is disabled.
    """
    token = _extract_bearer_token(request)
    try:
        claims = app_tokens.verify_app_token(token, app.code, settings)
    except app_tokens.AppTokenError as exc:
        raise AppError("unauthenticated", str(exc), 401) from exc

    try:
        member_id = uuid.UUID(claims["sub"])
    except (ValueError, TypeError) as exc:
        raise AppError("unauthenticated", "Jeton applicatif invalide.", 401) from exc

    member = db.get(Member, member_id)
    if member is None:
        raise AppError("unauthenticated", "Jeton applicatif invalide.", 401)
    if member.status == "disabled":
        raise forbidden("Compte désactivé.")
    return member, app
