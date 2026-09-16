"""SSO for satellite applications: authorization codes, refresh tokens, introspection.

The flow (ARCHITECTURE.md « SSO et API externe », docs/etic-members-external/AUTHENTICATION.md):

1. The satellite sends the browser to ``GET /api/v1/auth/sso/authorize`` (api/v1/auth.py).
   The session is read from the SSO cookie; :func:`issue_authorization_code` stores a
   one-time code hashed and the browser is redirected to the whitelisted ``redirect_uri``
   with the code (and the mandatory ``state``). A PKCE ``code_challenge`` (S256) may be
   bound to the code — optional in this phase.
2. The satellite backend redeems the code at ``POST /api/ext/v1/sso/token``
   (application-authenticated) via :func:`exchange_code`, receiving a per-app user token
   (auth/app_tokens.py) **and** an opaque refresh token (models/sso_refresh_token.py).
3. On every request, the satellite backend validates the access token through
   ``POST /api/ext/v1/sso/introspect`` (:func:`introspect`) — which re-reads the member and
   their permissions from the database, making member/application deactivation and logout
   effective within one introspection.
4. Before the access token expires, the satellite renews it server-to-server with the
   refresh token (:func:`refresh_tokens`, same endpoint, ``grant_type=refresh_token``),
   for up to ``SSO_REFRESH_TOKEN_TTL_SECONDS`` after the initial login. At logout it
   revokes the family (``POST /api/ext/v1/sso/revoke``, :func:`revoke_refresh_token`).

Refresh-token rotation (OAuth 2.1 §4.3.1 / RFC 6819 §5.2.2.3): every refresh consumes the
presented token and issues a new one in the same family. Re-presenting a consumed token
*outside* the grace window is treated as theft and revokes the whole family. *Inside* the
grace window it is the second of two parallel requests of one browser tab: it gets the
very same response as the first (same access token, same new refresh token). Rather than
storing the successor's plaintext for those few seconds, the successor is DERIVED from its
predecessor (HMAC keyed with ``INTERNAL_JWT_SECRET``): the database only ever holds
hashes, and the replay can recompute what the first caller received.

Error hygiene: the exchange and the refresh answer every failure with the same
``invalid_grant`` (no oracle for an attacker replaying codes or tokens); the detailed
reason goes to the audit log, deduplicated over a short window so a broken satellite
retrying in a loop cannot flood it. A redirect URL is only ever built from a whitelisted
redirect_uri — validation errors are reported to the caller, never carried through a
redirect.

Housekeeping is NOT done per request: :func:`purge_stale` is called by the hourly
maintenance sweep (main.py), :func:`revoke_all_refresh_tokens` by the operator command.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import math
import secrets
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from functools import partial
from typing import Any
from urllib.parse import urlencode

from fastapi import Request
from sqlalchemy import delete, or_, select, update
from sqlalchemy.orm import Session

from app.auth import app_tokens, satellite
from app.auth.session import DEFAULT_TOKEN_VERSION
from app.core import clock
from app.core.config import settings
from app.core.errors import AppError, application_revoked, forbidden, member_disabled, not_found
from app.models import Application, Member, SsoAuthorizationCode, SsoRefreshToken
from app.schemas.ext import SsoIntrospectResponse
from app.services import audit, rbac

# Claiming the row leaves spent codes behind; the purge sweeps anything expired longer than
# this (kept > TTL so a row is still inspectable right after expiry).
_PURGE_AFTER = timedelta(hours=1)

# Failed exchanges and refreshes repeat on their own (a satellite retrying a dead token in a
# loop): one journal row per (app, reason) over this window, not one per attempt. Short, so
# a recurring failure still leaves a dated trail.
_FAILURE_DEDUP_WINDOW = timedelta(minutes=2)
_DEDUPED_FAILURES = frozenset({"sso.token_exchange_failed", "sso.refresh_failed"})

# Error factories rather than shared AppError instances: an exception object is mutable
# (raising it attaches a traceback), so every failure builds its own. Same wording for every
# cause — the audit log has the reason, the caller does not.
_INVALID_CODE = partial(
    AppError, "invalid_grant", "Code d'autorisation invalide, expiré ou déjà utilisé.", 400
)
_INVALID_REFRESH = partial(
    AppError, "invalid_grant", "Jeton de rafraîchissement invalide, expiré ou révoqué.", 400
)
_MEMBER_DISABLED = member_disabled


@dataclass(frozen=True)
class IssuedTokens:
    """What a successful exchange or refresh hands to the satellite."""

    member: Member
    access_token: str
    expires_in: int
    refresh_token: str
    refresh_expires_in: int


class AppTokenRejected(Exception):
    """A per-app user token that no longer opens anything (:func:`resolve_app_token`).

    ``reason`` is one of ``token_invalid``, ``sso_disabled``, ``member_missing``,
    ``member_disabled``, ``token_version_mismatch`` — for the audit log and for the caller
    to pick its answer (introspection: ``active: false``; ``/ext/me``: 401 or 403), never
    shown as is to the satellite.
    """

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def _epoch(value: datetime) -> int:
    return int(clock.as_utc(value).timestamp())


def _seconds_until(value: datetime) -> int:
    return max(0, math.ceil((clock.as_utc(value) - clock.now()).total_seconds()))


def _require_internal_secret() -> str:
    """The SSO signing key, or a 500 that names the problem.

    Without ``INTERNAL_JWT_SECRET`` nothing here can work — no token can be minted, verified
    or rotated. That is an operator's misconfiguration, reported as such (``server_events``
    records every 5xx AppError), never as a generic 500 nor as a silent ``active: false``
    that would look like a revoked session to the satellite.
    """
    try:
        return app_tokens.internal_signing_key(settings)
    except app_tokens.InternalSecretUnavailable as exc:
        raise AppError("server_misconfigured", "Configuration SSO manquante.", 500) from exc


def _get_sso_application(db: Session, app_code: str) -> Application:
    app = db.execute(select(Application).where(Application.code == app_code)).scalar_one_or_none()
    if app is None:
        raise not_found("Application inconnue.")
    if not app.is_active:
        raise application_revoked()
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
    state: str,
    code_challenge: str | None = None,
) -> tuple[Application, str]:
    """Mint a one-time code for ``member`` towards ``app_code``; return ``(app, redirect_url)``.

    Runs :func:`validate_authorization_request` first. ``state`` is the satellite's opaque
    anti-CSRF value, echoed back untouched. ``code_challenge`` (PKCE S256, already validated
    by the endpoint) binds the code to the verifier the satellite will present at the
    exchange. The member's current ``token_version`` is frozen on the row: a logout before
    the exchange makes the code worthless.

    Not audited: a login is one journal row, ``sso.token_issued`` at the exchange (it
    carries the ``redirect_uri`` and PKCE use of the code); a code never redeemed expires
    silently and a failed exchange writes ``sso.token_exchange_failed``.
    """
    app = validate_authorization_request(db, app_code=app_code, redirect_uri=redirect_uri)

    code = secrets.token_urlsafe(32)
    db.add(
        SsoAuthorizationCode(
            code_hash=satellite.hash_secret(code),
            application_id=app.id,
            member_id=member.id,
            redirect_uri=redirect_uri,
            token_version=member.token_version or DEFAULT_TOKEN_VERSION,
            code_challenge=code_challenge,
            expires_at=clock.now() + timedelta(seconds=settings.SSO_CODE_TTL_SECONDS),
        )
    )
    db.flush()

    separator = "&" if "?" in redirect_uri else "?"
    return app, f"{redirect_uri}{separator}{urlencode({'code': code, 'state': state})}"


# --- Failures ------------------------------------------------------------------------


def _audited_failure(
    db: Session,
    app: Application,
    *,
    action: str,
    reason: str,
    error: Callable[[], AppError],
    request: Request | None,
    row: SsoRefreshToken | None = None,
    revoke: bool = False,
) -> AppError:
    """Audit a failed exchange / refresh / replay and return the error to raise.

    ``revoke`` kills ``row``'s whole family first (theft detection, logout, disablement);
    only the refresh path revokes, and it already holds the family lock at that point.
    Commits so the audit entry, the revocation and the burnt code (if one was claimed)
    survive the request transaction being aborted by the raise — same pattern as
    authz.denied in auth/deps.py. Exchange and refresh failures are deduplicated over
    :data:`_FAILURE_DEDUP_WINDOW`; a detected reuse is always written, it is an incident.
    """
    if revoke and row is not None:
        _revoke_family(db, row.family_id, locked=True)
    # ``logs.actor_member_id`` is a foreign key: a token whose member no longer exists
    # (``member_missing``) is audited without an actor rather than with a dangling id.
    actor = row.member_id if row is not None and reason != "member_missing" else None
    entry = {
        "db": db,
        "actor_member_id": actor,
        "action": action,
        "resource_type": "application",
        "resource_id": app.id,
        "application_id": app.id,
        "new_value": {
            "reason": reason,
            **({"family_id": str(row.family_id)} if row is not None else {}),
        },
        "request": request,
    }
    if action in _DEDUPED_FAILURES:
        audit.record_deduped(**entry, window=_FAILURE_DEDUP_WINDOW)
    else:
        audit.record(**entry)
    db.commit()
    return error()


# --- Shared checks and issuance --------------------------------------------------------


def _member_problem(
    db: Session, member_id: uuid.UUID, expected_version: object
) -> tuple[Member | None, str | None]:
    """Is the member behind a code, a refresh token or an access token still usable?

    Returns ``(member, None)`` when it is, ``(member_or_None, reason)`` otherwise — in this
    order: ``member_missing``, ``member_disabled``, ``token_version_mismatch``.
    ``expected_version`` is the session generation frozen at issuance (the code or refresh
    row's column, the access token's ``tv`` claim); it must be an int equal to the member's
    current ``token_version`` — a logout or a disablement bumps it, which is how they cut
    satellite sessions too.
    """
    member = db.get(Member, member_id)
    if member is None:
        return None, "member_missing"
    if member.status == "disabled":
        return member, "member_disabled"
    current = member.token_version or DEFAULT_TOKEN_VERSION
    # ``bool`` is an ``int`` subclass: ``True`` must not pass for generation 1.
    if (
        isinstance(expected_version, bool)
        or not isinstance(expected_version, int)
        or expected_version != current
    ):
        return member, "token_version_mismatch"
    return member, None


def _issued_tokens(
    member: Member, app: Application, row: SsoRefreshToken, refresh_plain: str
) -> IssuedTokens:
    """The response for refresh-token ``row`` (plaintext ``refresh_plain``).

    Everything in the access token is taken from the row, never from ``member``'s current
    state: a replay inside the grace window must rebuild the byte-identical access token the
    first caller received.
    """
    access_token, ttl = app_tokens.mint_app_token(
        member,
        app,
        settings,
        token_version=row.token_version,
        issued_at=_epoch(row.issued_at),
        jti=str(row.id),
    )
    return IssuedTokens(
        member=member,
        access_token=access_token,
        expires_in=ttl,
        refresh_token=refresh_plain,
        refresh_expires_in=_seconds_until(row.expires_at),
    )


# --- Code exchange ----------------------------------------------------------------------


def _pkce_challenge(verifier: str) -> str:
    """RFC 7636 §4.2: ``BASE64URL(SHA256(code_verifier))`` without padding."""
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")


def exchange_code(
    db: Session,
    app: Application,
    *,
    code: str,
    redirect_uri: str,
    code_verifier: str | None = None,
    request: Request | None = None,
) -> IssuedTokens:
    """Redeem ``code`` for ``app``; return the access token, a fresh refresh-token family
    and the member.

    The row is claimed by an atomic ``UPDATE … WHERE used_at IS NULL`` before any check:
    with several API workers, exactly one concurrent exchange sees rowcount 1 and every
    other gets ``invalid_grant``. A code that fails a later check stays burnt — the failure
    path commits the claim along with its audit entry — so replaying it after a failed
    attempt does not work either. (The one exception is a 500 raised before that commit,
    which rolls the claim back with the rest of the request: nothing was audited, nothing
    was consumed.)

    Checks, in order, every one answering the same ``invalid_grant`` (the audit log has the
    reason): not expired; issued to the calling application; same ``redirect_uri``; SSO
    still enabled on the application; PKCE verifier matches the challenge bound to the code
    (a verifier presented for a code issued without a challenge is ignored); member present
    and not logged out since the code was issued (``token_version``). A disabled member is
    the documented ``403``.
    """
    _require_internal_secret()
    failure = partial(
        _audited_failure, db, app, action="sso.token_exchange_failed", request=request
    )

    code_hash = satellite.hash_secret(code)
    claimed = db.execute(
        update(SsoAuthorizationCode)
        .where(
            SsoAuthorizationCode.code_hash == code_hash,
            SsoAuthorizationCode.used_at.is_(None),
        )
        .values(used_at=clock.now())
    )
    if claimed.rowcount != 1:
        raise failure(reason="code_unknown_or_reused", error=_INVALID_CODE)

    row = db.execute(
        select(SsoAuthorizationCode).where(SsoAuthorizationCode.code_hash == code_hash)
    ).scalar_one()
    if clock.as_utc(row.expires_at) < clock.now():
        raise failure(reason="code_expired", error=_INVALID_CODE)
    if row.application_id != app.id:
        raise failure(reason="code_for_other_application", error=_INVALID_CODE)
    if row.redirect_uri != redirect_uri:
        raise failure(reason="redirect_uri_mismatch", error=_INVALID_CODE)
    if not app.sso_enabled:
        raise failure(reason="sso_disabled", error=_INVALID_CODE)
    if row.code_challenge is not None and (
        code_verifier is None
        or not hmac.compare_digest(_pkce_challenge(code_verifier), row.code_challenge)
    ):
        raise failure(reason="pkce_mismatch", error=_INVALID_CODE)

    member, problem = _member_problem(db, row.member_id, row.token_version)
    if problem is not None or member is None:
        error = _MEMBER_DISABLED if problem == "member_disabled" else _INVALID_CODE
        raise failure(reason=problem or "member_missing", error=error)

    refresh_plain, refresh_row = _issue_refresh_token(db, app, member)
    issued = _issued_tokens(member, app, refresh_row, refresh_plain)
    audit.record(
        db,
        actor_member_id=member.id,
        action="sso.token_issued",
        resource_type="application",
        resource_id=app.id,
        application_id=app.id,
        new_value={
            "family_id": str(refresh_row.family_id),
            "redirect_uri": row.redirect_uri,
            "pkce": row.code_challenge is not None,
        },
        request=request,
    )
    return issued


# --- Refresh tokens -----------------------------------------------------------------


def _derive_successor(previous_plain: str) -> str:
    """The refresh token that rotation issues after ``previous_plain``.

    Deterministic on purpose (see the module docstring): a replay inside the grace window
    must return the same successor as the first refresh did, and the database holds only
    hashes. HMAC-SHA256 keyed with ``INTERNAL_JWT_SECRET`` — unguessable without the key,
    and useless without the predecessor's plaintext, which is never stored either.
    """
    key = _require_internal_secret().encode("utf-8")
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
) -> tuple[str, SsoRefreshToken]:
    """Insert one refresh-token row; return ``(plaintext, row)``.

    A new family (code exchange) gets a random token, a fresh absolute expiry, and a
    ``family_id`` equal to the row's own ``id``: the root row is the family's lock anchor
    (:func:`_lock_family`). A rotation passes the derived ``plaintext`` and the inherited
    ``family_id`` / ``expires_at``, then links the predecessor to the inserted row
    (``replaced_by_id``).
    """
    plain = plaintext if plaintext is not None else secrets.token_urlsafe(48)
    now = clock.now()
    row_id = uuid.uuid4()
    row = SsoRefreshToken(
        id=row_id,
        token_hash=satellite.hash_secret(plain),
        application_id=app.id,
        member_id=member.id,
        family_id=family_id or row_id,
        token_version=member.token_version or DEFAULT_TOKEN_VERSION,
        issued_at=now,
        expires_at=expires_at
        if expires_at is not None
        else now + timedelta(seconds=settings.SSO_REFRESH_TOKEN_TTL_SECONDS),
    )
    db.add(row)
    db.flush()
    return plain, row


def _lock_family(db: Session, family_id: uuid.UUID) -> None:
    """Serialise the writers of one refresh-token family (``SELECT … FOR UPDATE``).

    Two refreshes of the same family — or a refresh racing a revocation — must not
    interleave between "read the row" and "consume / revoke it": the second transaction
    blocks here until the first commits, then re-reads and sees the committed state. A no-op
    on SQLite (the dialect does not render ``FOR UPDATE``), whose single writer already
    serialises.

    One row is locked, not the whole family: the root, whose ``id`` IS the ``family_id``
    (:func:`_issue_refresh_token`). The root lives as long as its family — every row shares
    its ``expires_at``, and the purge deletes revoked rows family by family — so a missing
    anchor means a dead family, which the caller's checks refuse anyway. The one exception:
    families created before this anchoring (random ``family_id``, no matching row) take no
    lock at all. They are at most ``SSO_REFRESH_TOKEN_TTL_SECONDS`` (30 days) old at
    deployment and lose only the serialisation of a concurrent rotation, not its atomic
    claim (``UPDATE … WHERE used_at IS NULL``).
    """
    db.execute(
        select(SsoRefreshToken.id).where(SsoRefreshToken.id == family_id).with_for_update()
    ).first()


def _revoke_family(db: Session, family_id: uuid.UUID, *, locked: bool = False) -> None:
    """Revoke every live row of the family; ``locked`` when the caller already holds
    :func:`_lock_family` (the refresh path), so the lock is not taken twice."""
    if not locked:
        _lock_family(db, family_id)
    db.execute(
        update(SsoRefreshToken)
        .where(SsoRefreshToken.family_id == family_id, SsoRefreshToken.revoked_at.is_(None))
        .values(revoked_at=clock.now())
    )


def _check_refresh_row(
    db: Session,
    app: Application,
    row: SsoRefreshToken,
    failure: Callable[..., AppError],
) -> Member:
    """The checks a presented refresh token must pass before it is rotated; returns the member.

    In this order: not revoked; not expired; issued to the calling application; SSO still
    enabled on it; then :func:`_member_problem` against the generation frozen on the row.
    From "SSO disabled" on, the failure also revokes the family: the token is not merely
    stale, the session must end.
    """
    if row.revoked_at is not None:
        raise failure(reason="refresh_revoked", row=row)
    if clock.as_utc(row.expires_at) < clock.now():
        raise failure(reason="refresh_expired", row=row)
    if row.application_id != app.id:
        raise failure(reason="refresh_for_other_application", row=row)
    if not app.sso_enabled:
        raise failure(reason="sso_disabled", row=row, revoke=True)

    member, problem = _member_problem(db, row.member_id, row.token_version)
    if problem is not None or member is None:
        raise failure(reason=problem or "member_missing", row=row, revoke=True)
    return member


def _grace_replay_successor(
    db: Session,
    app: Application,
    row: SsoRefreshToken,
    successor_plain: str,
    now: datetime,
    request: Request | None,
) -> SsoRefreshToken:
    """``row`` was already consumed: return its successor if this is a grace-window replay.

    The rotation claim blocked until the winner committed, so the winner's ``used_at`` and
    successor are visible once re-read. The re-read stays even though :func:`refresh_tokens`
    already read ``row`` after :func:`_lock_family`: where that lock is a no-op — SQLite,
    and families anterior to the lock anchor — the first read may predate the winner's
    commit, and a stale ``used_at IS NULL`` here would revoke a legitimate family. It costs
    one SELECT on this rare path only. The replay is legitimate only if the consumption is
    recent AND the successor is the one this token derives to — otherwise (or if anything
    is missing) the token is being replayed: revoke the family, loudly.
    """
    db.refresh(row)
    grace = timedelta(seconds=settings.SSO_REFRESH_REUSE_GRACE_SECONDS)
    successor = db.get(SsoRefreshToken, row.replaced_by_id) if row.replaced_by_id else None
    if (
        row.used_at is None
        or successor is None
        or now - clock.as_utc(row.used_at) > grace
        or successor.token_hash != satellite.hash_secret(successor_plain)
    ):
        raise _audited_failure(
            db,
            app,
            action="sso.refresh_reuse_detected",
            reason="refresh_replayed",
            error=_INVALID_REFRESH,
            request=request,
            row=row,
            revoke=True,
        )
    return successor


def refresh_tokens(
    db: Session,
    app: Application,
    *,
    refresh_token: str,
    request: Request | None = None,
) -> IssuedTokens:
    """``grant_type=refresh_token``: rotate ``refresh_token`` and mint a new access token.

    Every check answers the same ``invalid_grant`` (the audit log has the reason) — see
    :func:`_check_refresh_row` for the list. The family is locked before the checks and the
    row re-read under the lock, so a concurrent revocation or rotation that just committed
    is what gets checked, not a stale snapshot.

    Rotation is claimed atomically (``UPDATE … WHERE used_at IS NULL``): with several API
    workers, exactly one of two concurrent refreshes inserts the successor. The other one
    lands in the grace branch and returns the identical response; a replay past the grace
    window revokes the family (theft detection).
    """
    _require_internal_secret()
    failure = partial(
        _audited_failure,
        db,
        app,
        action="sso.refresh_failed",
        error=_INVALID_REFRESH,
        request=request,
    )

    row = db.execute(
        select(SsoRefreshToken).where(
            SsoRefreshToken.token_hash == satellite.hash_secret(refresh_token)
        )
    ).scalar_one_or_none()
    if row is None:
        raise failure(reason="refresh_unknown")
    _lock_family(db, row.family_id)
    db.refresh(row)
    member = _check_refresh_row(db, app, row, failure)

    successor_plain = _derive_successor(refresh_token)
    now = clock.now()
    # The claim only stamps ``used_at``; ``replaced_by_id`` is written AFTER the successor
    # row exists. Its self-referencing foreign key is not deferrable, so PostgreSQL checks it
    # at the end of each statement: pointing to a not-yet-inserted id would fail every
    # rotation with an IntegrityError (SQLite without foreign keys never noticed).
    claimed = db.execute(
        update(SsoRefreshToken)
        .where(SsoRefreshToken.id == row.id, SsoRefreshToken.used_at.is_(None))
        .values(used_at=now)
    )
    if claimed.rowcount == 1:
        _, successor = _issue_refresh_token(
            db,
            app,
            member,
            plaintext=successor_plain,
            family_id=row.family_id,
            expires_at=row.expires_at,
        )
        row.replaced_by_id = successor.id
        db.flush()
        # Routine (every access-token lifetime, i.e. hourly for an active session): one row
        # per (application, member) per day says « still using the app », failures, replays
        # and revocations are the events that are always written.
        audit.record_throttled(
            db,
            throttle_key=("sso.token_refreshed", app.id, member.id),
            actor_member_id=member.id,
            action="sso.token_refreshed",
            resource_type="application",
            resource_id=app.id,
            application_id=app.id,
            new_value={"family_id": str(row.family_id)},
            request=request,
        )
    else:
        successor = _grace_replay_successor(db, app, row, successor_plain, now, request)

    return _issued_tokens(member, app, successor, successor_plain)


def revoke_refresh_token(
    db: Session, app: Application, *, token: str, request: Request | None = None
) -> None:
    """``POST /sso/revoke`` (RFC 7009): revoke the family ``token`` belongs to.

    Always succeeds from the caller's point of view — unknown, foreign, expired or already
    revoked tokens are silently ignored (no validity oracle). Only a token issued to the
    calling application can revoke anything.
    """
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


# --- Housekeeping (operator / scheduled, never per request) ---------------------------


def purge_stale(db: Session) -> int:
    """Delete spent authorization codes and dead refresh-token rows; return the row count.

    Codes: anything expired for more than :data:`_PURGE_AFTER`. Refresh tokens: expired
    families and rows revoked longer ago than the reuse grace window. Consumed (``used_at``)
    rows of a live family are deliberately KEPT until it expires: they are what lets a late
    replay be recognised and revoke the family. Flushes only — the caller owns the
    transaction (the hourly sweep in main.py commits).
    """
    now = clock.now()
    codes = db.execute(
        delete(SsoAuthorizationCode).where(SsoAuthorizationCode.expires_at < now - _PURGE_AFTER)
    )
    cutoff = now - timedelta(seconds=settings.SSO_REFRESH_REUSE_GRACE_SECONDS)
    tokens = db.execute(
        delete(SsoRefreshToken).where(
            or_(SsoRefreshToken.expires_at < cutoff, SsoRefreshToken.revoked_at < cutoff)
        )
    )
    return codes.rowcount + tokens.rowcount


def revoke_all_refresh_tokens(db: Session) -> int:
    """Revoke every live refresh token of every satellite; return how many were revoked.

    The incident response to a suspected leak of the refresh-token table or of
    ``INTERNAL_JWT_SECRET``: every satellite session ends at its next refresh (the access
    tokens still in flight die at their ``exp`` at the latest, or at once if the secret is
    rotated too). Audited without an actor — it is an operator command, not a request.
    Flushes only — the caller owns the transaction.
    """
    result = db.execute(
        update(SsoRefreshToken)
        .where(SsoRefreshToken.revoked_at.is_(None))
        .values(revoked_at=clock.now())
    )
    audit.record(
        db,
        actor_member_id=None,
        action="sso.all_tokens_revoked",
        resource_type="sso_refresh_token",
        new_value={"count": result.rowcount},
    )
    return result.rowcount


# --- Introspection ----------------------------------------------------------------------


def resolve_app_token(db: Session, app: Application, token: str) -> tuple[Member, dict[str, Any]]:
    """The member a per-app user token still opens a session for, with the verified claims.

    The one resolver behind introspection and the Bearer-authenticated external routes
    (auth/ext_deps.py ``get_ext_member``), so both refuse the same tokens, raising
    :class:`AppTokenRejected`: SSO disabled on the application (``sso_disabled``); token
    forged, expired or minted for another application (``token_invalid``); then
    :func:`_member_problem` against the ``tv`` claim — member gone or disabled, session
    generation overtaken by a logout or a disablement. A missing signing key is not a
    rejection but the named 500 (:func:`_require_internal_secret`).
    """
    _require_internal_secret()
    if not app.sso_enabled:
        raise AppTokenRejected("sso_disabled")
    try:
        claims = app_tokens.verify_app_token(token, app.code, settings)
        member_id = uuid.UUID(claims["sub"])
    except (app_tokens.AppTokenError, ValueError, TypeError) as exc:
        raise AppTokenRejected("token_invalid") from exc
    # Same rule as check_token_version for admin sessions: a token without ``tv`` predates
    # the claim and counts as the default generation.
    member, problem = _member_problem(db, member_id, claims.get("tv", DEFAULT_TOKEN_VERSION))
    if problem is not None or member is None:
        raise AppTokenRejected(problem or "member_missing")
    return member, claims


def introspect(
    db: Session, app: Application, token: str, request: Request | None = None
) -> SsoIntrospectResponse:
    """RFC 7662-style introspection: always a 200, ``{"active": false}`` on any failure.

    The flat inactive answer (no cause) keeps the endpoint from acting as a validity
    oracle; the caller's fix is the same regardless — send the user back through
    ``/authorize``. Re-reading the member and the application here is what makes
    deactivation — and logout, through the ``tv`` claim compared to ``token_version`` —
    bite within one introspection interval. The one non-200: a missing signing key is a
    server misconfiguration (500), not an inactive token.
    """
    try:
        member, claims = resolve_app_token(db, app, token)
    except AppTokenRejected as exc:
        # Deduped: satellites re-introspect on an interval, so a single stale token would
        # otherwise write one failure row per poll, indefinitely.
        audit.record_deduped(
            db,
            actor_member_id=None,
            action="sso.introspection_failed",
            resource_type="application",
            resource_id=app.id,
            application_id=app.id,
            new_value={"reason": exc.reason},
            request=request,
        )
        return SsoIntrospectResponse(active=False)

    permissions, is_superadmin = rbac.effective_permissions_for_app(db, member.id, app)
    return SsoIntrospectResponse(
        active=True,
        member_id=member.id,
        email=member.email,
        display_name=member.display_label,
        first_name=member.first_name,
        last_name=member.last_name,
        status=member.status,
        permissions=sorted(permissions),
        is_superadmin=is_superadmin,
        exp=claims["exp"],
        app_code=app.code,
    )
