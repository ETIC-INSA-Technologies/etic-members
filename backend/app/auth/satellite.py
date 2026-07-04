"""Satellite application authentication (cahier §16.1.1).

Foundation mechanism: a shared application secret sent as headers on backend-to-backend
calls, checked against ``applications.secret_hash`` (SHA-256). Revocation = ``is_active``
set to false. Agent C extends this (e.g. signed JWTs / mTLS).

Headers (foundation contract):
    X-Application-Code:   the application's stable ``code``
    X-Application-Secret: the shared secret (plaintext over TLS)
"""

from __future__ import annotations

import hashlib
import hmac

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.models import Application

APP_CODE_HEADER = "X-Application-Code"
APP_SECRET_HEADER = "X-Application-Secret"


def hash_secret(secret: str) -> str:
    """Return the SHA-256 hex digest used to store/compare application secrets."""
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


def verify_app_secret(db: Session, code: str, secret: str) -> Application:
    """Return the matching active application or raise the appropriate AppError.

    Unknown code -> 401. Inactive/revoked app -> 403. Bad secret -> 401.
    """
    app = db.execute(select(Application).where(Application.code == code)).scalar_one_or_none()
    if app is None:
        raise AppError("unauthenticated", "Application inconnue.", 401)
    if not app.is_active:
        raise AppError("forbidden", "Application révoquée.", 403)
    if not app.secret_hash or not hmac.compare_digest(app.secret_hash, hash_secret(secret)):
        raise AppError("unauthenticated", "Secret application invalide.", 401)
    return app
