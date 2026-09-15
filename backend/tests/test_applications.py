"""Satellite application management tests (cahier §8.8, §8.9, §16.1.1, §22.5)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import event

from app.auth import satellite
from app.auth.satellite import verify_app_secret
from app.core import clock
from app.core.config import settings
from app.core.db import SessionLocal, engine
from app.core.errors import AppError
from app.models import (
    Application,
    ApplicationPermission,
    Group,
    GroupPermission,
    Log,
    Permission,
    SsoAuthorizationCode,
    SsoRefreshToken,
)
from tests.conftest import audit_actions, auth_headers

INVALID_CREDENTIALS = "Identifiants d'application invalides."


@pytest.fixture(autouse=True)
def _reset_previous_secret_throttle():
    """The previous-secret audit throttle is process memory keyed by application id: clear
    it so a test never inherits another's « already audited this hour »."""
    satellite._previous_secret_audited_at.clear()
    yield
    satellite._previous_secret_audited_at.clear()


def _verify(code: str, secret: str) -> str:
    """``verify_app_secret`` in its own committed session, as a request would run it;
    returns the authenticated application's code."""
    session = SessionLocal()
    try:
        authenticated = verify_app_secret(session, code, secret).code
        session.commit()
        return authenticated
    finally:
        session.close()


def _refused(code: str, secret: str) -> AppError:
    with pytest.raises(AppError) as exc:
        _verify(code, secret)
    return exc.value


