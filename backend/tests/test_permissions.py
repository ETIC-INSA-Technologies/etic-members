"""Permission management tests (cahier §14, §18.3, §22.3)."""

from __future__ import annotations

from app.core.db import SessionLocal
from app.models import Application, Log, Permission
from tests.conftest import auth_headers


def _make_system_permission(code: str) -> Permission:
    session = SessionLocal()
    try:
        perm = Permission(code=code, name=code, is_system=True)
        session.add(perm)
        session.commit()
        session.refresh(perm)
        session.expunge(perm)
        return perm
    finally:
        session.close()


def _declare_application(code: str) -> None:
    """Insert an application row directly so its code becomes a valid permission prefix."""
    session = SessionLocal()
    try:
        session.add(Application(code=code, name=code))
        session.commit()
    finally:
        session.close()


def _manager(make_member, grant_permission, group_code="perm_admin"):
    grant_permission(group_code, "eticmembers.access.manage")
    return make_member(groups=[group_code])


# --- listing / read ----------------------------------------------------------


def test_list_permissions_requires_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/permissions", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "forbidden"


def test_list_permissions(client, make_member, grant_permission):
    admin = _manager(make_member, grant_permission)
    resp = client.get("/api/v1/permissions", headers=auth_headers(admin.google_sub, admin.email))
    assert resp.status_code == 200
    body = resp.json()
    codes = {p["code"] for p in body["items"]}
    # The manager's own permissions were seeded via grant_permission.
    assert "eticmembers.access.manage" in codes
    # Paginated envelope: total reflects all permissions, not just this page.
    assert body["total"] >= len(body["items"])


def test_list_permissions_pagination(client, make_member, grant_permission):
    admin = _manager(make_member, grant_permission)
    # A second permission so there is something to paginate over.
    grant_permission("figurants", "eticmembers.members.read")
    h = auth_headers(admin.google_sub, admin.email)

    full = client.get("/api/v1/permissions", headers=h).json()
    assert full["total"] >= 2

    page = client.get("/api/v1/permissions", headers=h, params={"limit": 1, "offset": 0}).json()
    assert len(page["items"]) == 1
    assert page["total"] == full["total"]
    assert page["limit"] == 1

    second = client.get("/api/v1/permissions", headers=h, params={"limit": 1, "offset": 1}).json()
    assert second["items"][0]["code"] != page["items"][0]["code"]


