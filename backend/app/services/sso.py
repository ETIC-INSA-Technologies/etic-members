"""SSO for satellite applications: authorization codes and token introspection.

The flow (ARCHITECTURE.md « SSO et API externe », docs/EXTERNAL_AUTHENTICATION.md):

1. The satellite redirects the browser to the admin frontend's ``/authorize`` page, which
   calls :func:`issue_authorization_code` through ``POST /api/v1/auth/sso/authorize``
   (member-authenticated). A one-time code is stored hashed and returned inside the
   redirect URL.
2. The satellite backend redeems the code at ``POST /api/ext/v1/sso/token``
   (application-authenticated) via :func:`exchange_code`, receiving a per-app user token
   (auth/app_tokens.py).
3. On every request, the satellite backend validates that token through
   :func:`introspect` — which re-reads the member and their permissions from the
   database, making member/application deactivation effective within one introspection.

Error hygiene: the exchange answers every failure with the same ``invalid_grant`` (no
oracle for an attacker replaying codes); the detailed reason goes to the audit log. A
redirect URL is only ever built from a whitelisted redirect_uri — validation errors are
reported to the caller, never carried through a redirect.
"""

from __future__ import annotations

import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlencode

from fastapi import Request
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app.auth import app_tokens, satellite
from app.core.config import settings
from app.core.errors import AppError, forbidden, not_found
from app.models import Application, Member, SsoAuthorizationCode
from app.services import audit, rbac

# Claiming the row leaves spent codes behind; anything expired longer than this is swept
# at the next exchange (kept > TTL so a row is still inspectable right after expiry).
_PURGE_AFTER = timedelta(hours=1)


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

    ``redirect_uri`` must match one of the application's whitelisted URIs EXACTLY — no
    prefix or subpath tolerance, an open redirect is one loose comparison away. ``state``
    is the satellite's opaque anti-CSRF value, echoed back untouched.
    """
    app = _get_sso_application(db, app_code)
    if redirect_uri not in app.redirect_uri_list:
        raise AppError(
            "invalid_redirect_uri",
            "Cette URL de retour n'est pas enregistrée pour cette application.",
            400,
        )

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
) -> tuple[Member, str, int]:
    """Redeem ``code`` for ``app``; return ``(member, token, ttl)``.

    The row is claimed by an atomic ``UPDATE … WHERE used_at IS NULL`` before any check:
    with several API workers, exactly one concurrent exchange sees rowcount 1 and every
    other gets ``invalid_grant``. A code that fails a later check stays burnt — replaying
    it after a failed attempt must not work either.
    """
    _purge_stale_codes(db)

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

    token, ttl = app_tokens.mint_app_token(member, app, settings)
    audit.record(
        db,
        actor_member_id=member.id,
        action="sso.token_issued",
        resource_type="application",
        resource_id=app.id,
        application_id=app.id,
        request=request,
    )
    return member, token, ttl


def introspect(
    db: Session, app: Application, token: str, request: Request | None = None
) -> dict[str, Any]:
    """RFC 7662-style introspection: always a 200, ``{"active": false}`` on any failure.

    The flat inactive answer (no cause) keeps the endpoint from acting as a validity
    oracle; the caller's fix is the same regardless — send the user back through
    ``/authorize``. Re-reading the member here is what makes deactivation bite within
    one introspection interval.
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
