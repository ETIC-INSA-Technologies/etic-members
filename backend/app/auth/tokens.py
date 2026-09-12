"""Bearer-token dispatch: decide which verifier owns an incoming token.

Three kinds of bearer token reach the API, and each has exactly one verifier:

- an **ETIC session token** (auth/session.py) — what the admin frontend carries after
  login, and the only one whose lifetime we control;
- a **Google ID token** (auth/google.py) — accepted so a satellite or a script can still
  present one directly;
- a **mock token** (auth/google.py, dev/tests only).

Session tokens are checked first: a token that names itself ``iss: etic-members`` is
never handed to another verifier, and its signature then has to hold up.
"""

from __future__ import annotations

from jose import jwt
from jose.exceptions import JWTError

from app.auth.google import (
    GoogleIdentity,
    decode_mock_payload,
    verify_google_id_token,
    verify_mock_token,
)
from app.auth.session import is_session_token, verify_session_token
from app.core.config import Settings


def verify_token(token: str, settings: Settings) -> GoogleIdentity:
    """Return the verified identity behind ``token``, or raise ``TokenVerificationError``."""
    if is_session_token(token):
        return verify_session_token(token, settings)
    if settings.mock_auth_enabled:
        return verify_mock_token(token, settings)
    return verify_google_id_token(token, settings)


def token_expiry(token: str, settings: Settings) -> int | None:
    """The ``exp`` (unix seconds) of an ALREADY VERIFIED bearer token, or None if it has none.

    Reads the claims without re-verifying: callers use it after ``verify_token`` succeeded,
    to align a derived artefact (the SSO cookie's ``Max-Age``) on the token's own lifetime.
    Never use it to decide validity.
    """
    try:
        claims = jwt.get_unverified_claims(token)
    except (JWTError, AttributeError, ValueError):
        claims = None
    if claims is None and settings.mock_auth_enabled:
        try:
            claims = decode_mock_payload(token)
        except Exception:  # noqa: BLE001 — not a mock token either: no expiry known
            claims = None
    if not isinstance(claims, dict):
        return None
    exp = claims.get("exp")
    try:
        return int(float(exp)) if exp is not None else None
    except (TypeError, ValueError):
        return None