def _rotate(client, admin, app_id):
    resp = client.post(
        f"/api/v1/applications/{app_id}/rotate-secret",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def _as_utc(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)


def _apps_admin(make_member, grant_permission, group_code="apps_admin"):
    grant_permission(group_code, "eticmembers.access.manage")
    return make_member(groups=[group_code])


def _revoke(client, admin, app_id):
    """Revocation is the reversible gesture: ``PATCH is_active=false`` (DELETE deletes)."""
    resp = client.patch(
        f"/api/v1/applications/{app_id}",
        json={"is_active": False},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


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
    assert _revoke(client, admin, created["id"])["is_active"] is False

    # A revoked application can no longer authenticate.
    session = SessionLocal()
    try:
        with pytest.raises(AppError) as exc:
            verify_app_secret(session, "eticdocs", secret)
        assert exc.value.http_status == 403
    finally:
        session.close()


def test_unknown_application_and_bad_secret_are_the_same_401(client, make_member, grant_permission):
    """No oracle: an outsider cannot learn which application codes exist."""
    admin = _apps_admin(make_member, grant_permission)
    _create_app(client, admin)
    unknown = _refused("nope", "whatever")
    wrong = _refused("eticdocs", "wrong-secret")
    assert (unknown.http_status, unknown.code, unknown.message) == (
        401,
        "unauthenticated",
        INVALID_CREDENTIALS,
    )
    assert (wrong.http_status, wrong.code, wrong.message) == (
        401,
        "unauthenticated",
        INVALID_CREDENTIALS,
    )


def test_revoked_application_is_only_told_so_to_a_valid_secret(
    client, make_member, grant_permission
):
    """« Application révoquée » would otherwise confirm both the code and its state to
    anyone: the secret is checked first, and a wrong one gets the uniform 401."""
    admin = _apps_admin(make_member, grant_permission)
    created = _create_app(client, admin).json()
    _revoke(client, admin, created["id"])
    assert _refused("eticdocs", "wrong-secret").http_status == 401
    revoked = _refused("eticdocs", created["secret"])
    assert (revoked.http_status, revoked.message) == (403, "Application révoquée.")


# --- secret rotation with overlap --------------------------------------------


def test_rotate_secret_keeps_the_old_one_during_the_overlap(client, make_member, grant_permission):
    admin = _apps_admin(make_member, grant_permission)
    created = _create_app(client, admin).json()
    old_secret = created["secret"]
    assert created["previous_secret_expires_at"] is None

    before = datetime.now(UTC)
    rotated = _rotate(client, admin, created["id"])
    new_secret = rotated["secret"]
    assert new_secret != old_secret
    expires_at = datetime.fromisoformat(rotated["previous_secret_expires_at"])
    overlap = timedelta(seconds=settings.APPLICATION_SECRET_OVERLAP_SECONDS)
    assert before + overlap <= expires_at <= datetime.now(UTC) + overlap

    # Both secrets authenticate; the admin sees the window on the plain read.
    assert _verify("eticdocs", new_secret) == "eticdocs"
    assert _verify("eticdocs", old_secret) == "eticdocs"
    got = client.get(
        f"/api/v1/applications/{created['id']}", headers=auth_headers(admin.google_sub, admin.email)
    ).json()
    # SQLite hands the stored value back naive (PostgreSQL keeps the zone): same instant.
    assert _as_utc(got["previous_secret_expires_at"]) == expires_at


def test_old_secret_is_refused_once_the_overlap_has_expired(
    client, make_member, grant_permission, monkeypatch
):
    admin = _apps_admin(make_member, grant_permission)
    created = _create_app(client, admin).json()
    rotated = _rotate(client, admin, created["id"])

    later = datetime.now(UTC) + timedelta(seconds=settings.APPLICATION_SECRET_OVERLAP_SECONDS + 60)
    monkeypatch.setattr(clock, "now", lambda: later)
    assert _refused("eticdocs", created["secret"]).http_status == 401
    assert _verify("eticdocs", rotated["secret"]) == "eticdocs"


def test_old_secret_is_refused_after_revocation(client, make_member, grant_permission):
    """The overlap window does not survive a revocation — and the old secret no longer even
    identifies the application (401, not 403)."""
    admin = _apps_admin(make_member, grant_permission)
    created = _create_app(client, admin).json()
    rotated = _rotate(client, admin, created["id"])
    _revoke(client, admin, created["id"])
    assert "application.revoked" in audit_actions()
    assert _refused("eticdocs", created["secret"]).http_status == 401
    assert _refused("eticdocs", rotated["secret"]).http_status == 403
    got = client.get(
        f"/api/v1/applications/{created['id']}", headers=auth_headers(admin.google_sub, admin.email)
    ).json()
    assert got["previous_secret_expires_at"] is None

    # Reactivating does not revive the overlap window.
    client.patch(
        f"/api/v1/applications/{created['id']}",
        json={"is_active": True},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert _refused("eticdocs", created["secret"]).http_status == 401
    assert _verify("eticdocs", rotated["secret"]) == "eticdocs"


def test_a_second_rotation_replaces_the_previous_secret(client, make_member, grant_permission):
    """One previous secret at a time: rotating twice drops the oldest outright."""
    admin = _apps_admin(make_member, grant_permission)
    created = _create_app(client, admin).json()
    first = _rotate(client, admin, created["id"])["secret"]
    second = _rotate(client, admin, created["id"])["secret"]
    assert _refused("eticdocs", created["secret"]).http_status == 401
    assert _verify("eticdocs", first) == "eticdocs"
    assert _verify("eticdocs", second) == "eticdocs"


def test_using_the_previous_secret_is_audited_once_per_window(
    client, make_member, grant_permission
):
    admin = _apps_admin(make_member, grant_permission)
    created = _create_app(client, admin).json()
    rotated = _rotate(client, admin, created["id"])

    _verify("eticdocs", rotated["secret"])
    assert "application.previous_secret_used" not in audit_actions()
    _verify("eticdocs", created["secret"])
    _verify("eticdocs", created["secret"])
    assert audit_actions().count("application.previous_secret_used") == 1

    session = SessionLocal()
    try:
        entry = session.query(Log).filter_by(action="application.previous_secret_used").one()
        assert str(entry.application_id) == created["id"]
        assert str(entry.resource_id) == created["id"]
    finally:
        session.close()


def test_previous_secret_audit_is_throttled_in_memory_without_reading_logs(
    client, make_member, grant_permission
):
    """Five calls with the old secret: one audit row, and not a single read of ``logs`` on
    the way (``record_deduped`` used to SELECT the journal on every call for 24 h)."""
    admin = _apps_admin(make_member, grant_permission)
    created = _create_app(client, admin).json()
    _rotate(client, admin, created["id"])

    statements: list[str] = []

    def _record(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", _record)
    try:
        for _ in range(5):
            assert _verify("eticdocs", created["secret"]) == "eticdocs"
    finally:
        event.remove(engine, "before_cursor_execute", _record)

    assert audit_actions().count("application.previous_secret_used") == 1
    log_reads = [
        s for s in statements if s.lstrip().upper().startswith("SELECT") and "logs" in s.lower()
    ]
    assert log_reads == []


def test_previous_secret_audit_is_not_throttled_by_a_rolled_back_request(
    client, make_member, grant_permission
):
    """The throttle is stamped at commit: a request that fails after authenticating rolls
    its row back, and must not silence the next one for an hour."""
    admin = _apps_admin(make_member, grant_permission)
    created = _create_app(client, admin).json()
    _rotate(client, admin, created["id"])

    session = SessionLocal()
    try:
        verify_app_secret(session, "eticdocs", created["secret"])
        session.rollback()
    finally:
        session.close()
    assert "application.previous_secret_used" not in audit_actions()

    _verify("eticdocs", created["secret"])
    assert audit_actions().count("application.previous_secret_used") == 1


def _audit_entries(action: str) -> list[Log]:
    session = SessionLocal()
    try:
        return session.query(Log).filter_by(action=action).all()
    finally:
        session.close()


def test_rotation_audit_announces_a_deadline_only_when_a_secret_is_kept(
    client, make_member, grant_permission
):
    admin = _apps_admin(make_member, grant_permission)
    created = _create_app(client, admin).json()
    session = SessionLocal()
    try:
        # An application with no secret yet (legacy row): nothing to keep on rotation.
        session.get(Application, uuid.UUID(created["id"])).secret_hash = None
        session.commit()
    finally:
        session.close()

    rotated = _rotate(client, admin, created["id"])
    assert rotated["previous_secret_expires_at"] is None
    (entry,) = _audit_entries("application.secret_rotated")
    assert entry.new_value is None

    _rotate(client, admin, created["id"])
    entries = _audit_entries("application.secret_rotated")
    assert sorted(e.new_value is None for e in entries) == [False, True]
    kept = next(e for e in entries if e.new_value is not None)
    assert "previous_secret_expires_at" in kept.new_value


# --- revoke-previous-secret ----------------------------------------------------


def _revoke_previous(client, member, app_id):
    return client.post(
        f"/api/v1/applications/{app_id}/revoke-previous-secret",
        headers=auth_headers(member.google_sub, member.email),
    )


def test_revoke_previous_secret_cuts_the_old_secret_at_once(client, make_member, grant_permission):
    admin = _apps_admin(make_member, grant_permission)
    created = _create_app(client, admin).json()
    rotated = _rotate(client, admin, created["id"])
    assert _verify("eticdocs", created["secret"]) == "eticdocs"

    resp = _revoke_previous(client, admin, created["id"])
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["id"] == created["id"]
    assert body["previous_secret_expires_at"] is None
    assert "secret" not in body

    assert _refused("eticdocs", created["secret"]).http_status == 401
    assert _verify("eticdocs", rotated["secret"]) == "eticdocs"

    (entry,) = _audit_entries("application.previous_secret_revoked")
    assert str(entry.actor_member_id) == str(admin.id)
    assert str(entry.resource_id) == created["id"]


def test_revoke_previous_secret_is_idempotent_without_audit(client, make_member, grant_permission):
    admin = _apps_admin(make_member, grant_permission)
    created = _create_app(client, admin).json()

    resp = _revoke_previous(client, admin, created["id"])
    assert resp.status_code == 200, resp.text
    assert resp.json()["previous_secret_expires_at"] is None

    _rotate(client, admin, created["id"])
    assert _revoke_previous(client, admin, created["id"]).status_code == 200
    assert _revoke_previous(client, admin, created["id"]).status_code == 200
    assert audit_actions().count("application.previous_secret_revoked") == 1


def test_revoke_previous_secret_requires_access_manage(client, make_member, grant_permission):
    admin = _apps_admin(make_member, grant_permission)
    created = _create_app(client, admin).json()
    _rotate(client, admin, created["id"])
    grant_permission("reader", "eticmembers.members.read")
    reader = make_member(groups=["reader"])

    assert _revoke_previous(client, reader, created["id"]).status_code == 403
    assert _verify("eticdocs", created["secret"]) == "eticdocs"
    assert "application.previous_secret_revoked" not in audit_actions()


def test_revoke_previous_secret_unknown_application_404(client, make_member, grant_permission):
    admin = _apps_admin(make_member, grant_permission)
    resp = _revoke_previous(client, admin, "00000000-0000-0000-0000-000000000000")
    assert resp.status_code == 404


# --- application_permissions (§8.9) ------------------------------------------


def test_attach_and_detach_application_permission(client, make_member, grant_permission):
    admin = _apps_admin(make_member, grant_permission)
    grant_permission("apps_admin", "eticmembers.access.manage")
    h = auth_headers(admin.google_sub, admin.email)
    created = _create_app(client, admin).json()

    # A permission must exist to be linked.
    client.post(
        "/api/v1/permissions", json={"code": "eticmembers.custom.read", "name": "Read"}, headers=h
    )

    attach = client.post(
        f"/api/v1/applications/{created['id']}/permissions",
        json={"permission_code": "eticmembers.custom.read"},
        headers=h,
    )
    assert attach.status_code == 200
    assert attach.json()["assigned"] is True
    assert "application_permission.added" in audit_actions()

    listing = client.get(f"/api/v1/applications/{created['id']}/permissions", headers=h).json()
    assert listing["items"] == [
        {
            "code": "eticmembers.custom.read",
            "name": "Read",
            "description": None,
            "is_system": False,
        }
    ]

    detach = client.delete(
        f"/api/v1/applications/{created['id']}/permissions/eticmembers.custom.read", headers=h
    )
    assert detach.status_code == 200
    assert detach.json()["removed"] is True
    assert client.get(
        f"/api/v1/applications/{created['id']}/permissions", headers=h
    ).json()["items"] == []


def test_application_permissions_list_own_prefix_apart(client, make_member, grant_permission):
    """``own`` lists what the app sees through its prefix alone; attached codes of another
    prefix stay in ``items`` only, and another app's codes appear in neither."""
    admin = _apps_admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    created = _create_app(client, admin).json()
    _create_app(client, admin, code="cave", name="Cave")
    for code in ("eticdocs.read", "eticdocs.manage", "cave.stock.read", "eticmembers.custom.read"):
        client.post("/api/v1/permissions", json={"code": code, "name": code}, headers=h)
    client.post(
        f"/api/v1/applications/{created['id']}/permissions",
        json={"permission_code": "eticmembers.custom.read"},
        headers=h,
    )

    listing = client.get(f"/api/v1/applications/{created['id']}/permissions", headers=h).json()
    assert [p["code"] for p in listing["own"]] == ["eticdocs.manage", "eticdocs.read"]
    assert [p["code"] for p in listing["items"]] == ["eticmembers.custom.read"]


@pytest.mark.parametrize("code", ["*", "eticdocs.read"])
def test_attach_refuses_links_without_effect(client, make_member, grant_permission, code):
    """``*`` is always stripped from an app's scopes, and its own prefix is already visible:
    storing either link would only mislead whoever reads the application's rights."""
    admin = _apps_admin(make_member, grant_permission)
    grant_permission("apps_admin", "eticmembers.critical.manage")
    grant_permission("wildcard_holder", "*")  # makes the ``*`` row exist
    h = auth_headers(admin.google_sub, admin.email)
    created = _create_app(client, admin).json()
    client.post("/api/v1/permissions", json={"code": "eticdocs.read", "name": "Read"}, headers=h)

    resp = client.post(
        f"/api/v1/applications/{created['id']}/permissions",
        json={"permission_code": code},
        headers=h,
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_application_permission"
    assert client.get(
        f"/api/v1/applications/{created['id']}/permissions", headers=h
    ).json()["items"] == []


def test_detach_critical_permission_requires_system_authority(
    client, make_member, grant_permission
):
    """Granting and revoking are one power: removing a critical scope on ``access.manage``
    alone would make the application route a back door around the group route."""
    admin = _apps_admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    created = _create_app(client, admin).json()
    session = SessionLocal()
    try:
        perm = Permission(code="eticmembers.scope.read", name="Scope", is_system=True)
        session.add(perm)
        session.flush()
        session.add(
            ApplicationPermission(application_id=uuid.UUID(created["id"]), permission_id=perm.id)
        )
        session.commit()
    finally:
        session.close()
    url = f"/api/v1/applications/{created['id']}/permissions/eticmembers.scope.read"

    listed = client.get(f"/api/v1/applications/{created['id']}/permissions", headers=h).json()
    assert listed["items"][0]["is_system"] is True

    denied = client.delete(url, headers=h)
    assert denied.status_code == 403
    assert denied.json()["error"]["details"]["required_permission"] == "eticmembers.critical.manage"

    grant_permission("apps_admin", "eticmembers.critical.manage")
    allowed = client.delete(url, headers=h)
    assert allowed.status_code == 200


# --- definitive deletion -----------------------------------------------------


def _seed_sso_rows(app_id: uuid.UUID, member_id: uuid.UUID) -> None:
    now = datetime.now(UTC)
    session = SessionLocal()
    try:
        session.add(
            SsoAuthorizationCode(
                code_hash="code-" + app_id.hex[:8],
                application_id=app_id,
                member_id=member_id,
                redirect_uri="https://docs.etic-insa.com/cb",
                expires_at=now + timedelta(minutes=1),
            )
        )
        session.add(
            SsoRefreshToken(
                token_hash="rt-" + app_id.hex[:8],
                application_id=app_id,
                member_id=member_id,
                family_id=uuid.uuid4(),
                token_version=1,
                issued_at=now,
                expires_at=now + timedelta(days=1),
            )
        )
        session.add(Log(application_id=app_id, action="satellite.call", resource_type="test"))
        session.commit()
    finally:
        session.close()


def test_delete_application_leaves_no_trace_but_the_audit_log(
    client, make_member, grant_permission
):
    admin = _apps_admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    created = _create_app(client, admin).json()
    app_id = uuid.UUID(created["id"])
    cave = _create_app(client, admin, code="cave", name="Cave").json()
    for code in ("eticdocs.read", "cave.stock.read", "eticmembers.custom.read"):
        client.post("/api/v1/permissions", json={"code": code, "name": code}, headers=h)
    client.post(
        f"/api/v1/applications/{created['id']}/permissions",
        json={"permission_code": "eticmembers.custom.read"},
        headers=h,
    )
    # Another application sees eticdocs.read through a scope, a group grants it.
    client.post(
        f"/api/v1/applications/{cave['id']}/permissions",
        json={"permission_code": "eticdocs.read"},
        headers=h,
    )
    grant_permission("docs_readers", "eticdocs.read")
    _seed_sso_rows(app_id, admin.id)

    resp = client.delete(f"/api/v1/applications/{created['id']}", headers=h)
    assert resp.status_code == 204

    assert client.get(f"/api/v1/applications/{created['id']}", headers=h).status_code == 404
    session = SessionLocal()
    try:
        assert session.get(Application, app_id) is None
        codes = {p.code for p in session.query(Permission).all()}
        assert "eticdocs.read" not in codes
        # Other prefixes survive: the app's scope and the other application's own code.
        assert {"cave.stock.read", "eticmembers.custom.read"} <= codes
        docs_readers = session.query(Group).filter_by(code="docs_readers").one()
        assert session.query(GroupPermission).filter_by(group_id=docs_readers.id).count() == 0
        assert session.query(ApplicationPermission).count() == 0
        assert session.query(SsoAuthorizationCode).filter_by(application_id=app_id).count() == 0
        assert session.query(SsoRefreshToken).filter_by(application_id=app_id).count() == 0
        # The audit log stays, detached from the vanished application.
        (call,) = session.query(Log).filter_by(action="satellite.call").all()
        assert call.application_id is None
    finally:
        session.close()
    assert _refused("eticdocs", created["secret"]).http_status == 401

    actions = audit_actions()
    assert "application.deleted" in actions
    assert "permission.deleted" in actions
    (entry,) = _audit_entries("application.deleted")
    assert entry.old_value["scopes"] == ["eticmembers.custom.read"]
    assert entry.old_value["own_permissions"] == ["eticdocs.read"]

    # The code is free again, and a new application does not inherit anything.
    recreated = _create_app(client, admin).json()
    listing = client.get(f"/api/v1/applications/{recreated['id']}/permissions", headers=h).json()
    assert listing == {"items": [], "own": []}


def test_delete_application_with_critical_links_requires_system_authority(
    client, make_member, grant_permission
):
    admin = _apps_admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    created = _create_app(client, admin).json()
    session = SessionLocal()
    try:
        perm = Permission(code="eticmembers.scope.read", name="Scope", is_system=True)
        session.add(perm)
        session.flush()
        session.add(
            ApplicationPermission(application_id=uuid.UUID(created["id"]), permission_id=perm.id)
        )
        session.commit()
    finally:
        session.close()

    denied = client.delete(f"/api/v1/applications/{created['id']}", headers=h)
    assert denied.status_code == 403
    assert client.get(f"/api/v1/applications/{created['id']}", headers=h).status_code == 200

    grant_permission("apps_admin", "eticmembers.critical.manage")
    assert client.delete(f"/api/v1/applications/{created['id']}", headers=h).status_code == 204


def test_delete_application_requires_access_manage(client, make_member, grant_permission):
    admin = _apps_admin(make_member, grant_permission)
    created = _create_app(client, admin).json()
    grant_permission("reader", "eticmembers.members.read")
    reader = make_member(groups=["reader"])
    resp = client.delete(
        f"/api/v1/applications/{created['id']}",
        headers=auth_headers(reader.google_sub, reader.email),
    )
    assert resp.status_code == 403


def test_own_prefix_is_not_a_like_pattern(client, make_member, grant_permission):
    """`_` is legal in an application code and a LIKE wildcard: app `e_ic` must neither see
    nor delete `etic.*` codes."""
    admin = _apps_admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    _create_app(client, admin, code="etic", name="Etic")
    tricky = _create_app(client, admin, code="e_ic", name="Tricky").json()
    client.post("/api/v1/permissions", json={"code": "etic.read", "name": "Read"}, headers=h)

    listing = client.get(f"/api/v1/applications/{tricky['id']}/permissions", headers=h).json()
    assert listing["own"] == []
    assert client.delete(f"/api/v1/applications/{tricky['id']}", headers=h).status_code == 204
    session = SessionLocal()
    try:
        assert session.query(Permission).filter_by(code="etic.read").count() == 1
    finally:
        session.close()

