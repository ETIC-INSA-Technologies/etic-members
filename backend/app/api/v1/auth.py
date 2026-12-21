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

import time
import uuid
from typing import Literal
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, Query, Request, Response, status
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.deps import (
    _extract_bearer_token,
    _try_bootstrap_relink,
    get_current_member,
    resolve_member_from_token,
    touch_last_login,
)
from app.auth.google import GoogleIdentity, TokenVerificationError, verify_google_id_token
from app.auth.session import (
    DEFAULT_TOKEN_VERSION,
    SessionSecretUnavailable,
    bump_token_version,
    check_token_version,
    mint_session_token,
)
from app.auth.sso_cookie import (
    clear_all_sso_cookies,
    clear_sso_cookie,
    read_sso_cookies,
    set_sso_cookie,
)
from app.auth.tokens import token_expiry, verify_token
from app.core.config import settings
from app.core.db import get_db
from app.core.errors import AppError
from app.core.logging import get_logger
from app.models import Member
from app.schemas.auth import GoogleTokenRequest, SessionTokenResponse, SsoAccount
from app.schemas.ext import PKCE_PATTERN
from app.services import members as members_service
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
    body: GoogleTokenRequest, response: Response, db: Session = Depends(get_db)
) -> SessionTokenResponse:
    """Exchange a Google authorization code (+ PKCE verifier) for an ETIC session token.

    The same token is also set as the path-restricted SSO cookie (auth/sso_cookie.py), so
    that a later browser navigation to ``GET /auth/sso/authorize`` can find the session
    without the SPA. The SPA must send this call with ``credentials: "include"``.
    """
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
    set_sso_cookie(response, access_token, expires_in, sub=identity.sub)
    return SessionTokenResponse(access_token=access_token, expires_in=expires_in)


def _session_is_current(token: str, member: Member) -> bool:
    try:
        check_token_version(token, member.token_version, settings)
    except TokenVerificationError:
        return False
    return True


def _revoke_sessions_of(db: Session, token: str) -> GoogleIdentity:
    """Revoke every session of the member behind ``token``, which must be authentic
    (``TokenVerificationError`` otherwise) but may be revoked already: nothing to do then."""
    identity = verify_token(token, settings)
    # The member as stored, without auto-enrolment nor ``last_login_at`` (logging out must not
    # create nor touch one) — but with the bootstrap relink: a token any other request would
    # resolve through it must be revocable too.
    member = db.execute(
        select(Member).where(Member.google_sub == identity.sub)
    ).scalar_one_or_none() or _try_bootstrap_relink(db, identity)
    if member is not None and member.status != "disabled" and _session_is_current(token, member):
        bump_token_version(db, member)
    return identity


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(request: Request, db: Session = Depends(get_db)) -> Response:
    """Déconnexion côté SERVEUR : invalide tous les jetons de session du membre appelant.

    Jusqu'ici ``logout()`` était purement côté client (vidage du localStorage) : le jeton
    restait valide jusqu'à son ``exp``, soit trente jours avec « rester connecté ». Un jeton
    récupéré entre-temps (XSS, poste partagé, sauvegarde de navigateur) restait exploitable.

    Incrémenter ``token_version`` invalide TOUS les jetons de ce membre — donc aussi ses
    autres appareils. C'est assumé : sans identifiant de jeton stocké, la granularité est
    le membre. « Se déconnecter » veut dire « plus aucun de mes jetons actuels n'est valide ».

    Idempotent du point de vue de l'appelant (204 même si le jeton est déjà le dernier), et
    volontairement sans corps : le client vide son stockage local dans tous les cas.

    Une session déjà révoquée, ou celle d'un membre désactivé, se déconnecte aussi : rien à
    révoquer (``token_version`` n'est incrémenté que pour une session valide — un jeton révoqué
    ne doit pas pouvoir déconnecter les autres appareils de son membre), mais le cookie SSO est
    effacé, sinon il survivait à la déconnexion. Le jeton doit tout de même être authentique
    (signature, expiration) : un site tiers ne pose pas d'en-tête ``Authorization`` et ne peut
    donc pas déconnecter quelqu'un à son insu.

    Seul le compte du jeton est déconnecté : un autre compte ouvert dans le même navigateur
    garde sa session et son cookie SSO (tous d'un coup : ``POST /auth/sso/logout``).
    """
    try:
        identity = _revoke_sessions_of(db, _extract_bearer_token(request))
    except TokenVerificationError as exc:
        raise AppError("unauthenticated", exc.message, 401) from exc
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    clear_sso_cookie(response, sub=identity.sub)
    return response


