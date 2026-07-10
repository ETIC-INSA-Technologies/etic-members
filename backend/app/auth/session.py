"""ETIC session tokens — the bearer credential the admin frontend actually carries.

A Google ID token is verified exactly once, at login (api/v1/auth.py). Its one-hour
``exp`` is set by Google and cannot be extended, so it cannot back a "rester connecté"
session. The login endpoint therefore mints one of these instead: an HS256 JWT signed
with ``SESSION_SECRET`` whose lifetime *we* choose — ``SESSION_TOKEN_TTL_SECONDS`` by
default, ``SESSION_REMEMBER_ME_TTL_SECONDS`` when the user ticked the box.

The token restates the Google identity claims that were verified at login, so the
member-resolution path in auth/deps.py (bootstrap relink, auto-enroll) reads them exactly
as it read Google's.

Stateless by design: there is no session table. Disabling a *member* still cuts access on
their very next request (deps.get_current_member re-reads ``status`` and the RBAC groups
from the database every time); revoking one *device* does not, as that needs a stored
token id. Note the corollary for GOOGLE_ALLOWED_HOSTED_DOMAIN: it is enforced at login,
so a session outlives the user's removal from the Workspace domain — disable the member
to cut them off.

``SESSION_SECRET`` is sufficient to forge any member's session. Treat it as such.
"""

from __future__ import annotations

import time

from jose import jwt
from jose.exceptions import JWTError

from app.auth.google import GoogleIdentity, TokenVerificationError, identity_from_claims
from app.core.config import Settings
from app.core.logging import get_logger

logger = get_logger("app.auth.session")

ISSUER = "etic-members"
AUDIENCE = "etic-admin"
ALGORITHM = "HS256"

# Placeholder shipped in .env.example — a real deployment must replace it.
_PLACEHOLDER_SECRETS = {"change-me"}


class SessionSecretUnavailable(RuntimeError):
    """``SESSION_SECRET`` is missing or still the shipped placeholder."""


def _signing_key(settings: Settings) -> str:
    secret = settings.SESSION_SECRET
    if not secret:
        raise SessionSecretUnavailable("SESSION_SECRET is not set.")
    if settings.is_production and secret in _PLACEHOLDER_SECRETS:
        raise SessionSecretUnavailable("SESSION_SECRET is still the example placeholder.")
    return secret


def is_session_token(token: str) -> bool:
    """True when ``token`` claims to be one of ours, so it must be verified as such.

    Reads the *unverified* issuer purely to route the token to the right verifier; the
    signature is what actually decides. Anything that is not a JWT (an opaque Google
    access token, a mock payload) lands here as False.
    """
    try:
        return jwt.get_unverified_claims(token).get("iss") == ISSUER
    except (JWTError, AttributeError, ValueError):
        return False


def mint_session_token(
    identity: GoogleIdentity,
    settings: Settings,
    *,
    remember_me: bool = False,
) -> tuple[str, int]:
    """Issue a session token for an already-verified identity. Returns ``(token, ttl)``."""
    ttl = (
        settings.SESSION_REMEMBER_ME_TTL_SECONDS
        if remember_me
        else settings.SESSION_TOKEN_TTL_SECONDS
    )
    now = int(time.time())
    claims = {
        "iss": ISSUER,
        "aud": AUDIENCE,
        "iat": now,
        "exp": now + ttl,
        "sub": identity.sub,
        "email": identity.email,
        "email_verified": identity.email_verified,
        # Named after the Google claims so identity_from_claims reads both alike.
        "given_name": identity.first_name,
        "family_name": identity.last_name,
        "picture": identity.picture,
    }
    return jwt.encode(claims, _signing_key(settings), algorithm=ALGORITHM), ttl


def verify_session_token(token: str, settings: Settings) -> GoogleIdentity:
    """Verify a token minted by :func:`mint_session_token`.

    Pinning ``algorithms`` to HS256 is what stops an attacker swapping in an ``alg`` we
    did not choose (``none``, or RS256 against a key they supply).
    """
    try:
        key = _signing_key(settings)
    except SessionSecretUnavailable as exc:
        logger.error("Cannot verify session token: %s", exc)
        raise TokenVerificationError("Configuration de session manquante.") from exc

    try:
        claims = jwt.decode(
            token,
            key,
            algorithms=[ALGORITHM],
            audience=AUDIENCE,
            issuer=ISSUER,
            options={
                "require_exp": True,
                "require_iat": True,
                "verify_aud": True,
                "verify_iss": True,
            },
        )
    except JWTError as exc:
        logger.warning("Session token verification failed: %s", exc)
        raise TokenVerificationError("Session invalide ou expirée.") from exc

    if "sub" not in claims:
        raise TokenVerificationError("Session sans identifiant sub.")
    if not claims.get("email_verified", False):
        raise TokenVerificationError("Adresse e-mail non vérifiée.")

    return identity_from_claims(claims)