def test_list_permissions_app_filter(client, make_member, grant_permission):
    admin = _manager(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    _declare_application("eticdocs")
    client.post("/api/v1/permissions", json={"code": "eticdocs.read", "name": "R"}, headers=h)

    filtered = client.get("/api/v1/permissions", headers=h, params={"app": "eticdocs"}).json()
    assert filtered["total"] == 1
    assert [p["code"] for p in filtered["items"]] == ["eticdocs.read"]

    central = client.get("/api/v1/permissions", headers=h, params={"app": "eticmembers"}).json()
    codes = {p["code"] for p in central["items"]}
    assert "eticmembers.access.manage" in codes
    assert all(c.startswith("eticmembers.") for c in codes)


# --- prefixes ----------------------------------------------------------------


def test_permission_prefixes(client, make_member, grant_permission):
    admin = _manager(make_member, grant_permission)
    _declare_application("eticdocs")
    resp = client.get(
        "/api/v1/permissions/prefixes", headers=auth_headers(admin.google_sub, admin.email)
    )
    assert resp.status_code == 200
    items = resp.json()["items"]
    # eticmembers (app centrale) + les applications déclarées, triés.
    assert "eticmembers" in items
    assert "eticdocs" in items
    assert items == sorted(items)


def test_permission_prefixes_requires_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/permissions/prefixes", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403


# --- creation ----------------------------------------------------------------


def test_create_permission(client, make_member, grant_permission):
    admin = _manager(make_member, grant_permission)
    resp = client.post(
        "/api/v1/permissions",
        json={"code": "eticmembers.events.manage", "name": "Gérer les événements"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["code"] == "eticmembers.events.manage"
    assert body["is_system"] is False


def test_create_permission_requires_manage(client, make_member, grant_permission):
    # An unrelated permission does not open the access area.
    grant_permission("reader", "eticmembers.members.read")
    reader = make_member(groups=["reader"])
    resp = client.post(
        "/api/v1/permissions",
        json={"code": "eticmembers.events.manage", "name": "x"},
        headers=auth_headers(reader.google_sub, reader.email),
    )
    assert resp.status_code == 403


def test_create_permission_duplicate_409(client, make_member, grant_permission):
    admin = _manager(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    client.post(
        "/api/v1/permissions", json={"code": "eticmembers.reports.read", "name": "R"}, headers=h
    )
    resp = client.post(
        "/api/v1/permissions", json={"code": "eticmembers.reports.read", "name": "R2"}, headers=h
    )
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "conflict"


def test_create_permission_invalid_code_422(client, make_member, grant_permission):
    admin = _manager(make_member, grant_permission)
    resp = client.post(
        "/api/v1/permissions",
        json={"code": "NotValid", "name": "x"},  # must match app.resource.action pattern
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "validation_error"


def test_create_permission_unknown_prefix_422(client, make_member, grant_permission):
    admin = _manager(make_member, grant_permission)
    resp = client.post(
        "/api/v1/permissions",
        json={"code": "unknownapp.reports.read", "name": "x"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422
    body = resp.json()["error"]
    assert body["code"] == "validation_error"
    assert "eticmembers" in body["details"]["valid_prefixes"]


def test_create_permission_with_declared_app_prefix(client, make_member, grant_permission):
    admin = _manager(make_member, grant_permission)
    _declare_application("eticdocs")
    resp = client.post(
        "/api/v1/permissions",
        json={"code": "eticdocs.files.read", "name": "Lire les fichiers"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 201
    assert resp.json()["code"] == "eticdocs.files.read"


def test_create_permission_is_audited(client, make_member, grant_permission):
    admin = _manager(make_member, grant_permission)
    resp = client.post(
        "/api/v1/permissions",
        json={"code": "eticmembers.audit.target", "name": "A"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 201
    perm_id = resp.json()["id"]
    session = SessionLocal()
    try:
        entries = session.query(Log).filter_by(action="permission.created").all()
        assert any(str(e.resource_id) == perm_id for e in entries)
    finally:
        session.close()


# --- update ------------------------------------------------------------------


def test_update_permission_name(client, make_member, grant_permission):
    admin = _manager(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    created = client.post(
        "/api/v1/permissions", json={"code": "eticmembers.events.read", "name": "Old"}, headers=h
    ).json()
    resp = client.patch(f"/api/v1/permissions/{created['id']}", json={"name": "New"}, headers=h)
    assert resp.status_code == 200
    assert resp.json()["name"] == "New"
    assert resp.json()["code"] == "eticmembers.events.read"


def test_update_permission_code_is_rejected(client, make_member, grant_permission):
    admin = _manager(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    created = client.post(
        "/api/v1/permissions", json={"code": "eticmembers.stable.read", "name": "S"}, headers=h
    ).json()
    resp = client.patch(
        f"/api/v1/permissions/{created['id']}", json={"code": "renamed.read"}, headers=h
    )
    assert resp.status_code == 422  # code not part of update schema (extra="forbid")


# --- delete ------------------------------------------------------------------


def test_delete_system_permission_refused(client, make_member, grant_permission):
    perm = _make_system_permission("critical.system")
    admin = _manager(make_member, grant_permission)
    resp = client.delete(
        f"/api/v1/permissions/{perm.id}", headers=auth_headers(admin.google_sub, admin.email)
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "is_system"


def test_delete_permission_in_use_requires_confirm(client, make_member, grant_permission):
    admin = _manager(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    created = client.post(
        "/api/v1/permissions", json={"code": "eticmembers.inuse.read", "name": "InUse"}, headers=h
    ).json()
    # Attach it to a group so it is "in use".
    grant_permission("some_group", "eticmembers.inuse.read")

    refused = client.delete(f"/api/v1/permissions/{created['id']}", headers=h)
    assert refused.status_code == 409
    assert refused.json()["error"]["details"]["confirm_required"] is True

    confirmed = client.delete(f"/api/v1/permissions/{created['id']}?confirm=true", headers=h)
    assert confirmed.status_code == 200
    assert confirmed.json()["deleted"] is True


def test_delete_unused_permission(client, make_member, grant_permission):
    admin = _manager(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    created = client.post(
        "/api/v1/permissions", json={"code": "eticmembers.unused.read", "name": "U"}, headers=h
    ).json()
    resp = client.delete(f"/api/v1/permissions/{created['id']}", headers=h)
    assert resp.status_code == 200


# --- core permissions (hardcoded in the app) -----------------------------------


def _make_core_permission(code: str = "eticmembers.members.read") -> Permission:
    """Insert a permission whose code is hardcoded in the application (core)."""
    return _make_system_permission(code)


def _superadmin(make_member, grant_permission):
    grant_permission("sa", "*")
    return make_member(groups=["sa"])


def test_core_permission_delete_refused_even_for_superadmin(client, make_member, grant_permission):
    perm = _make_core_permission()
    sa = _superadmin(make_member, grant_permission)
    resp = client.delete(
        f"/api/v1/permissions/{perm.id}", headers=auth_headers(sa.google_sub, sa.email)
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "core_permission"


def test_core_permission_untag_refused_even_for_superadmin(client, make_member, grant_permission):
    perm = _make_core_permission()
    sa = _superadmin(make_member, grant_permission)
    resp = client.patch(
        f"/api/v1/permissions/{perm.id}",
        json={"is_system": False},
        headers=auth_headers(sa.google_sub, sa.email),
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "core_permission"


def test_core_permission_name_still_editable_by_superadmin(client, make_member, grant_permission):
    perm = _make_core_permission()
    sa = _superadmin(make_member, grant_permission)
    resp = client.patch(
        f"/api/v1/permissions/{perm.id}",
        json={"name": "Lecture des membres", "description": "Consulter les membres."},
        headers=auth_headers(sa.google_sub, sa.email),
    )
    assert resp.status_code == 200
    assert resp.json()["name"] == "Lecture des membres"
    assert resp.json()["is_system"] is True


def test_is_core_exposed_in_listing(client, make_member, grant_permission):
    _make_core_permission()
    admin = _manager(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    client.post(
        "/api/v1/permissions", json={"code": "eticmembers.custom.read", "name": "C"}, headers=h
    )

    items = client.get("/api/v1/permissions", headers=h, params={"limit": 200}).json()["items"]
    by_code = {p["code"]: p for p in items}
    assert by_code["eticmembers.members.read"]["is_core"] is True
    # A custom permission (not referenced by the code) stays fully manageable.
    assert by_code["eticmembers.custom.read"]["is_core"] is False
    # The manager's own access pair is core too.
    assert by_code["eticmembers.access.manage"]["is_core"] is True


def test_attach_critical_permission_to_an_application_requires_system_authority(
    client, make_member, grant_permission
):
    """T8 — ``applications.attach_permission`` never called the system-authority gate its
    ``groups`` homologue calls: widening a satellite's scope to a critical permission (it then
    sees and acts on that code for every member holding it) went through on ``access.manage``
    alone."""
    perm = _make_system_permission("eticmembers.members.manage")
    admin = _manager(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    app = client.post(
        "/api/v1/applications", json={"code": "eticdocs", "name": "EticDocs"}, headers=h
    ).json()

    denied = client.post(
        f"/api/v1/applications/{app['id']}/permissions",
        json={"permission_code": perm.code},
        headers=h,
    )
    assert denied.status_code == 403
    assert denied.json()["error"]["details"]["required_permission"] == "eticmembers.critical.manage"

    grant_permission("perm_admin", "eticmembers.critical.manage")
    allowed = client.post(
        f"/api/v1/applications/{app['id']}/permissions",
        json={"permission_code": perm.code},
        headers=h,
    )
    assert allowed.status_code == 200


def test_core_set_is_consistent_with_code_and_seed():
    """Drift guards: the system-override gate is core, and the seed provides every core
    permission (its module-level assert would fail the import otherwise)."""
    from app.core.constants import CORE_PERMISSION_CODES
    from app.services.rbac import SYSTEM_OVERRIDE_PERMISSION
    from seeds.seed_rbac import PERMISSIONS

    assert SYSTEM_OVERRIDE_PERMISSION in CORE_PERMISSION_CODES
    seeded = {code for code, *_ in PERMISSIONS}
    assert CORE_PERMISSION_CODES <= seeded
    # Every core permission is seeded critical: the tag is not removable afterwards.
    assert all(
        is_system for code, *_rest, is_system in PERMISSIONS if code in CORE_PERMISSION_CODES
    )
