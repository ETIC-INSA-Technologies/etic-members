"""FastAPI auth/authorization dependencies — the stable contract feature agents depend on.

Public signatures (do not change without notifying all feature agents):
    get_current_member(request, db=Depends(get_db)) -> Member
    require_permission(code: str) -> Callable[..., Member]   # FastAPI dependency
    get_calling_application(request, db=Depends(get_db)) -> Application | None
    reject_token_in_query(request) -> None                    # router-level dependency
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import timedelta

from fastapi import Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import satellite
from app.auth.google import GoogleIdentity, TokenVerificationError
from app.auth.session import check_token_version
from app.auth.tokens import verify_token
from app.core import clock
from app.core.config import settings
from app.core.constants import BOOTSTRAP_SUB_PREFIX
from app.core.db import get_db
from app.core.errors import AppError, forbidden, not_found
from app.core.logging import get_logger
from app.models import Application, Member
from app.services import audit, rbac

logger = get_logger("app.auth.deps")

# Query-param names that must never carry a token (cahier §9.3: no token in URL).
_FORBIDDEN_TOKEN_PARAMS = ("access_token", "id_token", "token")
# The SSO back-channel also carries refresh tokens, authorization codes and PKCE verifiers,
# all as credential-grade as a token: none of them belongs in a logged URL either.
_FORBIDDEN_SSO_PARAMS = (*_FORBIDDEN_TOKEN_PARAMS, "refresh_token", "code", "code_verifier")

# BOOTSTRAP_SUB_PREFIX is re-exported from app.core.constants for backward compatibility.

# get_current_member runs on every authenticated request, so refresh last_login_at at most
# once per this window rather than writing on each call.
_LAST_LOGIN_THROTTLE = timedelta(minutes=5)

# Only *attempted actions* are audited when denied (cahier §19.1: "refus d'accès à une
# permission critique"). A member who lacks a section's read permission is denied on every
# page load, refetch and poll of an admin UI that cannot know in advance what it may show —
# auditing those would fill the journal with a signal-free record of the UI's own probing.
# The 403 itself still reaches the client and the access log; only the journal row is spared.
_AUDITED_DENIAL_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def touch_last_login(db: Session, member: Member) -> None:
    """Record that ``member`` just authenticated, throttled to one write per window."""
    now = clock.now()
    last = member.last_login_at
    if last is None or now - clock.as_utc(last) >= _LAST_LOGIN_THROTTLE:
        member.last_login_at = now
        db.flush()


def _has_query_param(request: Request, names: tuple[str, ...]) -> bool:
    return any(name in request.query_params for name in names)


def reject_token_in_query(request: Request) -> None:
    """Router-level dependency: ``400 invalid_request`` if a credential rides in the URL.

    For the external SSO back-channel (``/api/ext/v1/sso/*``, api/ext/sso.py): a token,
    refresh token, authorization code or PKCE verifier in the query string ends up in proxy
    and access logs. Refused even when the body carries the real value. NOT for
    ``GET /api/v1/auth/sso/authorize``, a browser navigation whose redirect legitimately
    carries ``code``.
    """
    if _has_query_param(request, _FORBIDDEN_SSO_PARAMS):
        raise AppError("invalid_request", "Jeton ou code transmis dans l'URL refusé.", 400)


def _extract_bearer_token(request: Request) -> str:
    # Refuse tokens passed in the URL query string.
    if _has_query_param(request, _FORBIDDEN_TOKEN_PARAMS):
        raise AppError("unauthenticated", "Token transmis dans l'URL refusé.", 401)

    header = request.headers.get("Authorization")
    if not header:
        raise AppError("unauthenticated", "En-tête Authorization manquant.", 401)
    parts = header.split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
        raise AppError("unauthenticated", "En-tête Authorization invalide.", 401)
    return parts[1].strip()


def _auto_enroll(db: Session, identity: GoogleIdentity) -> Member:
    member = Member(
        google_sub=identity.sub,
        email=identity.email or f"{identity.sub}@unknown.invalid",
        email_verified=identity.email_verified,
        first_name=identity.first_name,
        last_name=identity.last_name,
        profile_picture_url=identity.picture,
        status="active",  # no sensitive rights granted automatically: rights come from
        # RBAC groups (none assigned here), not from the status (cahier §9.5)
    )
    db.add(member)
    db.flush()
    return member


def _try_bootstrap_relink(db: Session, identity: GoogleIdentity) -> Member | None:
    """Link a bootstrap member (placeholder google_sub) to the real sub on first login,
    matching on the verified email. Only applies to bootstrap placeholders — covers both
    seed-created admins and members added from the admin UI with only an email."""
    # Never claim a member on an unverified email: the email is the sole identity anchor
    # here, so an unverified claim would let anyone hijack the member row. Defence in
    # depth — verify_google_id_token already rejects unverified emails upstream.
    if not identity.email or not identity.email_verified:
        return None
    stmt = select(Member).where(
        Member.email == identity.email,
        Member.google_sub.like(f"{BOOTSTRAP_SUB_PREFIX}%"),
    )
    member = db.execute(stmt).scalar_one_or_none()
    if member is None:
        return None
    member.google_sub = identity.sub
    member.email_verified = identity.email_verified
    db.flush()
    logger.info("Bootstrap member relinked to real Google sub for %s", identity.email)
    return member


def resolve_member_from_token(
    db: Session, token: str, *, revoked_before_disabled: bool = False
) -> Member:
    """Validate an ETIC session / Google / mock token and resolve the active member.

    The whole admin authentication chain, independent of HOW the token reached us: the
    ``Authorization`` header (:func:`get_current_member`) or, for the one navigation
    endpoint that needs it, the path-restricted SSO cookie (auth/sso_cookie.py,
    ``GET /auth/sso/authorize``). Same checks in both cases.

    401 if the token is invalid/expired/wrong-audience/email-unverified/revoked.
    404 if no member is linked to the Google ``sub``.
    403 if the member is disabled.

    A disabled member's open session is both revoked (disabling bumps ``token_version``) and
    disabled: ``revoked_before_disabled`` picks which answer wins. The admin API asks for the
    401 (see :func:`get_current_member`); the SSO cookie keeps the 403 its external contract
    documents (docs/etic-members-external/AUTHENTICATION.md, ``/authorize``).

    ``last_login_at`` is left to the caller (:func:`touch_last_login`): the SSO endpoints look
    at every account the browser is connected to, and only the one used has "just logged in".
    """
    try:
        identity = verify_token(token, settings)
    except TokenVerificationError as exc:
        raise AppError("unauthenticated", exc.message, 401) from exc

    member = db.execute(
        select(Member).where(Member.google_sub == identity.sub)
    ).scalar_one_or_none()

    if member is None:
        member = _try_bootstrap_relink(db, identity)
    if member is None:
        if settings.AUTO_ENROLL:
            member = _auto_enroll(db, identity)
        else:
            raise not_found("Compte Google non associé à un membre.")

    if not revoked_before_disabled:
        _require_enabled(member)
    # Révocation de session : un jeton émis avant le dernier bump de ``members.token_version``
    # ne vaut plus rien (déconnexion, désactivation, jeton volé). Sans ce contrôle, un jeton
    # « rester connecté » resterait valide 30 jours sans aucun moyen de le révoquer autrement
    # qu'en rotant SESSION_SECRET — ce qui déconnecterait tout le monde. Voir auth/session.py.
    try:
        check_token_version(token, member.token_version, settings)
    except TokenVerificationError as exc:
        raise AppError("unauthenticated", exc.message, 401) from exc
    if revoked_before_disabled:
        _require_enabled(member)
    return member


def _require_enabled(member: Member) -> None:
    if member.status == "disabled":
        raise forbidden("Compte désactivé.")


def get_current_member(request: Request, db: Session = Depends(get_db)) -> Member:
    """Resolve the member behind ``Authorization: Bearer`` (see :func:`resolve_member_from_token`).

    401 if the header is missing or the token is invalid/expired/revoked, 404 if no member
    is linked to the ``sub``, 403 if the member is disabled.

    A session open when its member was disabled gets the 401 (revoked), not the 403: the
    admin ends a session on a 401 (« Session expirée », then « Compte désactivé » at the
    next login), whichever path disabled the member — a 403 left it open on failing pages.
    """
    member = resolve_member_from_token(
        db, _extract_bearer_token(request), revoked_before_disabled=True
    )
    touch_last_login(db, member)
    return member


def require_permission(code: str) -> Callable[..., Member]:
    """Return a FastAPI dependency that 403s (and records ``authz.denied``) if the current
    member lacks ``code``. Use it in ``dependencies=[Depends(require_permission("..."))]``
    or as a value dependency to receive the member."""

    def dependency(
        request: Request,
        current: Member = Depends(get_current_member),
        db: Session = Depends(get_db),
    ) -> Member:
        if not rbac.has_permission(db, current.id, code):
            if request.method in _AUDITED_DENIAL_METHODS:
                entry = audit.record_deduped(
                    db,
                    actor_member_id=current.id,
                    action="authz.denied",
                    resource_type="permission",
                    new_value={"required_permission": code},
                    request=request,
                )
                # Persist the denial even though we abort the request transaction.
                if entry is not None:
                    db.commit()
            raise forbidden(required_permission=code)
        return current

    return dependency


def get_calling_application(request: Request, db: Session = Depends(get_db)) -> Application | None:
    """Identify a satellite application on backend-to-backend calls.

    Returns None when no application headers are present (call not from a satellite).
    Raises 401/403 when headers are present but the app is unknown/revoked/misauthenticated.
    """
    code = request.headers.get(satellite.APP_CODE_HEADER)
    secret = request.headers.get(satellite.APP_SECRET_HEADER)
    if not code and not secret:
        return None
    if not code or not secret:
        raise AppError("unauthenticated", "Identification application incomplète.", 401)
    return satellite.verify_app_secret(db, code, secret)
