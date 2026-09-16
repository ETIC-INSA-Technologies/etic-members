"""Satellite application authentication (cahier §16.1.1).

A shared application secret sent as headers on backend-to-backend calls, checked against
``applications.secret_hash`` (SHA-256). Revocation = ``is_active`` set to false.

Headers:
    X-Application-Code:   the application's stable ``code``
    X-Application-Secret: the shared secret (plaintext over TLS)

Rotation with overlap: after ``services/applications.rotate_secret`` the previous secret
keeps authenticating until ``previous_secret_expires_at`` (APPLICATION_SECRET_OVERLAP_SECONDS),
so a satellite can be redeployed without a window where every call fails. Each use of the
previous secret is audited (``application.previous_secret_used``, at most one row per hour
per application and per worker process) so an admin can tell whether the satellite has
actually switched over.
"""

from __future__ import annotations

import hashlib
import hmac
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import clock
from app.core.errors import AppError, application_revoked
from app.models import Application
from app.services import audit

APP_CODE_HEADER = "X-Application-Code"
APP_SECRET_HEADER = "X-Application-Secret"

# One audit row per hour and per application while the previous secret is still in use:
# enough to see that the switch-over has not happened, without one row per API call.
# Throttled in memory (``audit.record_throttled``), not ``record_deduped``: the latter reads
# ``logs`` on every satellite call for the whole overlap window (24 h) — on the hottest
# paths (introspection, authz). Per process: with several workers, at worst one row per
# worker per hour, which is still the signal the admin needs.
PREVIOUS_SECRET_AUDIT_WINDOW = timedelta(hours=1)


def hash_secret(secret: str) -> str:
    """Return the SHA-256 hex digest used to store/compare application secrets."""
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


def _previous_secret_matches(app: Application, presented_hash: str) -> bool:
    """The previous secret, if still inside its overlap window, in constant time."""
    if not app.previous_secret_hash or app.previous_secret_expires_at is None:
        return False
    if clock.as_utc(app.previous_secret_expires_at) <= clock.now():
        return False
    return hmac.compare_digest(app.previous_secret_hash, presented_hash)


def _audit_previous_secret_use(db: Session, app: Application) -> None:
    """``application.previous_secret_used``, throttled in memory: no read of ``logs`` on
    the request path."""
    audit.record_throttled(
        db,
        throttle_key=("application.previous_secret_used", app.id),
        window=PREVIOUS_SECRET_AUDIT_WINDOW,
        actor_member_id=None,
        action="application.previous_secret_used",
        resource_type="application",
        resource_id=app.id,
        application_id=app.id,
        new_value={"previous_secret_expires_at": app.previous_secret_expires_at.isoformat()},
    )


def verify_app_secret(db: Session, code: str, secret: str) -> Application:
    """Return the matching active application or raise the appropriate AppError.

    The secret is checked BEFORE the application's state, and an unknown code is refused
    with the very same 401 as a wrong secret: the endpoint must not tell an outsider which
    codes exist, nor which of them are revoked. « Application révoquée. » (403) is only
    ever said to a caller who holds a valid secret — the satellite itself.
    """
    presented_hash = hash_secret(secret)
    app = db.execute(select(Application).where(Application.code == code)).scalar_one_or_none()
    if app is None:
        raise AppError("unauthenticated", "Identifiants d'application invalides.", 401)

    # Current secret first, then the previous one: a satellite already switched over never
    # pays the second comparison, and the audit only fires for the old secret.
    current_ok = bool(app.secret_hash) and hmac.compare_digest(app.secret_hash, presented_hash)
    if not current_ok:
        if not _previous_secret_matches(app, presented_hash):
            raise AppError("unauthenticated", "Identifiants d'application invalides.", 401)
        _audit_previous_secret_use(db, app)
    if not app.is_active:
        raise application_revoked()
    return app
