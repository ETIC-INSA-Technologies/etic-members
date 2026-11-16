"""Refresh tokens: rotation, grace window, theft detection, revocation, purge.

The access token stays a stateless one-hour JWT (test_sso.py covers it); what is tested
here is the stateful refresh-token family that renews it server-to-server, and everything
that must cut it: logout (token_version bump), disablement, revocation, expiry, replay.
"""

from __future__ import annotations

import importlib.util
import sys
import threading
import time
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from app.auth import app_tokens, satellite
from app.core.config import PLACEHOLDER_SECRETS, settings
from app.core.db import SessionLocal
from app.core.errors import AppError
from app.models import Application, Base, Log, Member, SsoAuthorizationCode, SsoRefreshToken
from app.services import sso as sso_service
from tests.conftest import (
    REDIRECT,
    SSO_INTERNAL_SECRET,
    app_headers,
    audit_actions,
    auth_headers,
)
from tests.test_sso import assert_journal_holds_none_of, introspect, obtain_code, redeem

pytestmark = pytest.mark.usefixtures("sso_secrets")


def refresh(client, app, secret, token):
    return client.post(
        "/api/ext/v1/sso/token",
        json={"grant_type": "refresh_token", "refresh_token": token},
        headers=app_headers(app, secret),
    )


def revoke(client, app, secret, token):
    return client.post(
        "/api/ext/v1/sso/revoke", json={"token": token}, headers=app_headers(app, secret)
    )


def login(client, make_member, app, secret, **member_kwargs):
    """Full code exchange; returns ``(member, token body)``."""
    member = make_member(**member_kwargs)
    resp = redeem(client, app, secret, obtain_code(client, member, app_code=app.code))
    assert resp.status_code == 200, resp.text
    return member, resp.json()


def rows() -> list[SsoRefreshToken]:
    session = SessionLocal()
    try:
        return session.query(SsoRefreshToken).order_by(SsoRefreshToken.issued_at).all()
    finally:
        session.close()


def _set(row_filter, **values) -> None:
    session = SessionLocal()
    try:
        for row in session.query(SsoRefreshToken).filter_by(**row_filter).all():
            for key, value in values.items():
                setattr(row, key, value)
        session.commit()
    finally:
        session.close()


# --- Exchange ----------------------------------------------------------------------


def test_exchange_returns_a_refresh_token_and_keeps_the_legacy_body(client, make_member, make_app):
    app, secret = make_app()
    member = make_member()
    # Legacy body: no grant_type at all — the contract satellites were built on.
    resp = redeem(client, app, secret, obtain_code(client, member))
    assert resp.status_code == 200
    body = resp.json()
    assert body["token_type"] == "Bearer"
    assert body["expires_in"] == settings.APP_TOKEN_TTL_SECONDS
    assert body["refresh_token"]
    assert body["refresh_expires_in"] == settings.SSO_REFRESH_TOKEN_TTL_SECONDS
    assert body["member"]["id"] == str(member.id)

    (row,) = rows()
    assert row.member_id == member.id and row.application_id == app.id
    assert row.used_at is None and row.revoked_at is None
    assert row.token_hash != body["refresh_token"]  # hashed at rest
    assert row.token_version == 1

    # Explicit grant_type: same thing.
    resp = client.post(
        "/api/ext/v1/sso/token",
        json={
            "grant_type": "authorization_code",
            "code": obtain_code(client, member),
            "redirect_uri": REDIRECT,
        },
        headers=app_headers(app, secret),
    )
    assert resp.status_code == 200 and resp.json()["refresh_token"]


def test_token_request_shape_is_validated(client, make_app):
    app, secret = make_app()
    headers = app_headers(app, secret)
    # authorization_code without a code / refresh_token without a token: 422, not a 400.
    assert client.post("/api/ext/v1/sso/token", json={}, headers=headers).status_code == 422
    resp = client.post(
        "/api/ext/v1/sso/token", json={"grant_type": "refresh_token"}, headers=headers
    )
    assert resp.status_code == 422
    resp = client.post(
        "/api/ext/v1/sso/token",
        json={"grant_type": "authorization_code", "refresh_token": "x"},
        headers=headers,
    )
    assert resp.status_code == 422
    # grant_type inferred from the body when absent.
    resp = client.post("/api/ext/v1/sso/token", json={"refresh_token": "nope"}, headers=headers)
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_grant"


