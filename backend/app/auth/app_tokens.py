"""Per-application user tokens — what a satellite session carries after the SSO exchange.

Minted once by ``POST /api/ext/v1/sso/token`` when a satellite backend redeems an
authorization code, then presented back on every external-API call and re-validated
through introspection. Mirrors auth/session.py, with two deliberate differences:

- **Issuer** ``etic-members-sso`` (not ``etic-members``): tokens.verify_token routes on
  the unverified ``iss``, so an app token presented to the admin API never reaches the
  session verifier — it falls through to the Google/mock path and fails there. The admin
  auth chain is untouched by SSO.
- **Key** ``INTERNAL_JWT_SECRET`` (not ``SESSION_SECRET``): even a forged ``iss`` cannot
  make one token kind verify as the other, since the signatures never match.

``aud`` is the application's ``code``: a token minted for one satellite is worthless to
another (introspection always pins the audience to the *calling* app). ``sub`` is the
member's internal id — stable, unlike ``google_sub`` which changes on a bootstrap relink.

Same statelessness as sessions: no token table, no per-device revocation. Disabling the
member (or the application) cuts access at the next introspection — that IS the
revocation mechanism, which is why satellites must introspect rather than trust ``exp``.
"""

from __future__ import annotations

import time
import uuid
from typing import Any

from jose import jwt
from jose.exceptions import JWTError

from app.core.config import PLACEHOLDER_SECRETS, Settings
from app.core.logging import get_logger
from app.models import Application, Member

logger = get_logger("app.auth.app_tokens")

ISSUER = "etic-members-sso"
ALGORITHM = "HS256"


class InternalSecretUnavailable(RuntimeError):
    """``INTERNAL_JWT_SECRET`` is missing or still the shipped placeholder."""


class AppTokenError(Exception):
    """The presented app token is invalid, expired or minted for another application."""


def _signing_key(settings: Settings) -> str:
    """La clé de signature, ou une erreur — jamais vide, jamais le placeholder.

    Comme pour ``SESSION_SECRET`` (auth/session.py), le refus du placeholder ne dépend plus
    de ``APP_ENV`` : ``change-me`` est une valeur publique du dépôt. Signer avec elle
    laisserait forger des jetons applicatifs pour n'importe quel satellite.
    """
    secret = settings.INTERNAL_JWT_SECRET
    if not secret:
        raise InternalSecretUnavailable("INTERNAL_JWT_SECRET is not set.")
    if secret.strip().lower() in PLACEHOLDER_SECRETS:
        raise InternalSecretUnavailable("INTERNAL_JWT_SECRET is still the example placeholder.")
    return secret


def mint_app_token(member: Member, app: Application, settings: Settings) -> tuple[str, int]:
    """Issue a user token scoped to ``app``. Returns ``(token, ttl)``."""
    ttl = settings.APP_TOKEN_TTL_SECONDS
    now = int(time.time())
    claims = {
        "iss": ISSUER,
        "aud": app.code,
        "iat": now,
        "exp": now + ttl,
        "sub": str(member.id),
        # Display-convenience claims; the introspection response is the authoritative,
        # up-to-date source (these freeze the values at mint time).
        "email": member.email,
        # OIDC ``name``: the ready-to-display label (person: "Prénom Nom"; functional
        # account: its role; else the e-mail). A satellite that decodes the token to fill
        # its own session gets a correct label without knowing the rule — or an extra call.
        "name": member.display_label,
        "given_name": member.first_name,
        "family_name": member.last_name,
        # Correlation id for audit trails; the token itself is never logged.
        "jti": str(uuid.uuid4()),
    }
    return jwt.encode(claims, _signing_key(settings), algorithm=ALGORITHM), ttl


def verify_app_token(token: str, expected_app_code: str, settings: Settings) -> dict[str, Any]:
    """Verify a token minted by :func:`mint_app_token` for ``expected_app_code``.

    Pinning ``algorithms`` to HS256 stops ``alg`` substitution; pinning ``audience`` to the
    *calling* application's code is what keeps one satellite's tokens worthless to another.
    """
    try:
        key = _signing_key(settings)
    except InternalSecretUnavailable as exc:
        logger.error("Cannot verify app token: %s", exc)
        raise AppTokenError("Configuration SSO manquante.") from exc

    try:
        claims = jwt.decode(
            token,
            key,
            algorithms=[ALGORITHM],
            audience=expected_app_code,
            issuer=ISSUER,
            options={
                "require_exp": True,
                "require_iat": True,
                "verify_aud": True,
                "verify_iss": True,
            },
        )
    except JWTError as exc:
        logger.warning("App token verification failed: %s", exc)
        raise AppTokenError("Jeton applicatif invalide ou expiré.") from exc

    if "sub" not in claims:
        raise AppTokenError("Jeton applicatif sans identifiant sub.")
    return claims
