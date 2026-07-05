"""Google OpenID Connect ID-token verification (cahier §9.3, §18.1).

Two paths:
- **google** (production): fetch Google's JWKS, verify RS256 signature, ``iss``, ``aud``
  (== GOOGLE_CLIENT_ID), ``exp``, ``iat``, and ``email_verified``. Optional hosted-domain check.
- **mock** (dev/tests only, never in production): accept a bearer token that is a
  base64- or plain-JSON payload carrying at least ``sub`` (and usually ``email``).

Both return a normalised :class:`GoogleIdentity`. Any failure raises
:class:`TokenVerificationError`, which the deps layer turns into a 401 envelope.
"""

from __future__ import annotations

import base64
import binascii
import json
import time
from dataclasses import dataclass

import httpx
from jose import jwt
from jose.exceptions import JWTError

from app.core.config import Settings
from app.core.logging import get_logger

logger = get_logger("app.auth.google")

GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs"
GOOGLE_ISSUERS = {"https://accounts.google.com", "accounts.google.com"}
_JWKS_TTL_SECONDS = 3600


class TokenVerificationError(Exception):
    """Raised for any token that must be refused. ``message`` is safe to surface."""

    def __init__(self, message: str = "Token invalide.") -> None:
        super().__init__(message)
        self.message = message


@dataclass(frozen=True)
class GoogleIdentity:
    sub: str
    email: str | None
    email_verified: bool
    first_name: str | None = None
    last_name: str | None = None
    picture: str | None = None


# --- JWKS cache --------------------------------------------------------------
_jwks_cache: dict[str, object] = {"keys": None, "fetched_at": 0.0}


def _get_jwks() -> list[dict]:
    now = time.time()
    if _jwks_cache["keys"] is None or now - float(_jwks_cache["fetched_at"]) > _JWKS_TTL_SECONDS:
        resp = httpx.get(GOOGLE_CERTS_URL, timeout=5.0)
        resp.raise_for_status()
        _jwks_cache["keys"] = resp.json().get("keys", [])
        _jwks_cache["fetched_at"] = now
    return _jwks_cache["keys"]  # type: ignore[return-value]


def _identity_from_claims(claims: dict) -> GoogleIdentity:
    return GoogleIdentity(
        sub=claims["sub"],
        email=claims.get("email"),
        email_verified=bool(claims.get("email_verified", False)),
        first_name=claims.get("given_name"),
        last_name=claims.get("family_name"),
        picture=claims.get("picture"),
    )


# --- Real Google verification ------------------------------------------------
def verify_google_id_token(token: str, settings: Settings) -> GoogleIdentity:
    if not settings.GOOGLE_CLIENT_ID:
        raise TokenVerificationError("Configuration OAuth manquante.")

    try:
        header = jwt.get_unverified_header(token)
    except JWTError as exc:
        # Opaque access tokens (not JWTs) land here -> ambiguous/unexpected token type.
        logger.warning("Rejected non-JWT / malformed token: %s", exc)
        raise TokenVerificationError("Type de token inattendu.") from exc

    kid = header.get("kid")
    key = next((k for k in _get_jwks() if k.get("kid") == kid), None)
    if key is None:
        raise TokenVerificationError("Clé de signature inconnue.")

    try:
        claims = jwt.decode(
            token,
            key,
            algorithms=["RS256"],
            audience=settings.GOOGLE_CLIENT_ID,
            options={
                "require_exp": True,
                "require_iat": True,
                "verify_aud": True,
                "verify_iss": False,  # multiple valid issuers; checked manually below
                # Google ID tokens carry an at_hash (binds the id_token to an access
                # token). We only consume the id_token, so we don't hold the access
                # token to compare — disable the check instead of letting python-jose
                # reject the token ("No access_token provided to compare against at_hash").
                "verify_at_hash": False,
            },
        )
    except JWTError as exc:
        logger.warning("Google token verification failed: %s", exc)
        raise TokenVerificationError("Token invalide ou expiré.") from exc

    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise TokenVerificationError("Émetteur de token invalide.")
    if "sub" not in claims:
        raise TokenVerificationError("Token sans identifiant sub.")
    if not claims.get("email_verified", False):
        raise TokenVerificationError("Adresse e-mail non vérifiée.")

    hd = settings.GOOGLE_ALLOWED_HOSTED_DOMAIN
    if hd and claims.get("hd") != hd:
        raise TokenVerificationError("Domaine Google non autorisé.")

    return _identity_from_claims(claims)


# --- Dev / test mock ---------------------------------------------------------
def _decode_mock_payload(token: str) -> dict:
    """Accept either raw JSON or base64(JSON)."""
    for decoder in (lambda t: t, _b64decode):
        try:
            raw = decoder(token)
            data = json.loads(raw)
            if isinstance(data, dict):
                return data
        except (ValueError, json.JSONDecodeError, binascii.Error):
            continue
    raise TokenVerificationError("Token mock illisible.")


def _b64decode(token: str) -> str:
    padded = token + "=" * (-len(token) % 4)
    return base64.urlsafe_b64decode(padded).decode("utf-8")


def verify_mock_token(token: str, settings: Settings) -> GoogleIdentity:
    if settings.is_production:
        # Defence in depth: never accept mock tokens in production.
        raise TokenVerificationError("Mode mock désactivé.")

    claims = _decode_mock_payload(token)
    if "sub" not in claims:
        raise TokenVerificationError("Token mock sans sub.")

    exp = claims.get("exp")
    if exp is not None and float(exp) < time.time():
        raise TokenVerificationError("Token expiré.")

    # Mock defaults email_verified to True unless explicitly false.
    claims.setdefault("email_verified", True)
    if not claims.get("email_verified"):
        raise TokenVerificationError("Adresse e-mail non vérifiée.")

    return _identity_from_claims(claims)


def verify_token(token: str, settings: Settings) -> GoogleIdentity:
    """Dispatch to the real or mock verifier based on ``AUTH_MODE`` / environment."""
    if settings.mock_auth_enabled:
        return verify_mock_token(token, settings)
    return verify_google_id_token(token, settings)
