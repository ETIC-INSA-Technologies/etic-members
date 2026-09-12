"""``PATCH /api/ext/v1/me`` — a satellite writes the member's HubSpot user id, once.

Authority model under test: the member's own SSO token (who is written) AND the
application's ``eticmembers.directory.link`` scope (who may relay a HubSpot identity).
Write-once, never overwritten, unique across members, audited with both actors.
"""

from __future__ import annotations

import pytest

from app.core.config import settings
from app.core.db import SessionLocal
from app.models import Log, Member
from tests.conftest import app_headers, attach_app_permission, auth_headers
from tests.test_sso import obtain_code, redeem

LINK = "eticmembers.directory.link"


@pytest.fixture(autouse=True)
def _secrets(monkeypatch):
    monkeypatch.setattr(settings, "INTERNAL_JWT_SECRET", "unit-test-internal-secret")
    monkeypatch.setattr(settings, "SESSION_SECRET", "unit-test-session-secret")


def login(client, make_member, app, secret, **member_kwargs):
    member = make_member(**member_kwargs)
    token = redeem(client, app, secret, obtain_code(client, member, app_code=app.code)).json()[
        "access_token"
    ]
    return member, token


def link(client, app, secret, token, hubspot_id):
    return client.patch(
        "/api/ext/v1/me",
        json={"hubspot_id": hubspot_id},
        headers={**app_headers(app, secret), "Authorization": f"Bearer {token}"},
    )


def stored(member_id) -> str | None:
    session = SessionLocal()
    try:
        return session.get(Member, member_id).hubspot_id
    finally:
        session.close()


def audit_rows(action: str) -> list[Log]:
    session = SessionLocal()
    try:
        return session.query(Log).filter_by(action=action).all()
    finally:
        session.close()


# --- Authority ---------------------------------------------------------------------------


def test_requires_user_token_of_the_calling_app(client, make_member, make_app):
    app, secret = make_app("cave")
    other, other_secret = make_app("autreapp")
    attach_app_permission(app, LINK)
    attach_app_permission(other, LINK)
    _member, token = login(client, make_member, app, secret)

    # No Bearer: application credentials alone never write this field.
    resp = client.patch(
        "/api/ext/v1/me", json={"hubspot_id": "1"}, headers=app_headers(app, secret)
    )
    assert resp.status_code == 401
    # Another application presenting this member's token: not its audience.
    assert link(client, other, other_secret, token, "1").status_code == 401


def test_requires_the_link_scope(client, make_member, make_app):
    app, secret = make_app()
    attach_app_permission(app, "eticmembers.directory.read")  # reading is not linking
    member, token = login(client, make_member, app, secret)
    resp = link(client, app, secret, token, "83871199")
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["required_permission"] == LINK
    assert stored(member.id) is None


def test_disabled_member_is_403(client, make_member, make_app):
    app, secret = make_app()
    attach_app_permission(app, LINK)
    member, token = login(client, make_member, app, secret)
    session = SessionLocal()
    try:
        session.get(Member, member.id).status = "disabled"
        session.commit()
    finally:
        session.close()
    assert link(client, app, secret, token, "1").status_code == 403


# --- Write-once ----------------------------------------------------------------------------


def test_null_is_written_and_audited_with_both_actors(client, make_member, make_app):
    app, secret = make_app()
    attach_app_permission(app, LINK)
    member, token = login(client, make_member, app, secret)

    resp = link(client, app, secret, token, "83871199")
    assert resp.status_code == 200, resp.text
    assert resp.json()["member_id"] == str(member.id)
    assert stored(member.id) == "83871199"

    (entry,) = audit_rows("member.hubspot_id_linked")
    assert entry.actor_member_id == member.id
    assert entry.application_id == app.id
    assert entry.resource_id == member.id
    assert entry.new_value == {"hubspot_id": "83871199"}


def test_same_value_is_idempotent_without_audit(client, make_member, make_app):
    app, secret = make_app()
    attach_app_permission(app, LINK)
    member, token = login(client, make_member, app, secret)
    assert link(client, app, secret, token, "83871199").status_code == 200
    assert link(client, app, secret, token, "83871199").status_code == 200
    assert stored(member.id) == "83871199"
    assert len(audit_rows("member.hubspot_id_linked")) == 1
    assert audit_rows("member.hubspot_id_link_refused") == []


