"""Login endpoints (cahier §9.3).

The admin frontend runs an Authorization Code + PKCE flow in the browser, but Google
requires the confidential ``client_secret`` at the token endpoint even with PKCE — so
the code→token exchange cannot happen in the browser. This router performs that exchange
server-side (the secret never leaves the backend).

Google's ID token stops here: it is verified once and discarded. What goes back to the
frontend is an ETIC session token (app.auth.session), because Google fixes its own tokens
at a one-hour lifetime and "rester connecté" needs thirty days.

Unauthenticated by design: this is the entry point that mints the first token. C'est aussi
ce qui en fait une cible : ``POST /auth/google/token`` est joignable sans compte, s'exécute
dans le threadpool anyio (endpoint synchrone) et y fait un appel HTTP SORTANT bloquant vers
Google. Sans garde, quelques centaines de requêtes par seconde avec un ``code`` bidon
occupent les 40 workers du threadpool — et comme le reste de l'API est synchrone aussi,
c'est l'API ENTIÈRE qui devient indisponible, pas seulement la connexion. Deux mesures :
``RateLimitMiddleware`` (main.py) plafonne les rafales, et ``GOOGLE_TOKEN_TIMEOUT_SECONDS``
borne le temps qu'un worker peut passer à attendre Google.
"""

from __future__ import annotations

import httpx
from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.deps import get_current_member
from app.auth.google import GoogleIdentity, TokenVerificationError, verify_google_id_token
from app.auth.session import (
    DEFAULT_TOKEN_VERSION,
    SessionSecretUnavailable,
    bump_token_version,
    mint_session_token,
)
from app.core.config import settings
from app.core.db import get_db
from app.core.errors import AppError
from app.core.logging import get_logger
from app.models import Member
from app.schemas.auth import (
    GoogleTokenRequest,
    SessionTokenResponse,
    SsoAuthorizeRequest,
    SsoAuthorizeResponse,
)
from app.services import sso as sso_service

logger = get_logger("app.api.auth")

GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"

router = APIRouter(prefix="/auth", tags=["auth"])


def _current_token_version(db: Session, identity: GoogleIdentity) -> int:
    """Version de session à graver dans le jeton qu'on s'apprête à émettre.

    Le membre peut ne pas exister encore : un compte « bootstrap » n'est relié à son
    ``google_sub`` qu'au premier login (deps._try_bootstrap_relink) et l'auto-enroll crée
    la ligne à la première requête authentifiée. Dans les deux cas la ligne naîtra avec
    ``token_version = DEFAULT_TOKEN_VERSION`` : émettre cette valeur est donc cohérent.
    """
    member = db.execute(
        select(Member).where(Member.google_sub == identity.sub)
    ).scalar_one_or_none()
    if member is None and identity.email and identity.email_verified:
        # Compte bootstrap : la ligne existe, avec un google_sub placeholder.
        member = db.execute(
            select(Member).where(Member.email == identity.email)
        ).scalar_one_or_none()
    if member is None:
        return DEFAULT_TOKEN_VERSION
    return member.token_version or DEFAULT_TOKEN_VERSION