# --- Nominal refresh ------------------------------------------------------------------


def test_refresh_rotates_and_mints_a_valid_access_token(client, make_member, make_app):
    app, secret = make_app()
    member, first = login(client, make_member, app, secret)

    resp = refresh(client, app, secret, first["refresh_token"])
    assert resp.status_code == 200, resp.text
    second = resp.json()
    assert second["access_token"] != first["access_token"]
    assert second["refresh_token"] != first["refresh_token"]
    assert second["expires_in"] == settings.APP_TOKEN_TTL_SECONDS
    assert 0 < second["refresh_expires_in"] <= settings.SSO_REFRESH_TOKEN_TTL_SECONDS
    assert second["member"]["id"] == str(member.id)

    # The new access token is a real one.
    data = introspect(client, app, secret, second["access_token"]).json()
    assert data["active"] is True and data["member_id"] == str(member.id)

    old, new = rows()
    assert old.used_at is not None and old.replaced_by_id == new.id
    assert new.used_at is None and new.family_id == old.family_id
    assert new.expires_at == old.expires_at  # absolute family expiry, not extended
    assert "sso.token_refreshed" in audit_actions()

    # And the chain continues.
    third = refresh(client, app, secret, second["refresh_token"])
    assert third.status_code == 200
    assert len(rows()) == 3


def test_refresh_reuse_inside_grace_window_returns_the_same_response(client, make_member, make_app):
    """Two parallel requests of one browser tab carry the same old token: the second one
    must get exactly what the first got — same access token, same new refresh token — and
    nothing must be revoked. This is the classic rotation trap; the grace window is
    what keeps a legitimate user logged in."""
    app, secret = make_app()
    _member, first = login(client, make_member, app, secret)

    a = refresh(client, app, secret, first["refresh_token"])
    b = refresh(client, app, secret, first["refresh_token"])
    assert a.status_code == 200 and b.status_code == 200
    assert a.json()["access_token"] == b.json()["access_token"]
    assert a.json()["refresh_token"] == b.json()["refresh_token"]

    assert len(rows()) == 2  # no third row minted by the replay
    assert all(r.revoked_at is None for r in rows())
    assert "sso.refresh_reuse_detected" not in audit_actions()

    # The shared successor is usable by whoever won the cookie race.
    assert refresh(client, app, secret, a.json()["refresh_token"]).status_code == 200


def test_refresh_reuse_outside_grace_window_revokes_the_whole_family(client, make_member, make_app):
    app, secret = make_app()
    _member, first = login(client, make_member, app, secret)
    second = refresh(client, app, secret, first["refresh_token"]).json()
    third = refresh(client, app, secret, second["refresh_token"]).json()

    # Push the first rotation past the grace window, then replay the first token (theft).
    (old, *_rest) = rows()
    _set(
        {"id": old.id},
        used_at=datetime.now(UTC) - timedelta(seconds=settings.SSO_REFRESH_REUSE_GRACE_SECONDS + 5),
    )
    resp = refresh(client, app, secret, first["refresh_token"])
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_grant"

    assert all(r.revoked_at is not None for r in rows())
    assert "sso.refresh_reuse_detected" in audit_actions()
    # Even the most recent (legitimate) token is dead: the family is gone.
    resp = refresh(client, app, secret, third["refresh_token"])
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_grant"


# --- Uniform invalid_grant --------------------------------------------------------------


def _assert_invalid_grant(resp) -> None:
    assert resp.status_code == 400, resp.text
    assert resp.json()["error"]["code"] == "invalid_grant"
    assert resp.json()["error"]["message"] == (
        "Jeton de rafraîchissement invalide, expiré ou révoqué."
    )


def test_refresh_refuses_unknown_and_foreign_tokens(client, make_member, make_app):
    app, secret = make_app("cave")
    other, other_secret = make_app("autreapp")
    _member, first = login(client, make_member, app, secret)

    _assert_invalid_grant(refresh(client, app, secret, "no-such-token"))
    _assert_invalid_grant(refresh(client, other, other_secret, first["refresh_token"]))
    # The foreign attempt did not consume the token for its rightful owner.
    assert refresh(client, app, secret, first["refresh_token"]).status_code == 200


