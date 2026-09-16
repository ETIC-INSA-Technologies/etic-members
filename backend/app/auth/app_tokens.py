"""Per-application user tokens — what a satellite session carries after the SSO exchange.

Minted by ``POST /api/ext/v1/sso/token`` when a satellite backend redeems an authorization
code (and again at every refresh), then presented back on every external-API call and
re-validated through ``POST /api/ext/v1/sso/introspect`` (docs/etic-members-external/
AUTHENTICATION.md). Mirrors auth/session.py, with two deliberate differences:

- **Issuer** ``etic-members-sso`` (not ``etic-members``): tokens.verify_token routes on
  the unverified ``iss``, so an app token presented to the admin API never reaches the
  session verifier — it falls through to the Google/mock path and fails there. The admin
  auth chain is untouched by SSO.
- **Key** ``INTERNAL_JWT_SECRET`` (not ``SESSION_SECRET``): even a forged ``iss`` cannot
  make one token kind verify as the other, since the signatures never match.

``aud`` is the application's ``code``: a token minted for one satellite is worthless to
another (introspection always pins the audience to the *calling* app). ``sub`` is the
member's internal id — stable, unlike ``google_sub`` which changes on a bootstrap relink.

Same statelessness as sessions: no access-token table, no per-device revocation. Disabling
the member (or the application) cuts access at the next introspection — that IS the
revocation mechanism, which is why satellites must introspect rather than trust ``exp``.
Logging out of ETIC Members does too: like a session token, an app token carries ``tv``,
the member's ``token_version`` at mint time, and introspection refuses it once a logout
has bumped the column (auth/session.py, ``bump_token_version``).
The *duration* of a satellite session is carried separately, by an opaque, stateful
refresh token (models/sso_refresh_token.py, services/sso.py): it renews this JWT
server-to-server, and is what a logout or a disablement cuts.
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


def internal_signing_key(settings: Settings) -> str:
    """Public accessor for the validated ``INTERNAL_JWT_SECRET`` (never empty, never the
    placeholder). Used by services/sso.py to derive rotated refresh tokens."""
    return _signing_key(settings)


def mint_app_token(
    member: Member,
    app: Application,
    settings: Settings,
    *,
    token_version: int,
    issued_at: int | None = None,
    jti: str | None = None,
) -> tuple[str, int]:
    """Issue a user token scoped to ``app``. Returns ``(token, ttl)``.

    ``token_version`` becomes the ``tv`` claim checked at introspection. It is passed
    explicitly rather than read from ``member``: callers take it from the refresh-token row
    they just wrote, the same row that pins ``issued_at`` / ``jti``.

    ``issued_at`` / ``jti`` are normally generated here. The refresh flow pins both to the
    refresh-token row it rotates to, so that re-presenting a just-consumed refresh token
    inside the grace window (services/sso.py) yields a byte-identical access token — the
    two parallel requests of one browser tab end up with the same session, not two.
    """
    ttl = settings.APP_TOKEN_TTL_SECONDS
    now = int(time.time()) if issued_at is None else issued_at
    claims = {
        "iss": ISSUER,
        "aud": app.code,
        "iat": now,
        "exp": now + ttl,
        "sub": str(member.id),
        # Session generation: a logout bumps ``members.token_version`` and introspection
        # then answers ``active: false`` (services/sso.py).
        "tv": token_version,
        # The ONE display-convenience claim, OIDC ``name``: the ready-to-display label
        # (person: "Prénom Nom"; functional account: its role; else the e-mail). A satellite
        # that decodes the token to fill its own session gets a correct label without knowing
        # the rule. No e-mail, first or last name here: a JWT is only base64, and this one
        # transits through the satellite's own session store and logs — identities come from
        # the ``/sso/token`` response and from introspection, which is also always current
        # (a claim freezes the value at mint time).
        "name": member.display_label,
        # Correlation id for audit trails; the token itself is never logged.
        "jti": jti or str(uuid.uuid4()),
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
        # Debug, not warning: an expired or stale token is routine for a satellite, and the
        # introspection already leaves a (deduplicated) ``sso.introspection_failed`` row.
        logger.debug("App token verification failed: %s", exc)
        raise AppTokenError("Jeton applicatif invalide ou expiré.") from exc

    if "sub" not in claims:
        raise AppTokenError("Jeton applicatif sans identifiant sub.")
    return claims
