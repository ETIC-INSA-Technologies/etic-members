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

from collections.abc import Callable

from fastapi import Depends, Request
from sqlalchemy.orm import Session

from app.auth import satellite
from app.auth.deps import _extract_bearer_token
from app.core.db import get_db
from app.core.errors import AppError, forbidden, member_disabled
from app.models import Application, Member
from app.services import rbac
from app.services import sso as sso_service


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

    Same resolver as introspection (``sso.resolve_app_token``), so a token that introspects
    ``active: false`` opens nothing here either: 403 when the member is disabled; 401 for
    every other refusal — token missing, invalid, expired or minted for another app, member
    gone, SSO disabled on the app, session ended by a logout (``tv``). A missing signing
    key is the named 500.
    """
    token = _extract_bearer_token(request)
    try:
        member, _claims = sso_service.resolve_app_token(db, app, token)
    except sso_service.AppTokenRejected as exc:
        if exc.reason == "member_disabled":
            raise member_disabled() from exc
        raise AppError("unauthenticated", "Jeton applicatif invalide.", 401) from exc
    return member, app