def test_refresh_refuses_expired_token(client, make_member, make_app):
    app, secret = make_app()
    _member, first = login(client, make_member, app, secret)
    _set({}, expires_at=datetime.now(UTC) - timedelta(seconds=1))
    _assert_invalid_grant(refresh(client, app, secret, first["refresh_token"]))


def test_refresh_refuses_disabled_member(client, make_member, make_app):
    app, secret = make_app()
    member, first = login(client, make_member, app, secret)
    session = SessionLocal()
    try:
        session.get(Member, member.id).status = "disabled"
        session.commit()
    finally:
        session.close()
    _assert_invalid_grant(refresh(client, app, secret, first["refresh_token"]))


def test_admin_logout_cuts_satellite_sessions(client, make_member, make_app):
    """``POST /api/v1/auth/logout`` bumps ``token_version``; the family snapshot no longer
    matches, so the next refresh fails — no new mechanism needed."""
    app, secret = make_app()
    member, first = login(client, make_member, app, secret)
    resp = client.post("/api/v1/auth/logout", headers=auth_headers(member.google_sub, member.email))
    assert resp.status_code == 204
    _assert_invalid_grant(refresh(client, app, secret, first["refresh_token"]))
    assert all(r.revoked_at is not None for r in rows())


def test_admin_logout_cuts_refreshed_access_token_at_introspection(client, make_member, make_app):
    """A token minted by a refresh carries the successor row's ``tv``: the logout makes it
    inactive at once, not only at the next refresh."""
    app, secret = make_app()
    member, first = login(client, make_member, app, secret)
    refreshed = refresh(client, app, secret, first["refresh_token"]).json()
    assert introspect(client, app, secret, refreshed["access_token"]).json()["active"] is True

    resp = client.post("/api/v1/auth/logout", headers=auth_headers(member.google_sub, member.email))
    assert resp.status_code == 204
    assert introspect(client, app, secret, refreshed["access_token"]).json() == {"active": False}


def test_refresh_refuses_when_sso_is_disabled_on_the_app(client, make_member, make_app):
    app, secret = make_app()
    _member, first = login(client, make_member, app, secret)
    session = SessionLocal()
    try:
        session.get(Application, app.id).sso_enabled = False
        session.commit()
    finally:
        session.close()
    _assert_invalid_grant(refresh(client, app, secret, first["refresh_token"]))


def _refresh_failures() -> list[Log]:
    session = SessionLocal()
    try:
        return (
            session.query(Log).filter_by(action="sso.refresh_failed").order_by(Log.created_at).all()
        )
    finally:
        session.close()


def test_failed_refreshes_are_audited_with_their_reason(client, make_member, make_app):
    """One row per (app, reason, family) inside the dedup window — a satellite retrying an
    expired token in a loop does not flood the journal — but distinct reasons are each
    traced."""
    app, secret = make_app()
    _member, first = login(client, make_member, app, secret)
    _set({}, expires_at=datetime.now(UTC) - timedelta(seconds=1))
    for _ in range(3):
        refresh(client, app, secret, first["refresh_token"])
    (entry,) = _refresh_failures()
    assert entry.new_value["reason"] == "refresh_expired"
    assert entry.application_id == app.id

    refresh(client, app, secret, "no-such-token")
    assert [e.new_value["reason"] for e in _refresh_failures()] == [
        "refresh_expired",
        "refresh_unknown",
    ]


def test_refresh_without_internal_secret_is_server_misconfigured(
    client, make_member, make_app, monkeypatch
):
    app, secret = make_app()
    _member, first = login(client, make_member, app, secret)
    monkeypatch.setattr(settings, "INTERNAL_JWT_SECRET", "")
    resp = refresh(client, app, secret, first["refresh_token"])
    assert resp.status_code == 500
    assert resp.json()["error"]["code"] == "server_misconfigured"
    assert _refresh_failures() == []
    # Nothing was consumed nor revoked: the token still works once the key is back.
    monkeypatch.setattr(settings, "INTERNAL_JWT_SECRET", SSO_INTERNAL_SECRET)
    assert refresh(client, app, secret, first["refresh_token"]).status_code == 200


# --- Revocation -----------------------------------------------------------------------


