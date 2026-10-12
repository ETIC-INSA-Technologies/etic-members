"""ETIC session tokens — the bearer credential the admin frontend actually carries.

A Google ID token is verified exactly once, at login (api/v1/auth.py). Its one-hour
``exp`` is set by Google and cannot be extended, so it cannot back a "rester connecté"
session. The login endpoint therefore mints one of these instead: an HS256 JWT signed
with ``SESSION_SECRET`` whose lifetime *we* choose — ``SESSION_TOKEN_TTL_SECONDS`` by
default, ``SESSION_REMEMBER_ME_TTL_SECONDS`` when the user ticked the box.

The token restates the Google identity claims that were verified at login, so the
member-resolution path in auth/deps.py (bootstrap relink, auto-enroll) reads them exactly
as it read Google's.

Presque stateless : il n'y a pas de table de sessions, mais UN entier en base —
``members.token_version``, repris dans le jeton sous la claim ``tv`` et comparé à chaque
requête (voir :func:`check_token_version`). C'est le mécanisme de révocation :

- **Avant**, un jeton volé restait valide jusqu'à son ``exp`` — trente jours si « rester
  connecté » était coché — et ``logout()`` était purement côté client (vidage du
  localStorage, aucun appel serveur). Le seul remède était de rotater ``SESSION_SECRET``,
  ce qui déconnectait *tout le monde*.
- **Maintenant**, incrémenter ``token_version`` (:func:`bump_token_version`) invalide
  instantanément TOUS les jetons de CE membre, et de lui seul. C'est ce que font
  ``POST /api/v1/auth/logout`` et la désactivation/suppression d'un membre.

Le coût est nul (la ligne du membre est déjà lue à chaque requête par
``deps.get_current_member``) et la granularité est le membre, pas l'appareil : révoquer un
seul appareil demanderait un identifiant de jeton stocké. Un jeton sans claim ``tv``
(émis avant cette évolution) est traité comme ``tv = 1``, la valeur par défaut de la
colonne : le déploiement ne déconnecte personne.

Disabling a *member* also cuts access on their very next request (deps.get_current_member
re-reads ``status`` and the RBAC groups from the database every time). Note the corollary
for GOOGLE_ALLOWED_HOSTED_DOMAIN: it is enforced at login, so a session outlives the
user's removal from the Workspace domain — disable the member to cut them off.

``SESSION_SECRET`` is sufficient to forge any member's session. Treat it as such.
"""

from __future__ import annotations

import time
from typing import Any

import jwt
from sqlalchemy.orm import Session

from app.auth.google import GoogleIdentity, TokenVerificationError, identity_from_claims
from app.core.config import PLACEHOLDER_SECRETS, Settings
from app.core.logging import get_logger
from app.models import Member

logger = get_logger("app.auth.session")

ISSUER = "etic-members"
AUDIENCE = "etic-admin"
ALGORITHM = "HS256"

# Version de jeton d'un membre dont la colonne n'a jamais été incrémentée, et valeur
# supposée d'un jeton émis avant l'introduction de la claim ``tv``.
DEFAULT_TOKEN_VERSION = 1


class SessionSecretUnavailable(RuntimeError):
    """``SESSION_SECRET`` is missing or still the shipped placeholder."""


def _signing_key(settings: Settings) -> str:
    """La clé de signature, ou une erreur — jamais une chaîne vide, jamais le placeholder.

    Le refus du placeholder ne regarde PLUS ``APP_ENV`` : ``change-me`` est publié dans le
    dépôt (.env.example), donc signer avec lui revient à laisser n'importe qui forger la
    session du superadmin, quel que soit l'environnement déclaré. La garde de démarrage
    (``core.config.check_startup_configuration``) empêche déjà ce cas d'arriver jusqu'ici ;
    ceci en est la défense en profondeur, pour le cas où le secret serait vidé à chaud.
    """
    secret = settings.SESSION_SECRET
    if not secret:
        raise SessionSecretUnavailable("SESSION_SECRET is not set.")
    if secret.strip().lower() in PLACEHOLDER_SECRETS:
        raise SessionSecretUnavailable("SESSION_SECRET is still the example placeholder.")
    return secret


def is_session_token(token: str) -> bool:
    """True when ``token`` claims to be one of ours, so it must be verified as such.

    Reads the *unverified* issuer purely to route the token to the right verifier; the
    signature is what actually decides. Anything that is not a JWT (an opaque Google
    access token, a mock payload) lands here as False.
    """
    try:
        claims = jwt.decode(token, options={"verify_signature": False})
    except (jwt.PyJWTError, AttributeError, ValueError):
        return False
    return claims.get("iss") == ISSUER


