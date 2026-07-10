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

from app.auth.google import GoogleIdentity, verify_google_id_token, verify_mock_token
from app.auth.session import is_session_token, verify_session_token
from app.core.config import Settings


def verify_token(token: str, settings: Settings) -> GoogleIdentity:
    """Return the verified identity behind ``token``, or raise ``TokenVerificationError``."""
    if is_session_token(token):
        return verify_session_token(token, settings)
    if settings.mock_auth_enabled:
        return verify_mock_token(token, settings)
    return verify_google_id_token(token, settings)