def test_revoke_is_always_200_and_kills_the_family(client, make_member, make_app):
    app, secret = make_app()
    _member, first = login(client, make_member, app, secret)
    second = refresh(client, app, secret, first["refresh_token"]).json()

    assert revoke(client, app, secret, "unknown-token").status_code == 200
    assert revoke(client, app, secret, second["refresh_token"]).status_code == 200
    assert revoke(client, app, secret, second["refresh_token"]).status_code == 200  # again
    assert all(r.revoked_at is not None for r in rows())
    assert "sso.token_revoked" not in audit_actions()  # a logout is not journaled

    _assert_invalid_grant(refresh(client, app, secret, second["refresh_token"]))


def test_revoke_ignores_another_applications_token(client, make_member, make_app):
    app, secret = make_app("cave")
    other, other_secret = make_app("autreapp")
    _member, first = login(client, make_member, app, secret)
    assert revoke(client, other, other_secret, first["refresh_token"]).status_code == 200
    assert all(r.revoked_at is None for r in rows())
    assert refresh(client, app, secret, first["refresh_token"]).status_code == 200


def test_revoke_requires_app_credentials_and_is_rate_limited(client, make_app):
    app, _secret = make_app()
    assert client.post("/api/ext/v1/sso/revoke", json={"token": "x"}).status_code == 401
    statuses = [revoke(client, app, "wrong-secret", "x").status_code for _ in range(35)]
    assert 429 in statuses


# --- Housekeeping: purge and global revocation ----------------------------------------


def test_purge_removes_expired_and_long_revoked_rows_only(client, make_member, make_app):
    app, secret = make_app()
    _m1, expired = login(client, make_member, app, secret)
    _m2, revoked = login(client, make_member, app, secret)
    _m3, live = login(client, make_member, app, secret)
    live_second = refresh(client, app, secret, live["refresh_token"]).json()
    assert len(rows()) == 4

    grace = timedelta(seconds=settings.SSO_REFRESH_REUSE_GRACE_SECONDS + 5)
    session = SessionLocal()
    try:
        for row in session.query(SsoRefreshToken).all():
            if row.token_hash == satellite.hash_secret(expired["refresh_token"]):
                row.expires_at = datetime.now(UTC) - grace
            elif row.token_hash == satellite.hash_secret(revoked["refresh_token"]):
                row.revoked_at = datetime.now(UTC) - grace
        # The three spent codes: one expired long enough ago to be swept, two not yet.
        stale_code = session.query(SsoAuthorizationCode).first()
        stale_code.expires_at = datetime.now(UTC) - timedelta(hours=2)
        session.commit()

        assert sso_service.purge_stale(session) == 3  # 2 refresh rows + 1 code
        session.commit()
        assert session.query(SsoAuthorizationCode).count() == 2
    finally:
        session.close()

    remaining = rows()
    assert len(remaining) == 2  # the live family: consumed + current
    assert {r.family_id for r in remaining} == {remaining[0].family_id}
    # Consumed rows are kept (replay detection needs them), only dead ones are gone.
    assert sum(1 for r in remaining if r.used_at is not None) == 1
    assert refresh(client, app, secret, live_second["refresh_token"]).status_code == 200


def test_purge_is_not_run_per_request(client, make_member, make_app):
    """Housekeeping belongs to the hourly sweep, not to the request path: an exchange or a
    refresh leaves dead rows where they are."""
    app, secret = make_app()
    _m1, dead = login(client, make_member, app, secret)
    _m2, live = login(client, make_member, app, secret)
    _set(
        {"token_hash": satellite.hash_secret(dead["refresh_token"])},
        expires_at=datetime.now(UTC) - timedelta(days=1),
    )
    assert refresh(client, app, secret, live["refresh_token"]).status_code == 200
    assert redeem(client, app, secret, obtain_code(client, make_member())).status_code == 200
    assert len(rows()) == 4  # dead, live (consumed), live successor, new family


def test_revoke_all_refresh_tokens_ends_every_satellite_session(client, make_member, make_app):
    app, secret = make_app("cave")
    other, other_secret = make_app("autreapp")
    _m1, first = login(client, make_member, app, secret)
    _m2, second = login(client, make_member, other, other_secret)
    _m3, already = login(client, make_member, app, secret)
    assert revoke(client, app, secret, already["refresh_token"]).status_code == 200

    session = SessionLocal()
    try:
        assert sso_service.revoke_all_refresh_tokens(session) == 2  # not the one already dead
        session.commit()
        entry = session.query(Log).filter_by(action="sso.all_tokens_revoked").one()
        assert entry.actor_member_id is None and entry.new_value == {"count": 2}
        assert sso_service.revoke_all_refresh_tokens(session) == 0  # idempotent
    finally:
        session.close()

    assert all(r.revoked_at is not None for r in rows())
    _assert_invalid_grant(refresh(client, app, secret, first["refresh_token"]))
    _assert_invalid_grant(refresh(client, other, other_secret, second["refresh_token"]))