@router.post("/google/token", response_model=SessionTokenResponse)
def exchange_google_code(
    body: GoogleTokenRequest, db: Session = Depends(get_db)
) -> SessionTokenResponse:
    """Exchange a Google authorization code (+ PKCE verifier) for an ETIC session token."""
    if settings.AUTH_MODE != "google":
        raise AppError("bad_request", "L'échange OAuth Google est désactivé (mode mock).", 400)
    if not settings.GOOGLE_CLIENT_ID or not settings.GOOGLE_CLIENT_SECRET:
        logger.error("Google OAuth exchange requested but client id/secret are not configured.")
        raise AppError(
            "server_misconfigured",
            "Connexion Google indisponible (configuration serveur).",
            500,
        )

    try:
        resp = httpx.post(
            GOOGLE_TOKEN_URL,
            data={
                "grant_type": "authorization_code",
                "code": body.code,
                "code_verifier": body.code_verifier,
                "redirect_uri": body.redirect_uri,
                "client_id": settings.GOOGLE_CLIENT_ID,
                "client_secret": settings.GOOGLE_CLIENT_SECRET,
            },
            headers={"Accept": "application/json"},
            # Volontairement court : cet appel bloque un worker du threadpool et part d'un
            # endpoint non authentifié (voir le docstring du module).
            timeout=settings.GOOGLE_TOKEN_TIMEOUT_SECONDS,
        )
    except httpx.HTTPError as exc:
        logger.warning("Google token endpoint unreachable: %s", exc)
        raise AppError(
            "upstream_error",
            "Impossible de joindre Google pour finaliser la connexion.",
            502,
        ) from exc

    try:
        data = resp.json()
    except ValueError as exc:
        logger.warning("Google token endpoint returned non-JSON (status %s).", resp.status_code)
        raise AppError(
            "oauth_exchange_failed",
            "Réponse inattendue de Google lors de la connexion.",
            502,
        ) from exc

    if resp.status_code != 200 or not data.get("id_token"):
        # Log Google's diagnostic; surface a safe message to the client.
        logger.warning(
            "Google code exchange failed (status %s): %s",
            resp.status_code,
            data.get("error_description") or data.get("error") or "unknown error",
        )
        raise AppError(
            "oauth_exchange_failed",
            "Échec de l'échange du code d'autorisation Google.",
            400,
        )

    # Verify here, once, everything auth/deps.py used to re-verify on every request:
    # signature, issuer, audience, expiry, verified email, allowed hosted domain.
    try:
        identity = verify_google_id_token(data["id_token"], settings)
    except TokenVerificationError as exc:
        logger.warning("Google returned an ID token we refuse: %s", exc.message)
        raise AppError("oauth_exchange_failed", exc.message, 400) from exc

    try:
        access_token, expires_in = mint_session_token(
            identity,
            settings,
            remember_me=body.remember_me,
            token_version=_current_token_version(db, identity),
        )
    except SessionSecretUnavailable as exc:
        logger.error("Cannot mint a session token: %s", exc)
        raise AppError(
            "server_misconfigured",
            "Connexion indisponible (configuration serveur).",
            500,
        ) from exc

    logger.info("Session minted for sub %s (remember_me=%s)", identity.sub, body.remember_me)
    return SessionTokenResponse(access_token=access_token, expires_in=expires_in)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> Response:
    """Déconnexion côté SERVEUR : invalide tous les jetons de session du membre appelant.

    Jusqu'ici ``logout()`` était purement côté client (vidage du localStorage) : le jeton
    restait valide jusqu'à son ``exp``, soit trente jours avec « rester connecté ». Un jeton
    récupéré entre-temps (XSS, poste partagé, sauvegarde de navigateur) restait exploitable.

    Incrémenter ``token_version`` invalide TOUS les jetons de ce membre — donc aussi ses
    autres appareils. C'est assumé : sans identifiant de jeton stocké, la granularité est
    le membre. « Se déconnecter » veut dire « plus aucun de mes jetons actuels n'est valide ».

    Idempotent du point de vue de l'appelant (204 même si le jeton est déjà le dernier), et
    volontairement sans corps : le client vide son stockage local dans tous les cas.
    """
    bump_token_version(db, current)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/sso/authorize", response_model=SsoAuthorizeResponse)
def sso_authorize(
    body: SsoAuthorizeRequest,
    request: Request,
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> SsoAuthorizeResponse:
    """Mint a one-time SSO code for the connected member towards a satellite application.

    Called by the admin frontend's ``/authorize`` page (session required, no permission —
    being an active member IS the requirement; the satellite decides what the member may
    do from the permissions it gets at introspection). The satellite backend then redeems
    the code at ``POST /api/ext/v1/sso/token``.
    """
    app, redirect_url = sso_service.issue_authorization_code(
        db,
        current,
        app_code=body.app_code,
        redirect_uri=body.redirect_uri,
        state=body.state,
        request=request,
    )
    return SsoAuthorizeResponse(redirect_url=redirect_url, app_name=app.name)