@router.post("/sso/logout", status_code=status.HTTP_204_NO_CONTENT)
def sso_logout_all(request: Request, db: Session = Depends(get_db)) -> Response:
    """Déconnecte **tous** les comptes de ce navigateur, avec la portée de ``POST /auth/logout``
    pour chacun (toutes les sessions du membre).

    Les comptes sont ceux des cookies SSO — sous ``/auth/sso``, seul chemin où le navigateur les
    envoie : le SPA peut avoir perdu le jeton d'un compte dont le cookie, lui, vaut encore.

    Le Bearer d'un de ces comptes reste exigé, comme pour ``/auth/logout`` : avec les seuls
    cookies, une page d'un autre sous-domaine (même site, donc cookies joints) pourrait
    déconnecter quelqu'un à son insu. Son compte est déconnecté aussi.
    """
    try:
        _revoke_sessions_of(db, _extract_bearer_token(request))
    except TokenVerificationError as exc:
        raise AppError("unauthenticated", exc.message, 401) from exc
    for token in read_sso_cookies(request):
        try:
            _revoke_sessions_of(db, token)
        except TokenVerificationError:
            continue  # session expirée : rien à révoquer, son cookie part avec les autres
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    clear_all_sso_cookies(request, response)
    return response


@router.post("/sso/session", status_code=status.HTTP_204_NO_CONTENT)
def sso_session(
    request: Request,
    current: Member = Depends(get_current_member),
) -> Response:
    """Set the SSO cookie from the Bearer session the SPA already holds.

    The cookie is normally posted by the login exchange; this endpoint (re)establishes it
    when the SPA has a session but the browser has no cookie: a session opened before the
    cookie existed, a mock-mode session (``AUTH_MODE=mock`` has no login exchange — the
    token is crafted client-side), or cookies cleared. Same token, same lifetime; the
    verification chain already ran in ``get_current_member``.
    """
    token = _extract_bearer_token(request)
    exp = token_expiry(token, settings)
    now = int(time.time())
    max_age = exp - now if exp is not None else settings.SESSION_TOKEN_TTL_SECONDS
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    set_sso_cookie(response, token, max_age, sub=current.google_sub)
    return response


def _connected_members(request: Request, db: Session) -> tuple[list[Member], AppError | None]:
    """The active members this browser holds a valid SSO cookie for, and the ``403`` met on
    the way if one of them is disabled. An expired, revoked or unknown session is skipped."""
    members: dict[uuid.UUID, Member] = {}
    disabled: AppError | None = None
    for token in read_sso_cookies(request):
        try:
            member = resolve_member_from_token(db, token)
        except AppError as exc:
            if exc.http_status == 403:
                disabled = exc
            continue
        members[member.id] = member
    return list(members.values()), disabled


@router.get("/sso/accounts", response_model=list[SsoAccount])
def sso_accounts(request: Request, db: Session = Depends(get_db)) -> list[SsoAccount]:
    """The accounts this browser is connected to, for the SPA's account chooser.

    Read from the SSO cookies, not from a Bearer: the chooser may open in a tab of a satellite
    while no admin tab holds a session token any more. Never returns a token, and only the
    SPA's origins may read the answer (CORS). Empty without a valid session.
    """
    members, _disabled = _connected_members(request, db)
    return [
        SsoAccount(member_id=m.id, email=m.email, display_name=m.display_label) for m in members
    ]


# Query markers the endpoint appends to its own URL before handing it to the SPA as
# ``resume``, so that it can tell a first visit from a return trip.
_ATTEMPT_MARKER = "_sso_attempt"  # been to /login already: no cookie now = cookies blocked
_PROFILE_MARKER = "_profile_prompted"  # profile prompt already shown: do not hold again


def _public_base_url(request: Request) -> str:
    configured = settings.API_PUBLIC_URL.strip().rstrip("/")
    if configured:
        return configured
    return f"{request.url.scheme}://{request.url.netloc}"


def _resume_url(request: Request, params: dict[str, str]) -> str:
    return f"{_public_base_url(request)}{request.url.path}?{urlencode(params)}"