def test_a_new_family_is_anchored_on_its_root_row(client, make_member, make_app):
    """``family_id`` of a new family IS the root row's ``id``: the one row _lock_family
    locks. Rotations inherit it."""
    app, secret = make_app()
    _member, first = login(client, make_member, app, secret)
    (root,) = rows()
    assert root.family_id == root.id
    assert refresh(client, app, secret, first["refresh_token"]).status_code == 200
    _root, successor = rows()
    assert successor.family_id == root.id and successor.id != root.id


def test_a_family_without_anchor_row_still_rotates_and_revokes(client, make_member, make_app):
    """Families created before the anchoring carry a random ``family_id`` that matches no
    row: the lock is simply not taken, rotation and revocation work as before."""
    app, secret = make_app()
    _member, first = login(client, make_member, app, secret)
    legacy_family = uuid.uuid4()
    _set({}, family_id=legacy_family)

    resp = refresh(client, app, secret, first["refresh_token"])
    assert resp.status_code == 200, resp.text
    assert {r.family_id for r in rows()} == {legacy_family}
    assert revoke(client, app, secret, resp.json()["refresh_token"]).status_code == 200
    assert all(r.revoked_at is not None for r in rows())


def test_family_lock_is_taken_on_the_rotation_path(client, make_member, make_app, monkeypatch):
    """The lock itself is a no-op on SQLite; what can be asserted is that the rotation and
    the revocation both go through it, on the row's family, before they write."""
    app, secret = make_app()
    _member, first = login(client, make_member, app, secret)
    (row,) = rows()
    locked: list = []
    original = sso_service._lock_family
    monkeypatch.setattr(
        sso_service, "_lock_family", lambda db, fid: (locked.append(fid), original(db, fid))
    )
    assert refresh(client, app, secret, first["refresh_token"]).status_code == 200
    assert revoke(client, app, secret, first["refresh_token"]).status_code == 200
    assert locked == [row.family_id, row.family_id]


def test_service_level_failures_raise_app_error_not_runtime_error(make_member, make_app, client):
    """Callers outside the request path (the sweep, an operator command) get the same typed
    error as the API: no bare RuntimeError to catch."""
    app, secret = make_app()
    _member, first = login(client, make_member, app, secret)
    session = SessionLocal()
    try:
        app_row = session.get(Application, app.id)
        with pytest.raises(AppError) as exc:
            sso_service.refresh_tokens(session, app_row, refresh_token="unknown")
        assert exc.value.code == "invalid_grant"
        with pytest.raises(AppError) as exc:
            sso_service.exchange_code(session, app_row, code="unknown", redirect_uri=REDIRECT)
        assert exc.value.code == "invalid_grant"
    finally:
        session.close()
    assert refresh(client, app, secret, first["refresh_token"]).status_code == 200


# --- Revoked application, vanished member -----------------------------------------------


def _set_application(app_id, **values) -> None:
    session = SessionLocal()
    try:
        row = session.get(Application, app_id)
        for key, value in values.items():
            setattr(row, key, value)
        session.commit()
    finally:
        session.close()


def test_revoked_application_is_403_on_every_endpoint_and_its_rows_are_left_untouched(
    client, make_member, make_app
):
    """Revocation bites at application authentication (``require_application``), before any
    grant logic runs: a revoked satellite gets the documented 403 « Application révoquée »
    on refresh, introspection and revoke alike — not ``invalid_grant``, not ``active:
    false`` — and nothing is consumed, revoked or audited as an SSO failure. Re-activating
    the application therefore restores every session as it was."""
    app, secret = make_app()
    _member, first = login(client, make_member, app, secret)
    _set_application(app.id, is_active=False)

    for resp in (
        refresh(client, app, secret, first["refresh_token"]),
        introspect(client, app, secret, first["access_token"]),
        revoke(client, app, secret, first["refresh_token"]),
    ):
        assert resp.status_code == 403, resp.text
        assert resp.json()["error"] == {
            "code": "application_revoked",
            "message": "Application révoquée.",
            "details": {},
        }
    (row,) = rows()
    assert row.used_at is None and row.revoked_at is None
    assert not {a for a in audit_actions() if a.startswith("sso.") and a.endswith("_failed")}

    _set_application(app.id, is_active=True)
    assert refresh(client, app, secret, first["refresh_token"]).status_code == 200
    assert introspect(client, app, secret, first["access_token"]).json()["active"] is True