def mint_session_token(
    identity: GoogleIdentity,
    settings: Settings,
    *,
    remember_me: bool = False,
    token_version: int = DEFAULT_TOKEN_VERSION,
) -> tuple[str, int]:
    """Issue a session token for an already-verified identity. Returns ``(token, ttl)``.

    ``token_version`` est la valeur *courante* de ``members.token_version`` pour ce membre
    (``DEFAULT_TOKEN_VERSION`` s'il n'existe pas encore : auto-enroll / relink bootstrap
    créeront la ligne avec cette même valeur par défaut). Un jeton émis avant un
    :func:`bump_token_version` porte l'ancienne version et sera refusé.
    """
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
        # Génération de session : comparée à members.token_version à chaque requête.
        "tv": token_version,
    }
    return jwt.encode(claims, _signing_key(settings), algorithm=ALGORITHM), ttl


def _decode_session_claims(token: str, settings: Settings) -> dict[str, Any]:
    """Décode et VÉRIFIE un jeton de session ; retourne ses claims.

    Pinning ``algorithms`` to HS256 is what stops an attacker swapping in an ``alg`` we
    did not choose (``none``, or RS256 against a key they supply).
    """
    try:
        key = _signing_key(settings)
    except SessionSecretUnavailable as exc:
        logger.error("Cannot verify session token: %s", exc)
        raise TokenVerificationError("Configuration de session manquante.") from exc

    try:
        return jwt.decode(
            token,
            key,
            algorithms=[ALGORITHM],
            audience=AUDIENCE,
            issuer=ISSUER,
            # PyJWT vérifie déjà signature, exp, iat, aud et iss dès qu'ils sont demandés ;
            # ``require`` refuse en plus un jeton qui omettrait exp ou iat.
            options={"require": ["exp", "iat", "aud", "iss"]},
        )
    except jwt.PyJWTError as exc:
        # Debug : une session expirée est l'ordinaire (cookie SSO présenté à /sso/authorize,
        # onglet admin resté ouvert), l'appelant reçoit déjà un 401 explicite.
        logger.debug("Session token verification failed: %s", exc)
        raise TokenVerificationError("Session invalide ou expirée.") from exc


def verify_session_token(token: str, settings: Settings) -> GoogleIdentity:
    """Verify a token minted by :func:`mint_session_token` and return its identity.

    Ne vérifie PAS ``tv`` : la version attendue vit en base, et ce module ne connaît pas
    le membre. C'est ``deps.get_current_member`` qui, une fois le membre résolu, appelle
    :func:`check_token_version` avec le même jeton.
    """
    claims = _decode_session_claims(token, settings)

    if "sub" not in claims:
        raise TokenVerificationError("Session sans identifiant sub.")
    if not claims.get("email_verified", False):
        raise TokenVerificationError("Adresse e-mail non vérifiée.")

    return identity_from_claims(claims)


def check_token_version(token: str, expected_version: int, settings: Settings) -> None:
    """Refuse un jeton de session émis avant le dernier bump de ``token_version``.

    Appelée à CHAQUE requête authentifiée, après résolution du membre (deps.py). Un jeton
    qui n'est pas un jeton de session (jeton Google direct, jeton mock) n'a pas de claim
    ``tv`` à comparer : il n'entre pas dans ce mécanisme et passe.

    La signature est re-vérifiée ici (un HMAC, quelques microsecondes) plutôt que de faire
    circuler des claims non vérifiées : la fonction ne doit jamais pouvoir décider à partir
    d'un ``tv`` fourni par l'attaquant.
    """
    if not is_session_token(token):
        return
    claims = _decode_session_claims(token, settings)
    presented = claims.get("tv", DEFAULT_TOKEN_VERSION)
    if not isinstance(presented, int) or presented != expected_version:
        logger.info("Session token refused: revoked generation (tv=%r)", presented)
        raise TokenVerificationError("Session révoquée, reconnectez-vous.")


def bump_token_version(db: Session, member: Member) -> int:
    """Invalide toutes les sessions de ``member``, et de lui seul. Retourne la nouvelle version.

    À appeler sur toute rupture de confiance concernant CE membre : déconnexion explicite
    (``POST /api/v1/auth/logout``), désactivation, suppression, ou compromission suspectée.
    Ne commite pas : l'appelant décide de la transaction.
    """
    current = member.token_version or DEFAULT_TOKEN_VERSION
    member.token_version = current + 1
    db.flush()
    logger.info(
        "Sessions revoked for member %s (token_version=%d)", member.id, member.token_version
    )
    return member.token_version
