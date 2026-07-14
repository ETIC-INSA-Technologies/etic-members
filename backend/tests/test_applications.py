"""Satellite application management tests (cahier §8.8, §8.9, §16.1.1, §22.5)."""

from __future__ import annotations

import pytest

from app.auth.satellite import verify_app_secret
from app.core.db import SessionLocal
from app.core.errors import AppError
from tests.conftest import auth_headers


def _apps_admin(make_member, grant_permission, group_code="apps_admin"):
    grant_permission(group_code, "eticmembers.access.manage")
    return make_member(groups=[group_code])


def _create_app(client, admin, code="eticdocs", name="EticDocs"):
    return client.post(
        "/api/v1/applications",
        json={"code": code, "name": name},
        headers=auth_headers(admin.google_sub, admin.email),
    )


# --- listing / permissions ---------------------------------------------------


def test_list_applications_requires_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/applications", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403


def test_create_application_requires_manage(client, make_member, grant_permission):
    # An unrelated permission does not open the access area.
    grant_permission("reader", "eticmembers.members.read")
    reader = make_member(groups=["reader"])
    resp = _create_app(client, reader)
    assert resp.status_code == 403


# --- creation + secret issuance ----------------------------------------------


def test_create_application_returns_secret_once(client, make_member, grant_permission):
    admin = _apps_admin(make_member, grant_permission)
    resp = _create_app(client, admin)
    assert resp.status_code == 201
    body = resp.json()
    assert body["code"] == "eticdocs"
    assert body["is_active"] is True
    assert body["secret"]  # plaintext secret returned once

    # The secret is never returned again by GET.
    got = client.get(
        f"/api/v1/applications/{body['id']}",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert "secret" not in got.json()


def test_create_application_duplicate_code_409(client, make_member, grant_permission):
    admin = _apps_admin(make_member, grant_permission)
    assert _create_app(client, admin).status_code == 201
    resp = _create_app(client, admin)
    assert resp.status_code == 409


def test_create_application_reserved_code_422(client, make_member, grant_permission):
    """An app named after the central app would see every eticmembers.* scope by prefix."""
    admin = _apps_admin(make_member, grant_permission)
    resp = _create_app(client, admin, code="eticmembers", name="Evil Twin")
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "validation_error"


# --- satellite authentication + revocation (acceptance §22.5) ----------------


def test_issued_secret_authenticates_then_revocation_refuses(client, make_member, grant_permission):
    admin = _apps_admin(make_member, grant_permission)
    created = _create_app(client, admin).json()
    secret = created["secret"]

    # The issued secret authenticates the satellite application.
    session = SessionLocal()
    try:
        app = verify_app_secret(session, "eticdocs", secret)
        assert app.code == "eticdocs"
    finally:
        session.close()

    # Revoke the application.
    revoke = client.delete(
        f"/api/v1/applications/{created['id']}",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert revoke.status_code == 200
    assert revoke.json()["is_active"] is False

    # A revoked application can no longer authenticate.
    session = SessionLocal()
    try:
        with pytest.raises(AppError) as exc:
            verify_app_secret(session, "eticdocs", secret)
        assert exc.value.http_status == 403
    finally:
        session.close()


def test_unknown_application_refused(make_member):
    session = SessionLocal()
    try:
        with pytest.raises(AppError) as exc:
            verify_app_secret(session, "nope", "whatever")
        assert exc.value.http_status == 401
    finally:
        session.close()


def test_bad_secret_refused(client, make_member, grant_permission):
    admin = _apps_admin(make_member, grant_permission)
    _create_app(client, admin)
    session = SessionLocal()
    try:
        with pytest.raises(AppError) as exc:
            verify_app_secret(session, "eticdocs", "wrong-secret")
        assert exc.value.http_status == 401
    finally:
        session.close()


def test_rotate_secret_invalidates_old(client, make_member, grant_permission):
    admin = _apps_admin(make_member, grant_permission)
    created = _create_app(client, admin).json()
    old_secret = created["secret"]

    rotated = client.post(
        f"/api/v1/applications/{created['id']}/rotate-secret",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert rotated.status_code == 200
    new_secret = rotated.json()["secret"]
    assert new_secret != old_secret

    session = SessionLocal()
    try:
        # New secret works, old one does not.
        assert verify_app_secret(session, "eticdocs", new_secret).code == "eticdocs"
        with pytest.raises(AppError):
            verify_app_secret(session, "eticdocs", old_secret)
    finally:
        session.close()


# --- application_permissions (§8.9) ------------------------------------------


def test_attach_and_detach_application_permission(client, make_member, grant_permission):
    admin = _apps_admin(make_member, grant_permission)
    grant_permission("apps_admin", "eticmembers.access.manage")
    h = auth_headers(admin.google_sub, admin.email)
    created = _create_app(client, admin).json()

    # A permission must exist to be linked.
    client.post("/api/v1/permissions", json={"code": "eticdocs.read", "name": "Read"}, headers=h)

    attach = client.post(
        f"/api/v1/applications/{created['id']}/permissions",
        json={"permission_code": "eticdocs.read"},
        headers=h,
    )
    assert attach.status_code == 200
    assert attach.json()["assigned"] is True

    listing = client.get(f"/api/v1/applications/{created['id']}/permissions", headers=h)
    assert "eticdocs.read" in listing.json()["items"]

    detach = client.delete(
        f"/api/v1/applications/{created['id']}/permissions/eticdocs.read", headers=h
    )
    assert detach.status_code == 200
    assert detach.json()["removed"] is True