# --- Placeholder signing key ----------------------------------------------------------------


@pytest.mark.parametrize("placeholder", sorted(PLACEHOLDER_SECRETS) + [" Change-Me "])
def test_placeholder_internal_secret_is_refused_by_mint_exchange_refresh_and_introspect(
    client, make_member, make_app, monkeypatch, placeholder
):
    """``change-me`` (in any spelling of ``.env.example``'s placeholders, whatever the case
    or surrounding spaces) is a public value: minting raises, and every HTTP entry point
    that needs the key is the named 500 — with nothing consumed, revoked or audited as an
    SSO failure, so the flow resumes once the key is set."""
    app, secret = make_app()
    member, first = login(client, make_member, app, secret)
    code = obtain_code(client, member, app_code=app.code)
    monkeypatch.setattr(settings, "INTERNAL_JWT_SECRET", placeholder)

    with pytest.raises(app_tokens.InternalSecretUnavailable, match="placeholder"):
        app_tokens.mint_app_token(member, app, settings, token_version=1)
    for resp in (
        redeem(client, app, secret, code),
        refresh(client, app, secret, first["refresh_token"]),
        introspect(client, app, secret, first["access_token"]),
    ):
        assert resp.status_code == 500, resp.text
        assert resp.json()["error"]["code"] == "server_misconfigured"
    assert not {a for a in audit_actions() if a.endswith("_failed")}

    monkeypatch.setattr(settings, "INTERNAL_JWT_SECRET", SSO_INTERNAL_SECRET)
    assert redeem(client, app, secret, code).status_code == 200
    assert refresh(client, app, secret, first["refresh_token"]).status_code == 200
    assert introspect(client, app, secret, first["access_token"]).json()["active"] is True


# --- Real concurrency: two connections, two threads ------------------------------------------
#
# The suite's engine is one shared in-memory connection (StaticPool): two sessions on it are
# one transaction, which cannot show a race. These tests build a file-backed SQLite database
# with a connection per thread, so the winner's open transaction really holds the write lock
# while the loser issues its claim (SQLite serialises writers; the loser's UPDATE waits on
# the busy timeout, then runs against the committed state).


def _isolated_database(tmp_path) -> tuple[sessionmaker, uuid.UUID, uuid.UUID]:
    """A fresh schema in ``tmp_path`` with one member and one SSO application; returns
    ``(session factory, member id, application id)``."""
    engine = create_engine(f"sqlite:///{tmp_path / 'sso-race.db'}", future=True)

    @event.listens_for(engine, "connect")
    def _foreign_keys(dbapi_connection, _record) -> None:
        dbapi_connection.execute("PRAGMA foreign_keys=ON")

    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)
    with factory() as session:
        member = Member(
            google_sub="sub-race",
            email="race@etic-insa.com",
            email_verified=True,
            first_name="Race",
            last_name="Runner",
        )
        app = Application(
            code="cave",
            name="Cave",
            is_active=True,
            sso_enabled=True,
            redirect_uris=REDIRECT,
            secret_hash=satellite.hash_secret("race-secret"),
        )
        session.add_all([member, app])
        session.commit()
        return factory, member.id, app.id