def test_different_value_is_refused_and_audited(client, make_member, make_app):
    app, secret = make_app()
    attach_app_permission(app, LINK)
    member, token = login(client, make_member, app, secret)
    assert link(client, app, secret, token, "83871199").status_code == 200

    resp = link(client, app, secret, token, "99999999")
    assert resp.status_code == 409
    assert resp.json()["error"]["details"]["reason"] == "hubspot_id_already_set"
    assert stored(member.id) == "83871199"  # intact
    (entry,) = audit_rows("member.hubspot_id_link_refused")
    assert entry.new_value == {"hubspot_id": "99999999", "reason": "already_set"}
    assert entry.actor_member_id == member.id and entry.application_id == app.id


def test_value_of_another_member_is_refused_by_the_constraint(client, make_member, make_app):
    """The guard is the partial unique index at flush time, not a prior SELECT: this is the
    exact path the loser of two concurrent links takes (the winner's row is committed when
    the loser flushes), so it cannot let both through."""
    app, secret = make_app()
    attach_app_permission(app, LINK)
    make_member(email="holder@etic-insa.com")
    session = SessionLocal()
    try:
        holder = session.query(Member).filter_by(email="holder@etic-insa.com").one()
        holder.hubspot_id = "83871199"
        session.commit()
    finally:
        session.close()
    member, token = login(client, make_member, app, secret)

    resp = link(client, app, secret, token, "83871199")
    assert resp.status_code == 409
    assert resp.json()["error"]["details"]["reason"] == "hubspot_id_taken"
    assert stored(member.id) is None
    (entry,) = audit_rows("member.hubspot_id_link_refused")
    assert entry.new_value["reason"] == "taken"
    # The member can still be linked to the right identifier afterwards.
    assert link(client, app, secret, token, "42").status_code == 200


def test_functional_account_is_403(client, make_member, make_app):
    app, secret = make_app()
    attach_app_permission(app, LINK)
    member, token = login(
        client,
        make_member,
        app,
        secret,
        account_type="functional",
        first_name=None,
        last_name=None,
        role="DSI",
    )
    assert link(client, app, secret, token, "1").status_code == 403
    assert stored(member.id) is None


@pytest.mark.parametrize("bad", ["", "abc", "12-34", "ada@etic-insa.com", "1" * 21])
def test_invalid_format_is_422(client, make_member, make_app, bad):
    app, secret = make_app()
    attach_app_permission(app, LINK)
    _member, token = login(client, make_member, app, secret)
    assert link(client, app, secret, token, bad).status_code == 422


# --- Admin keeps the last word -------------------------------------------------------------


def test_admin_can_still_change_or_clear_the_value(client, make_member, make_app, grant_permission):
    app, secret = make_app()
    attach_app_permission(app, LINK)
    member, token = login(client, make_member, app, secret)
    assert link(client, app, secret, token, "83871199").status_code == 200

    for perm in ("eticmembers.members.read", "eticmembers.members.manage"):
        grant_permission("admins", perm)
    admin = make_member(groups=["admins"])
    h = auth_headers(admin.google_sub, admin.email)
    resp = client.patch(f"/api/v1/members/{member.id}", json={"hubspot_id": "77"}, headers=h)
    assert resp.status_code == 200 and resp.json()["hubspot_id"] == "77"
    resp = client.patch(f"/api/v1/members/{member.id}", json={"hubspot_id": None}, headers=h)
    assert resp.status_code == 200 and resp.json()["hubspot_id"] is None


def test_hubspot_id_stays_out_of_self_service_profile(client, make_member, grant_permission):
    """The admin ``PATCH /me`` still refuses the field: the value is attested, not chosen."""
    grant_permission("membres", "eticmembers.profile.update")
    member = make_member(groups=["membres"])
    resp = client.patch(
        "/api/v1/me",
        json={"hubspot_id": "1"},
        headers=auth_headers(member.google_sub, member.email),
    )
    assert resp.status_code == 422
    assert stored(member.id) is None
