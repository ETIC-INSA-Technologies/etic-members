"""SSO for satellite applications: authorization codes and token introspection.

The flow (ARCHITECTURE.md « SSO et API externe », docs/EXTERNAL_AUTHENTICATION.md):

1. The satellite redirects the browser to the admin frontend's ``/authorize`` page, which
   calls :func:`issue_authorization_code` through ``POST /api/v1/auth/sso/authorize``
   (member-authenticated). A one-time code is stored hashed and returned inside the
   redirect URL.
2. The satellite backend redeems the code at ``POST /api/ext/v1/sso/token``
   (application-authenticated) via :func:`exchange_code`, receiving a per-app user token
   (auth/app_tokens.py) **and** an opaque refresh token (models/sso_refresh_token.py).
3. On every request, the satellite backend validates the access token through
   :func:`introspect` — which re-reads the member and their permissions from the
   database, making member/application deactivation effective within one introspection.
4. Before the access token expires, the satellite renews it server-to-server with the
   refresh token (:func:`refresh_tokens`, same endpoint, ``grant_type=refresh_token``),
   for up to ``SSO_REFRESH_TOKEN_TTL_SECONDS`` after the initial login. At logout it
   revokes the family (:func:`revoke_refresh_token`).

Refresh-token rotation (OAuth 2.1 §4.3.1 / RFC 6819 §5.2.2.3): every refresh consumes the
presented token and issues a new one in the same family. Re-presenting a consumed token
*outside* the grace window is treated as theft and revokes the whole family. *Inside* the
grace window it is the second of two parallel requests of one browser tab: it gets the
very same response as the first (same access token, same new refresh token). Rather than
storing the successor's plaintext for those 30 s, the successor is DERIVED from its
predecessor (HMAC keyed with ``INTERNAL_JWT_SECRET``): the database only ever holds
hashes, and the replay can recompute what the first caller received.

Error hygiene: the exchange and the refresh answer every failure with the same
``invalid_grant`` (no oracle for an attacker replaying codes or tokens); the detailed
reason goes to the audit log. A redirect URL is only ever built from a whitelisted
redirect_uri — validation errors are reported to the caller, never carried through a
redirect.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import math
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlencode

from fastapi import Request
from sqlalchemy import delete, or_, select, update
from sqlalchemy.orm import Session

from app.auth import app_tokens, satellite
from app.auth.session import DEFAULT_TOKEN_VERSION
from app.core.config import settings
from app.core.errors import AppError, forbidden, not_found
from app.models import Application, Member, SsoAuthorizationCode, SsoRefreshToken
from app.services import audit, rbac

# Claiming the row leaves spent codes behind; anything expired longer than this is swept
# at the next exchange (kept > TTL so a row is still inspectable right after expiry).
_PURGE_AFTER = timedelta(hours=1)


@dataclass(frozen=True)
class IssuedTokens:
    """What a successful exchange or refresh hands to the satellite."""

    member: Member
    access_token: str
    expires_in: int
    refresh_token: str
    refresh_expires_in: int


def _now() -> datetime:
    return datetime.now(UTC)


def _as_utc(value: datetime) -> datetime:
    """SQLite (tests) returns naive datetimes for timezone-aware columns; normalise."""
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def _invalid_grant() -> AppError:
    return AppError("invalid_grant", "Code d'autorisation invalide, expiré ou déjà utilisé.", 400)


def _get_sso_application(db: Session, app_code: str) -> Application:
    app = db.execute(select(Application).where(Application.code == app_code)).scalar_one_or_none()
    if app is None:
        raise not_found("Application inconnue.")
    if not app.is_active:
        raise forbidden("Application révoquée.")
    if not app.sso_enabled:
        raise forbidden("Le SSO n'est pas activé pour cette application.")
    return app


def validate_authorization_request(db: Session, *, app_code: str, redirect_uri: str) -> Application:
    """The checks every authorization entry point runs BEFORE any redirect.

    ``redirect_uri`` must match one of the application's whitelisted URIs EXACTLY — no
    prefix or subpath tolerance, an open redirect is one loose comparison away. Unknown app
    → 404, revoked → 403, SSO disabled → 403, URI not whitelisted → 400: all reported to the
    caller, never carried through a redirect to the unvalidated URI.
    """
    app = _get_sso_application(db, app_code)
    if redirect_uri not in app.redirect_uri_list:
        raise AppError(
            "invalid_redirect_uri",
            "Cette URL de retour n'est pas enregistrée pour cette application.",
            400,
        )
    return app


def issue_authorization_code(
    db: Session,
    member: Member,
    *,
    app_code: str,
    redirect_uri: str,
    state: str | None,
    request: Request | None = None,
) -> tuple[Application, str]:
    """Mint a one-time code for ``member`` towards ``app_code``; return ``(app, redirect_url)``.

    Runs :func:`validate_authorization_request` first. ``state`` is the satellite's opaque
    anti-CSRF value, echoed back untouched.
    """
    app = validate_authorization_request(db, app_code=app_code, redirect_uri=redirect_uri)

    code = secrets.token_urlsafe(32)
    db.add(
        SsoAuthorizationCode(
            code_hash=satellite.hash_secret(code),
            application_id=app.id,
            member_id=member.id,
            redirect_uri=redirect_uri,
            expires_at=_now() + timedelta(seconds=settings.SSO_CODE_TTL_SECONDS),
        )
    )
    db.flush()
    audit.record(
        db,
        actor_member_id=member.id,
        action="sso.code_issued",
        resource_type="application",
        resource_id=app.id,
        application_id=app.id,
        new_value={"app_code": app.code, "redirect_uri": redirect_uri},
        request=request,
    )

    params: dict[str, str] = {"code": code}
    if state is not None:
        params["state"] = state
    separator = "&" if "?" in redirect_uri else "?"
    return app, f"{redirect_uri}{separator}{urlencode(params)}"


def _purge_stale_codes(db: Session) -> None:
    db.execute(
        delete(SsoAuthorizationCode).where(SsoAuthorizationCode.expires_at < _now() - _PURGE_AFTER)
    )


def _exchange_failure(
    db: Session, app: Application, reason: str, request: Request | None
) -> AppError:
    """Audit a failed code exchange and return the uniform error to raise.

    Commits so the audit entry (and the burnt code, if one was claimed) survives the
    request transaction being aborted by the raise — same pattern as authz.denied in
    auth/deps.py.
    """
    audit.record(
        db,
        actor_member_id=None,
        action="sso.token_exchange_failed",
        resource_type="application",
        resource_id=app.id,
        application_id=app.id,
        new_value={"reason": reason},
        request=request,
    )
    db.commit()
    return _invalid_grant()


def exchange_code(
    db: Session,
    app: Application,
    *,
    code: str,
    redirect_uri: str,
    request: Request | None = None,
) -> IssuedTokens:
    """Redeem ``code`` for ``app``; return the access token, a fresh refresh-token family
    and the member.

    The row is claimed by an atomic ``UPDATE … WHERE used_at IS NULL`` before any check:
    with several API workers, exactly one concurrent exchange sees rowcount 1 and every
    other gets ``invalid_grant``. A code that fails a later check stays burnt — replaying
    it after a failed attempt must not work either.
    """
    _purge_stale_codes(db)
    _purge_stale_refresh_tokens(db)

    code_hash = satellite.hash_secret(code)
    claimed = db.execute(
        update(SsoAuthorizationCode)
        .where(
            SsoAuthorizationCode.code_hash == code_hash,
            SsoAuthorizationCode.used_at.is_(None),
        )
        .values(used_at=_now())
    )
    if claimed.rowcount != 1:
        raise _exchange_failure(db, app, "code_unknown_or_reused", request)

    row = db.execute(
        select(SsoAuthorizationCode).where(SsoAuthorizationCode.code_hash == code_hash)
    ).scalar_one()
    if _as_utc(row.expires_at) < _now():
        raise _exchange_failure(db, app, "code_expired", request)
    if row.application_id != app.id:
        raise _exchange_failure(db, app, "code_for_other_application", request)
    if row.redirect_uri != redirect_uri:
        raise _exchange_failure(db, app, "redirect_uri_mismatch", request)

    member = db.get(Member, row.member_id)
    if member is None:
        raise _exchange_failure(db, app, "member_missing", request)
    if member.status == "disabled":
        audit.record(
            db,
            actor_member_id=None,
            action="sso.token_exchange_failed",
            resource_type="application",
            resource_id=app.id,
            application_id=app.id,
            new_value={"reason": "member_disabled"},
            request=request,
        )
        db.commit()
        raise forbidden("Compte désactivé.")

    refresh_plain, refresh_row = _issue_refresh_token(db, app, member)
    token, ttl = app_tokens.mint_app_token(
        member,
        app,
        settings,
        token_version=refresh_row.token_version,
        issued_at=_epoch(refresh_row.issued_at),
        jti=str(refresh_row.id),
    )
    audit.record(
        db,
        actor_member_id=member.id,
        action="sso.token_issued",
        resource_type="application",
        resource_id=app.id,
        application_id=app.id,
        new_value={"family_id": str(refresh_row.family_id)},
        request=request,
    )
    return IssuedTokens(
        member=member,
        access_token=token,
        expires_in=ttl,
        refresh_token=refresh_plain,
        refresh_expires_in=_seconds_until(refresh_row.expires_at),
    )


# --- Refresh tokens -----------------------------------------------------------------


def _epoch(value: datetime) -> int:
    return int(_as_utc(value).timestamp())


def _seconds_until(value: datetime) -> int:
    return max(0, math.ceil((_as_utc(value) - _now()).total_seconds()))


def _derive_successor(previous_plain: str) -> str:
    """The refresh token that rotation issues after ``previous_plain``.

    Deterministic on purpose (see the module docstring): a replay inside the grace window
    must return the same successor as the first refresh did, and the database holds only
    hashes. HMAC-SHA256 keyed with ``INTERNAL_JWT_SECRET`` — unguessable without the key,
    and useless without the predecessor's plaintext, which is never stored either.
    """
    key = app_tokens.internal_signing_key(settings).encode("utf-8")
    message = b"sso-refresh-rotation:" + previous_plain.encode("utf-8")
    digest = hmac.new(key, message, hashlib.sha256)
    return base64.urlsafe_b64encode(digest.digest()).decode("ascii").rstrip("=")


def _issue_refresh_token(
    db: Session,
    app: Application,
    member: Member,
    *,
    plaintext: str | None = None,
    family_id: uuid.UUID | None = None,
    expires_at: datetime | None = None,
    row_id: uuid.UUID | None = None,
) -> tuple[str, SsoRefreshToken]:
    """Insert one refresh-token row; return ``(plaintext, row)``.

    A new family (code exchange) gets a random token and a fresh absolute expiry; a
    rotation passes the derived ``plaintext``, the inherited ``family_id`` / ``expires_at``
    and the ``row_id`` already recorded as ``replaced_by_id`` on the predecessor.
    """
    plain = plaintext if plaintext is not None else secrets.token_urlsafe(48)
    now = _now()
    row = SsoRefreshToken(
        id=row_id or uuid.uuid4(),
        token_hash=satellite.hash_secret(plain),
        application_id=app.id,
        member_id=member.id,
        family_id=family_id or uuid.uuid4(),
        token_version=member.token_version or DEFAULT_TOKEN_VERSION,
        issued_at=now,
        expires_at=expires_at
        if expires_at is not None
        else now + timedelta(seconds=settings.SSO_REFRESH_TOKEN_TTL_SECONDS),
    )
    db.add(row)
    db.flush()
    return plain, row


def _purge_stale_refresh_tokens(db: Session) -> None:
    """Sweep expired families and long-revoked rows.

    Consumed (``used_at``) rows are deliberately KEPT until their family expires: they are
    what lets a late replay be recognised and revoke the family.
    """
    cutoff = _now() - timedelta(seconds=settings.SSO_REFRESH_REUSE_GRACE_SECONDS)
    db.execute(
        delete(SsoRefreshToken).where(
            or_(SsoRefreshToken.expires_at < cutoff, SsoRefreshToken.revoked_at < cutoff)
        )
    )


def _revoke_family(db: Session, family_id: uuid.UUID) -> None:
    db.execute(
        update(SsoRefreshToken)
        .where(SsoRefreshToken.family_id == family_id, SsoRefreshToken.revoked_at.is_(None))
        .values(revoked_at=_now())
    )


def _refresh_failure(
    db: Session,
    app: Application,
    reason: str,
    request: Request | None,
    *,
    row: SsoRefreshToken | None = None,
    revoke: bool = False,
) -> AppError:
    """Audit a failed refresh (optionally revoking the family) and return the uniform error.

    Commits so the audit entry and the revocation survive the request transaction being
    aborted by the raise — same pattern as :func:`_exchange_failure`.
    """
    if revoke and row is not None:
        _revoke_family(db, row.family_id)
    audit.record(
        db,
        actor_member_id=row.member_id if row is not None else None,
        action="sso.refresh_failed",
        resource_type="application",
        resource_id=app.id,
        application_id=app.id,
        new_value={
            "reason": reason,
            **({"family_id": str(row.family_id)} if row is not None else {}),
        },
        request=request,
    )
    db.commit()
    return AppError("invalid_grant", "Jeton de rafraîchissement invalide, expiré ou révoqué.", 400)


def refresh_tokens(
    db: Session,
    app: Application,
    *,
    refresh_token: str,
    request: Request | None = None,
) -> IssuedTokens:
    """``grant_type=refresh_token``: rotate ``refresh_token`` and mint a new access token.

    Every check answers the same ``invalid_grant`` (the audit log has the reason), in this
    order: token known and not revoked; not expired; issued to the calling application;
    member present and not disabled; ``token_version`` unchanged since issuance (a logout
    or a disablement bumps it — that is how they cut satellite sessions too).

    Rotation is claimed atomically (``UPDATE … WHERE used_at IS NULL``): with several API
    workers, exactly one of two concurrent refreshes inserts the successor. The other one
    lands in the grace branch and returns the identical response; a replay past the grace
    window revokes the family (theft detection).
    """
    _purge_stale_refresh_tokens(db)

    token_hash = satellite.hash_secret(refresh_token)
    row = db.execute(
        select(SsoRefreshToken).where(SsoRefreshToken.token_hash == token_hash)
    ).scalar_one_or_none()
    if row is None:
        raise _refresh_failure(db, app, "refresh_unknown", request)
    if row.revoked_at is not None:
        raise _refresh_failure(db, app, "refresh_revoked", request, row=row)
    if _as_utc(row.expires_at) < _now():
        raise _refresh_failure(db, app, "refresh_expired", request, row=row)
    if row.application_id != app.id:
        raise _refresh_failure(db, app, "refresh_for_other_application", request, row=row)
    if not app.sso_enabled:
        raise _refresh_failure(db, app, "sso_disabled", request, row=row, revoke=True)

    member = db.get(Member, row.member_id)
    if member is None:
        raise _refresh_failure(db, app, "member_missing", request, row=row, revoke=True)
    if member.status == "disabled":
        raise _refresh_failure(db, app, "member_disabled", request, row=row, revoke=True)
    if (member.token_version or DEFAULT_TOKEN_VERSION) != row.token_version:
        raise _refresh_failure(db, app, "token_version_mismatch", request, row=row, revoke=True)

    successor_plain = _derive_successor(refresh_token)
    successor_id = uuid.uuid4()
    now = _now()
    claimed = db.execute(
        update(SsoRefreshToken)
        .where(SsoRefreshToken.id == row.id, SsoRefreshToken.used_at.is_(None))
        .values(used_at=now, replaced_by_id=successor_id)
    )
    if claimed.rowcount == 1:
        _, successor = _issue_refresh_token(
            db,
            app,
            member,
            plaintext=successor_plain,
            family_id=row.family_id,
            expires_at=row.expires_at,
            row_id=successor_id,
        )
        audit.record_deduped(
            db,
            actor_member_id=member.id,
            action="sso.token_refreshed",
            resource_type="application",
            resource_id=app.id,
            application_id=app.id,
            new_value={"family_id": str(row.family_id)},
            request=request,
        )
    else:
        # Already consumed. Re-read the row: the claim above blocked on the winner's row
        # lock, so its ``used_at`` / successor are committed and visible now.
        db.expire(row)
        grace = timedelta(seconds=settings.SSO_REFRESH_REUSE_GRACE_SECONDS)
        successor = (
            db.get(SsoRefreshToken, row.replaced_by_id) if row.replaced_by_id is not None else None
        )
        if (
            row.used_at is None
            or successor is None
            or now - _as_utc(row.used_at) > grace
            or successor.token_hash != satellite.hash_secret(successor_plain)
        ):
            raise _reuse_detected(db, app, row, request)
        # Inside the grace window: the same response as the first caller got.

    # Everything is taken from the successor row, never from ``member``: a replay inside the
    # grace window must rebuild the byte-identical access token the first caller received.
    access_token, ttl = app_tokens.mint_app_token(
        member,
        app,
        settings,
        token_version=successor.token_version,
        issued_at=_epoch(successor.issued_at),
        jti=str(successor.id),
    )
    return IssuedTokens(
        member=member,
        access_token=access_token,
        expires_in=ttl,
        refresh_token=successor_plain,
        refresh_expires_in=_seconds_until(successor.expires_at),
    )


def _reuse_detected(
    db: Session, app: Application, row: SsoRefreshToken, request: Request | None
) -> AppError:
    """A consumed refresh token replayed past the grace window: revoke the family, loudly."""
    _revoke_family(db, row.family_id)
    audit.record(
        db,
        actor_member_id=row.member_id,
        action="sso.refresh_reuse_detected",
        resource_type="application",
        resource_id=app.id,
        application_id=app.id,
        new_value={"family_id": str(row.family_id)},
        request=request,
    )
    db.commit()
    return AppError("invalid_grant", "Jeton de rafraîchissement invalide, expiré ou révoqué.", 400)


def revoke_refresh_token(
    db: Session, app: Application, *, token: str, request: Request | None = None
) -> None:
    """``POST /sso/revoke`` (RFC 7009): revoke the family ``token`` belongs to.

    Always succeeds from the caller's point of view — unknown, foreign, expired or already
    revoked tokens are silently ignored (no validity oracle). Only a token issued to the
    calling application can revoke anything.
    """
    _purge_stale_refresh_tokens(db)
    row = db.execute(
        select(SsoRefreshToken).where(
            SsoRefreshToken.token_hash == satellite.hash_secret(token),
            SsoRefreshToken.application_id == app.id,
        )
    ).scalar_one_or_none()
    if row is None or row.revoked_at is not None:
        return
    _revoke_family(db, row.family_id)
    audit.record(
        db,
        actor_member_id=row.member_id,
        action="sso.token_revoked",
        resource_type="application",
        resource_id=app.id,
        application_id=app.id,
        new_value={"family_id": str(row.family_id)},
        request=request,
    )


def introspect(
    db: Session, app: Application, token: str, request: Request | None = None
) -> dict[str, Any]:
    """RFC 7662-style introspection: always a 200, ``{"active": false}`` on any failure.

    The flat inactive answer (no cause) keeps the endpoint from acting as a validity
    oracle; the caller's fix is the same regardless — send the user back through
    ``/authorize``. Re-reading the member here is what makes deactivation — and logout,
    through the ``tv`` claim compared to ``token_version`` — bite within one introspection
    interval.
    """

    def _inactive(reason: str) -> dict[str, Any]:
        # Deduped: satellites re-introspect on an interval, so a single stale token would
        # otherwise write one failure row per poll, indefinitely.
        audit.record_deduped(
            db,
            actor_member_id=None,
            action="sso.introspection_failed",
            resource_type="application",
            resource_id=app.id,
            application_id=app.id,
            new_value={"reason": reason},
            request=request,
        )
        return {"active": False}

    try:
        claims = app_tokens.verify_app_token(token, app.code, settings)
    except app_tokens.AppTokenError:
        return _inactive("token_invalid")

    try:
        member_id = uuid.UUID(claims["sub"])
    except (ValueError, TypeError):
        return _inactive("token_invalid")

    member = db.get(Member, member_id)
    if member is None:
        return _inactive("member_missing")
    if member.status == "disabled":
        return _inactive("member_disabled")
    # Same rule as check_token_version for admin sessions: a token without ``tv`` predates
    # the claim and counts as the default generation.
    presented = claims.get("tv", DEFAULT_TOKEN_VERSION)
    expected = member.token_version or DEFAULT_TOKEN_VERSION
    if not isinstance(presented, int) or presented != expected:
        return _inactive("token_version_mismatch")

    permissions, is_superadmin = rbac.effective_permissions_for_app(db, member.id, app)
    return {
        "active": True,
        "member_id": member.id,
        "email": member.email,
        "display_name": member.display_label,
        "first_name": member.first_name,
        "last_name": member.last_name,
        "status": member.status,
        "permissions": sorted(permissions),
        "is_superadmin": is_superadmin,
        "exp": claims["exp"],
        "app_code": app.code,
    }