def _race(factory, app_id, call, monkeypatch) -> list:
    """Run ``call(session, app)`` in two threads on two connections; return both outcomes
    (an ``IssuedTokens`` or the ``AppError`` raised).

    The first thread to reach ``_issue_refresh_token`` — i.e. the one whose claim won — is
    held inside its open transaction for half a second; the second thread only starts once
    the first is held, so its claim is issued against a locked database and waits for the
    winner's commit. Should the loser ever be late (a starved thread), the assertions still
    hold — the race then degrades to the sequential case."""
    original = sso_service._issue_refresh_token
    winner_held = threading.Event()
    first_call = threading.Lock()
    seen_first = [False]

    def held_issue(*args, **kwargs):
        with first_call:
            is_first = not seen_first[0]
            seen_first[0] = True
        if is_first:
            winner_held.set()
            time.sleep(0.5)
        return original(*args, **kwargs)

    monkeypatch.setattr(sso_service, "_issue_refresh_token", held_issue)
    outcomes: list = [None, None]
    finished: list = [None, None]

    def run(index: int) -> None:
        if index == 1:
            assert winner_held.wait(5), "the first thread never reached its claim"
        with factory() as session:
            app = session.get(Application, app_id)
            try:
                outcomes[index] = call(session, app)
                session.commit()
            except AppError as exc:
                outcomes[index] = exc
            finished[index] = time.monotonic()

    started = time.monotonic()
    threads = [threading.Thread(target=run, args=(i,)) for i in (0, 1)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(15)
    assert all(not t.is_alive() for t in threads), "a racing thread is still running"
    # The loser could only finish once the winner's transaction (held ~0.5 s) committed:
    # its claim really waited on the database lock instead of reading a stale snapshot.
    assert finished[1] - started >= 0.45, "the second claim did not wait for the first"
    return outcomes


def _journal(factory) -> list[tuple[str, str | None]]:
    with factory() as session:
        return [
            (log.action, (log.new_value or {}).get("reason"))
            for log in session.query(Log).order_by(Log.created_at).all()
        ]


def test_concurrent_exchanges_of_one_code_have_exactly_one_winner(tmp_path, monkeypatch):
    factory, member_id, app_id = _isolated_database(tmp_path)
    with factory() as session:
        _app, url = sso_service.issue_authorization_code(
            session,
            session.get(Member, member_id),
            app_code="cave",
            redirect_uri=REDIRECT,
            state="state-0123456789abcdef",
        )
        session.commit()
    code = parse_qs(urlsplit(url).query)["code"][0]

    outcomes = _race(
        factory,
        app_id,
        lambda session, app: sso_service.exchange_code(
            session, app, code=code, redirect_uri=REDIRECT
        ),
        monkeypatch,
    )
    winners = [o for o in outcomes if isinstance(o, sso_service.IssuedTokens)]
    losers = [o for o in outcomes if isinstance(o, AppError)]
    assert len(winners) == 1 and len(losers) == 1, outcomes
    assert losers[0].code == "invalid_grant"
    with factory() as session:
        assert session.query(SsoRefreshToken).count() == 1  # one family, not two
        assert session.query(SsoAuthorizationCode).one().used_at is not None
    assert _journal(factory) == [
        ("sso.token_issued", None),
        ("sso.token_exchange_failed", "code_unknown_or_reused"),
    ]


def test_concurrent_refreshes_of_one_token_yield_one_successor_and_the_same_response(
    tmp_path, monkeypatch
):
    factory, member_id, app_id = _isolated_database(tmp_path)
    with factory() as session:
        member = session.get(Member, member_id)
        app = session.get(Application, app_id)
        _app, url = sso_service.issue_authorization_code(
            session, member, app_code="cave", redirect_uri=REDIRECT, state="state-0123456789abcdef"
        )
        code = parse_qs(urlsplit(url).query)["code"][0]
        first = sso_service.exchange_code(session, app, code=code, redirect_uri=REDIRECT)
        session.commit()

    outcomes = _race(
        factory,
        app_id,
        lambda session, app: sso_service.refresh_tokens(
            session, app, refresh_token=first.refresh_token
        ),
        monkeypatch,
    )
    assert all(isinstance(o, sso_service.IssuedTokens) for o in outcomes), outcomes
    a, b = outcomes
    assert a.access_token == b.access_token
    assert a.refresh_token == b.refresh_token
    assert a.refresh_token != first.refresh_token
    with factory() as session:
        family = session.query(SsoRefreshToken).all()
        assert len(family) == 2  # predecessor + ONE successor
        # Not ordered by ``issued_at``: both rows routinely share the same timestamp, and the
        # tie then came back in either order — the test failed one run in ten or so.
        (predecessor,) = [r for r in family if r.replaced_by_id is not None]
        (successor,) = [r for r in family if r is not predecessor]
        assert predecessor.replaced_by_id == successor.id
        assert all(r.revoked_at is None for r in family)
    assert _journal(factory) == [
        ("sso.token_issued", None),
        ("sso.token_refreshed", None),
    ]


def test_routine_refreshes_leave_one_trace_per_member_per_day(client, make_member, make_app):
    """A refresh happens every access-token lifetime: the journal keeps one
    ``sso.token_refreshed`` per (application, member) per day, not one per hour."""
    app, secret = make_app()
    _member, tokens = login(client, make_member, app, secret)
    for _ in range(3):
        resp = refresh(client, app, secret, tokens["refresh_token"])
        assert resp.status_code == 200, resp.text
        tokens = resp.json()
    assert audit_actions().count("sso.token_refreshed") == 1
    # A login is a single row too, carrying what the code was issued for.
    assert "sso.code_issued" not in audit_actions()
    session = SessionLocal()
    try:
        issued = session.query(Log).filter_by(action="sso.token_issued").one()
        assert issued.new_value["redirect_uri"] == REDIRECT
        assert "pkce" in issued.new_value
    finally:
        session.close()


# --- Operator command ---------------------------------------------------------------------


def _load_revoke_script():
    path = Path(__file__).resolve().parents[1] / "scripts" / "revoke_sso_sessions.py"
    spec = importlib.util.spec_from_file_location("revoke_sso_sessions", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_revoke_script_does_nothing_without_yes_and_then_ends_every_session(
    client, make_member, make_app, monkeypatch, capsys
):
    app, secret = make_app("cave")
    other, other_secret = make_app("autreapp")
    _m1, first = login(client, make_member, app, secret)
    _m2, second = login(client, make_member, other, other_secret)
    script = _load_revoke_script()
    assert script.SessionLocal is SessionLocal  # importing it binds to the same database

    monkeypatch.setattr(sys, "argv", ["revoke_sso_sessions.py"])
    assert script.main() == 2
    assert "Aucune session révoquée" in capsys.readouterr().out
    assert all(r.revoked_at is None for r in rows())

    monkeypatch.setattr(sys, "argv", ["revoke_sso_sessions.py", "--yes"])
    assert script.main() == 0
    assert capsys.readouterr().out.startswith("2 famille(s)")
    assert all(r.revoked_at is not None for r in rows())
    assert audit_actions().count("sso.all_tokens_revoked") == 1
    _assert_invalid_grant(refresh(client, app, secret, first["refresh_token"]))
    _assert_invalid_grant(refresh(client, other, other_secret, second["refresh_token"]))


# --- The journal never holds a secret --------------------------------------------------------


def test_no_secret_reaches_the_journal_over_a_whole_satellite_session(
    client, make_member, make_app
):
    """Issue, exchange, refresh, grace replay, late replay (theft), revoke, logout,
    introspection failure, code reuse: every journal row of the scenario is checked
    against every secret that transited — codes, refresh tokens, access tokens, the
    application secret — down to an 8-character prefix."""
    app, secret = make_app()
    member = make_member()
    code = obtain_code(client, member, app_code=app.code)
    first = redeem(client, app, secret, code).json()
    second = refresh(client, app, secret, first["refresh_token"]).json()
    replay = refresh(client, app, secret, first["refresh_token"]).json()  # inside the grace
    assert replay["refresh_token"] == second["refresh_token"]
    _set(
        {"token_hash": satellite.hash_secret(first["refresh_token"])},
        used_at=datetime.now(UTC) - timedelta(seconds=settings.SSO_REFRESH_REUSE_GRACE_SECONDS + 5),
    )
    _assert_invalid_grant(refresh(client, app, secret, first["refresh_token"]))  # theft

    second_code = obtain_code(client, member, app_code=app.code)
    third = redeem(client, app, secret, second_code).json()
    assert revoke(client, app, secret, third["refresh_token"]).status_code == 200
    resp = client.post("/api/v1/auth/logout", headers=auth_headers(member.google_sub, member.email))
    assert resp.status_code == 204
    assert introspect(client, app, secret, third["access_token"]).json() == {"active": False}
    assert redeem(client, app, secret, code).status_code == 400

    session = SessionLocal()
    try:
        logs = session.query(Log).all()
    finally:
        session.close()
    assert {log.action for log in logs} >= {
        "sso.token_issued",
        "sso.token_refreshed",
        "sso.refresh_reuse_detected",
        "sso.introspection_failed",
        "sso.token_exchange_failed",
    }
    assert_journal_holds_none_of(
        logs,
        code,
        second_code,
        secret,
        *(body["access_token"] for body in (first, second, third)),
        *(body["refresh_token"] for body in (first, second, third)),
    )
