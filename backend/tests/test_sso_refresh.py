"""Refresh tokens: rotation, grace window, theft detection, revocation, purge.

The access token stays a stateless one-hour JWT (test_sso.py covers it); what is tested
here is the stateful refresh-token family that renews it server-to-server, and everything
that must cut it: logout (token_version bump), disablement, revocation, expiry, replay.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from app.core.config import settings
from app.core.db import SessionLocal
from app.models import Application, Log, Member, SsoRefreshToken
from tests.conftest import REDIRECT, app_headers
from tests.test_sso import introspect, obtain_code, redeem

pytestmark = pytest.mark.usefixtures("_secrets")


@pytest.fixture()
def _secrets(monkeypatch):
    monkeypatch.setattr(settings, "INTERNAL_JWT_SECRET", "unit-test-internal-secret")
    monkeypatch.setattr(settings, "SESSION_SECRET", "unit-test-session-secret")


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


def audit_actions() -> list[str]:
    session = SessionLocal()
    try:
        return [log.action for log in session.query(Log).order_by(Log.created_at).all()]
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
    from tests.conftest import auth_headers

    app, secret = make_app()
    member, first = login(client, make_member, app, secret)
    resp = client.post("/api/v1/auth/logout", headers=auth_headers(member.google_sub, member.email))
    assert resp.status_code == 204
    _assert_invalid_grant(refresh(client, app, secret, first["refresh_token"]))
    assert all(r.revoked_at is not None for r in rows())


def test_admin_logout_cuts_refreshed_access_token_at_introspection(client, make_member, make_app):
    """A token minted by a refresh carries the successor row's ``tv``: the logout makes it
    inactive at once, not only at the next refresh."""
    from tests.conftest import auth_headers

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


def test_failed_refreshes_are_audited_with_their_reason(client, make_member, make_app):
    app, secret = make_app()
    _member, first = login(client, make_member, app, secret)
    _set({}, expires_at=datetime.now(UTC) - timedelta(seconds=1))
    refresh(client, app, secret, first["refresh_token"])
    session = SessionLocal()
    try:
        entry = session.query(Log).filter_by(action="sso.refresh_failed").one()
        assert entry.new_value["reason"] == "refresh_expired"
        assert entry.application_id == app.id
    finally:
        session.close()


# --- Revocation -----------------------------------------------------------------------


def test_revoke_is_always_200_and_kills_the_family(client, make_member, make_app):
    app, secret = make_app()
    _member, first = login(client, make_member, app, secret)
    second = refresh(client, app, secret, first["refresh_token"]).json()

    assert revoke(client, app, secret, "unknown-token").status_code == 200
    assert revoke(client, app, secret, second["refresh_token"]).status_code == 200
    assert revoke(client, app, secret, second["refresh_token"]).status_code == 200  # again
    assert all(r.revoked_at is not None for r in rows())
    assert audit_actions().count("sso.token_revoked") == 1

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


# --- Purge ----------------------------------------------------------------------------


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
        from app.auth import satellite

        for row in session.query(SsoRefreshToken).all():
            if row.token_hash == satellite.hash_secret(expired["refresh_token"]):
                row.expires_at = datetime.now(UTC) - grace
            elif row.token_hash == satellite.hash_secret(revoked["refresh_token"]):
                row.revoked_at = datetime.now(UTC) - grace
        session.commit()
    finally:
        session.close()

    # Any exchange or refresh sweeps.
    assert refresh(client, app, secret, live_second["refresh_token"]).status_code == 200
    remaining = rows()
    assert len(remaining) == 3  # the live family: consumed, consumed, current
    assert {r.family_id for r in remaining} == {remaining[0].family_id}
    # Consumed rows are kept (replay detection needs them), only dead ones are gone.
    assert sum(1 for r in remaining if r.used_at is not None) == 2