@router.get("/sso/authorize", response_class=RedirectResponse, status_code=302)
def sso_authorize_redirect(
    request: Request,
    app: str = Query(min_length=1, max_length=100),
    redirect_uri: str = Query(min_length=1, max_length=2048),
    state: str = Query(min_length=16, max_length=512),
    code_challenge: str | None = Query(None, pattern=PKCE_PATTERN),
    code_challenge_method: str | None = Query(None, max_length=5),
    prompt: Literal["select_account"] | None = Query(None),
    account: uuid.UUID | None = Query(None),
    _sso_attempt: str | None = Query(None, max_length=8),
    _profile_prompted: str | None = Query(None, max_length=8),
    db: Session = Depends(get_db),
) -> Response:
    """Server-side SSO authorization endpoint — a browser NAVIGATION, answered by ``302``.

    Satellites send the browser here (``docs/etic-members-external/AUTHENTICATION.md`` §3.2).
    The session is read from the path-restricted SSO cookie (auth/sso_cookie.py), never from
    a Bearer: there is none on a navigation. Steps, in this order:

    1. ``app`` and ``redirect_uri`` are validated BEFORE any redirect: a non-whitelisted URI
       is a ``400`` on this page, never a ``302`` towards it. ``state`` is mandatory (at
       least 16 characters: it is the satellite's CSRF binding of the callback, an optional
       or trivial one protects nothing). PKCE is optional but, when used, S256 only —
       ``plain`` (RFC 7636's default when the method is omitted) is refused as
       ``invalid_request``: it would bind the code to a value visible in the redirect.
    2. One connected account → one-time code → ``302`` to the whitelisted ``redirect_uri``.
       Several accounts, or ``prompt=select_account`` → ``302`` to the SPA's account chooser
       (``/login?choose_account=1&resume=<this URL>``), which comes back with ``account=<member
       id>``: the server never picks between two identities on its own. ``account`` only
       selects among the sessions the browser proves by cookie; it grants nothing by itself.
    3. No/invalid cookie → ``302`` to the SPA's ``/login?resume=<this URL>``; the SPA comes
       back here after login (``window.location.assign``). The resume URL carries a marker:
       being called again with it and still no cookie means the browser blocks cookies —
       a ``302`` to the SPA's ``/login?error=sso_cookie_unavailable`` then, where the
       message can be shown, not another bounce (no loop) and not a bare JSON page.
    4. Incomplete profile (product rule kept from the SPA page) → ``302`` to the SPA's
       ``/profile?resume=…`` first; the return trip carries a marker so the prompt is not
       held a second time. It also carries ``account``: the SPA prompts for THAT account, not
       for its own current one, and the way back does not ask which account again.

    A disabled member is a ``403`` (a session they cannot use is not "anonymous").
    """
    sso_service.validate_authorization_request(db, app_code=app, redirect_uri=redirect_uri)
    if (code_challenge is None) != (code_challenge_method is None):
        raise AppError(
            "invalid_request",
            "code_challenge et code_challenge_method vont ensemble.",
            400,
        )
    if code_challenge_method is not None and code_challenge_method != "S256":
        raise AppError(
            "invalid_request",
            "Seule la méthode PKCE S256 est acceptée.",
            400,
        )

    members, disabled = _connected_members(request, db)
    if not members and disabled is not None and prompt is None:
        raise disabled

    member: Member | None = None
    if account is not None:
        member = next((m for m in members if m.id == account), None)
    elif prompt is None and len(members) == 1:
        member = members[0]

    base_params = {"app": app, "redirect_uri": redirect_uri, "state": state}
    if code_challenge is not None:
        base_params["code_challenge"] = code_challenge
        base_params["code_challenge_method"] = "S256"

    if member is None:
        if _sso_attempt and not members:
            error_url = f"{settings.admin_frontend_url}/login?error=sso_cookie_unavailable"
            return RedirectResponse(error_url, status_code=302)
        # ``prompt`` is dropped: the way back carries ``account``, the answer to it.
        login_params = {"resume": _resume_url(request, {**base_params, _ATTEMPT_MARKER: "1"})}
        if members:
            login_params["choose_account"] = "1"
        login_url = f"{settings.admin_frontend_url}/login?{urlencode(login_params)}"
        return RedirectResponse(login_url, status_code=302)

    touch_last_login(db, member)
    if not _profile_prompted and members_service.needs_profile_completion(db, member):
        resume = _resume_url(
            request, {**base_params, "account": str(member.id), _PROFILE_MARKER: "1"}
        )
        profile_url = f"{settings.admin_frontend_url}/profile?{urlencode({'resume': resume})}"
        return RedirectResponse(profile_url, status_code=302)

    _app, redirect_url = sso_service.issue_authorization_code(
        db,
        member,
        app_code=app,
        redirect_uri=redirect_uri,
        state=state,
        code_challenge=code_challenge,
    )
    return RedirectResponse(redirect_url, status_code=302)
