"""Group management tests (cahier §13, §14.5, §14.6, §17.1, §18.3)."""

from __future__ import annotations

import uuid

from sqlalchemy import func, select

from app.core.db import SessionLocal
from app.models import Group, Member, MemberGroup, Permission
from app.services import rbac
from tests.conftest import auth_headers


def _make_system_group(code: str = "core_system") -> Group:
    session = SessionLocal()
    try:
        group = Group(code=code, name=code.title(), is_system=True)
        session.add(group)
        session.commit()
        session.refresh(group)
        session.expunge(group)
        return group
    finally:
        session.close()


def _make_permission(code: str, is_system: bool = False) -> Permission:
    session = SessionLocal()
    try:
        perm = session.query(Permission).filter_by(code=code).one_or_none()
        if perm is None:
            perm = Permission(code=code, name=code, is_system=is_system)
            session.add(perm)
            session.commit()
            session.refresh(perm)
        session.expunge(perm)
        return perm
    finally:
        session.close()


# --------------------------------------------------------------------------- #
# GET /groups                                                                  #
# --------------------------------------------------------------------------- #


def test_list_groups_requires_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/groups", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "forbidden"


def test_list_groups(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.access.manage")
    m = make_member(groups=["membre"])
    resp = client.get("/api/v1/groups", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 200
    codes = {g["code"] for g in resp.json()["items"]}
    assert "membre" in codes


# --------------------------------------------------------------------------- #
# POST /groups                                                                 #
# --------------------------------------------------------------------------- #


def test_create_group(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.access.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    resp = client.post(
        "/api/v1/groups",
        json={"code": "responsable_evenements", "name": "Responsable événements"},
        headers=h,
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["code"] == "responsable_evenements"
    assert body["is_system"] is False


def test_create_group_duplicate_code_is_409(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.access.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    client.post("/api/v1/groups", json={"code": "dup_group", "name": "Dup"}, headers=h)
    resp = client.post("/api/v1/groups", json={"code": "dup_group", "name": "Dup Again"}, headers=h)
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "conflict"


def test_create_group_invalid_code_is_422(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.access.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    resp = client.post("/api/v1/groups", json={"code": "Not Valid!", "name": "x"}, headers=h)
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "validation_error"


# --------------------------------------------------------------------------- #
# PATCH /groups/{id}                                                           #
# --------------------------------------------------------------------------- #


def test_update_group_name(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.access.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    created = client.post(
        "/api/v1/groups", json={"code": "evenements", "name": "Evenements"}, headers=h
    ).json()
    resp = client.patch(f"/api/v1/groups/{created['id']}", json={"name": "Événements"}, headers=h)
    assert resp.status_code == 200
    assert resp.json()["name"] == "Événements"
    assert resp.json()["code"] == "evenements"


def test_update_group_code_is_rejected(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.access.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    created = client.post(
        "/api/v1/groups", json={"code": "stable_code", "name": "Stable"}, headers=h
    ).json()
    resp = client.patch(f"/api/v1/groups/{created['id']}", json={"code": "renamed_code"}, headers=h)
    assert resp.status_code == 422  # code is not part of the update schema (extra="forbid")

    # code truly unchanged in DB
    get_resp = client.get(f"/api/v1/groups/{created['id']}", headers=h)
    assert get_resp.json()["code"] == "stable_code"


def test_update_system_group_requires_special_authorization(client, make_member, grant_permission):
    system_group = _make_system_group("core_system_a")
    grant_permission("membre", "eticmembers.access.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    denied = client.patch(f"/api/v1/groups/{system_group.id}", json={"name": "Renamed"}, headers=h)
    assert denied.status_code == 403
    assert denied.json()["error"]["details"]["required_permission"] == "eticmembers.critical.manage"

    # Grant the special system-override permission -> now allowed.
    grant_permission("membre", "eticmembers.critical.manage")
    allowed = client.patch(f"/api/v1/groups/{system_group.id}", json={"name": "Renamed"}, headers=h)
    assert allowed.status_code == 200
    assert allowed.json()["name"] == "Renamed"


# --------------------------------------------------------------------------- #
# DELETE /groups/{id}                                                          #
# --------------------------------------------------------------------------- #


def test_delete_system_group_refused(client, make_member, grant_permission):
    system_group = _make_system_group("core_system_b")
    grant_permission("membre", "eticmembers.access.manage")
    grant_permission("membre", "eticmembers.critical.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    resp = client.delete(f"/api/v1/groups/{system_group.id}", headers=h)
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "is_system"


def test_delete_group_with_members_requires_confirm(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.access.manage")
    actor = make_member(groups=["membre"])
    h = auth_headers(actor.google_sub, actor.email)

    created = client.post(
        "/api/v1/groups", json={"code": "with_members", "name": "With Members"}, headers=h
    ).json()

    # Attach a second, unrelated member to the new group.
    other = make_member(groups=[])
    session = SessionLocal()
    try:
        session.add(MemberGroup(member_id=other.id, group_id=uuid.UUID(created["id"])))
        session.commit()
    finally:
        session.close()

    refused = client.delete(f"/api/v1/groups/{created['id']}", headers=h)
    assert refused.status_code == 409
    assert refused.json()["error"]["details"]["member_count"] == 1

    confirmed = client.delete(f"/api/v1/groups/{created['id']}?confirm=true", headers=h)
    assert confirmed.status_code == 200
    assert confirmed.json()["deleted"] is True

    # The confirmed delete cascades: the membership rows go away, but the members themselves
    # stay — deleting a group must never delete the people who belonged to it.
    session = SessionLocal()
    try:
        remaining = session.execute(
            select(func.count())
            .select_from(MemberGroup)
            .where(MemberGroup.group_id == uuid.UUID(created["id"]))
        ).scalar_one()
        assert remaining == 0
        assert session.get(Member, other.id) is not None
    finally:
        session.close()


# --------------------------------------------------------------------------- #
# POST/DELETE /groups/{id}/permissions                                        #
# --------------------------------------------------------------------------- #


def test_attach_permission_propagates_to_members_effective_permissions(
    client, make_member, grant_permission
):
    # Actor is in a distinct "managers" group holding permissions.manage, so attaching a
    # permission to the "membre" group does not raise the actor's own permissions
    # (avoids the anti-escalation guard, cahier §18.3).
    grant_permission("managers", "eticmembers.access.manage")
    _make_permission("events.manage")
    actor = make_member(groups=["managers"])
    h = auth_headers(actor.google_sub, actor.email)

    other = make_member(groups=["membre"])

    session = SessionLocal()
    try:
        assert "events.manage" not in rbac.effective_permissions(session, other.id)
    finally:
        session.close()

    group = session_get_group_by_code("membre")
    resp = client.post(
        f"/api/v1/groups/{group.id}/permissions",
        json={"permission_code": "events.manage"},
        headers=h,
    )
    assert resp.status_code == 200
    assert resp.json()["assigned"] is True

    session = SessionLocal()
    try:
        assert "events.manage" in rbac.effective_permissions(session, other.id)
    finally:
        session.close()

    # Detach again -> propagates removal.
    detach = client.delete(f"/api/v1/groups/{group.id}/permissions/events.manage", headers=h)
    assert detach.status_code == 200
    assert detach.json()["removed"] is True

    session = SessionLocal()
    try:
        assert "events.manage" not in rbac.effective_permissions(session, other.id)
    finally:
        session.close()


def test_attach_permission_to_group_requires_permissions_manage(client, make_member):
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)
    group = session_get_group_by_code("membre")
    resp = client.post(
        f"/api/v1/groups/{group.id}/permissions",
        json={"permission_code": "events.manage"},
        headers=h,
    )
    assert resp.status_code == 403


def test_self_escalation_denied(client, make_member, grant_permission):
    """A member of a group cannot grant that group a permission they don't already hold
    themselves — cahier §18.3 anti-escalation."""
    grant_permission("membre", "eticmembers.access.manage")
    _make_permission("reports.read")
    actor = make_member(groups=["membre"])  # actor belongs to "membre"
    h = auth_headers(actor.google_sub, actor.email)

    group = session_get_group_by_code("membre")
    resp = client.post(
        f"/api/v1/groups/{group.id}/permissions",
        json={"permission_code": "reports.read"},
        headers=h,
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "self_escalation"


def test_attach_system_permission_requires_special_authorization(
    client, make_member, grant_permission
):
    grant_permission("autre", "eticmembers.access.manage")
    make_member(groups=["membre"])  # ensure the target group exists
    _make_permission("critical.override", is_system=True)
    actor = make_member(groups=["autre"])  # not a member of target group -> no self-escalation
    h = auth_headers(actor.google_sub, actor.email)

    target_group = session_get_group_by_code("membre")
    resp = client.post(
        f"/api/v1/groups/{target_group.id}/permissions",
        json={"permission_code": "critical.override"},
        headers=h,
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["required_permission"] == "eticmembers.critical.manage"


def test_delete_group_carrying_critical_permissions_requires_system_authority(
    client, make_member, grant_permission
):
    """T5 — ``delete_group`` looked only at the group's own tags, never at the criticality of
    the permissions it carries: deleting the group detached them all at once, disarming every
    member of the group — precisely what ``detach_permission`` refuses one by one."""
    grant_permission("managers", "eticmembers.access.manage")
    actor = make_member(groups=["managers"])
    h = auth_headers(actor.google_sub, actor.email)

    _make_permission("eticmembers.members.manage", is_system=True)
    created = client.post(
        "/api/v1/groups", json={"code": "officiers", "name": "Officiers"}, headers=h
    ).json()
    session = SessionLocal()
    try:
        from app.models import GroupPermission

        perm = session.query(Permission).filter_by(code="eticmembers.members.manage").one()
        session.add(GroupPermission(group_id=uuid.UUID(created["id"]), permission_id=perm.id))
        session.commit()
    finally:
        session.close()

    # One-by-one detach is refused…
    detach = client.delete(
        f"/api/v1/groups/{created['id']}/permissions/eticmembers.members.manage", headers=h
    )
    assert detach.status_code == 403

    # …and so, now, is the bulk delete that would have done the same thing.
    resp = client.delete(f"/api/v1/groups/{created['id']}", headers=h)
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["critical_permissions"] == ["eticmembers.members.manage"]

    grant_permission("managers", "eticmembers.critical.manage")
    allowed = client.delete(f"/api/v1/groups/{created['id']}", headers=h)
    assert allowed.status_code == 200


def test_superadmin_can_attach_a_permission_to_their_own_group(
    client, make_member, grant_permission
):
    """T6 — the wildcard means « holds everything », not « holds the code ``*`` ». Comparing the
    permission code literally against ``effective_permissions`` (which returns the raw ``{"*"}``)
    locked a superadministrateur out of every group they belong to."""
    grant_permission("superadministrateur", "*")
    sa = make_member(groups=["superadministrateur"])
    _make_permission("events.manage")

    group = session_get_group_by_code("superadministrateur")
    resp = client.post(
        f"/api/v1/groups/{group.id}/permissions",
        json={"permission_code": "events.manage"},
        headers=auth_headers(sa.google_sub, sa.email),
    )
    assert resp.status_code == 200
    assert resp.json()["assigned"] is True


# --------------------------------------------------------------------------- #
# GET /groups/{id}/members, /groups/{id}/permissions                          #
# --------------------------------------------------------------------------- #


def test_group_members_and_permissions_views(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.access.manage")
    grant_permission("membre", "eticmembers.profile.read")
    actor = make_member(groups=["membre"])
    h = auth_headers(actor.google_sub, actor.email)

    group = session_get_group_by_code("membre")
    members_resp = client.get(f"/api/v1/groups/{group.id}/members", headers=h)
    assert members_resp.status_code == 200
    assert any(item["id"] == str(actor.id) for item in members_resp.json()["items"])

    perms_resp = client.get(f"/api/v1/groups/{group.id}/permissions", headers=h)
    assert perms_resp.status_code == 200
    codes = {item["code"] for item in perms_resp.json()["items"]}
    assert "eticmembers.profile.read" in codes


def session_get_group_by_code(code: str) -> Group:
    session = SessionLocal()
    try:
        group = session.query(Group).filter_by(code=code).one()
        session.expunge(group)
        return group
    finally:
        session.close()


def test_attach_permission_guards_inherited_group_membership(
    client, make_member, grant_permission, make_position
):
    """Self-escalation must be blocked when the actor holds the group through their *mandate*.

    `attach_permission` used to read ``member_groups`` directly, so a group inherited from a
    position was invisible to the guard: the actor could attach a permission they lacked to a
    group their own position grants them, and gain it."""
    from app.models import Mandate
    from app.services.mandates import current_mandate_year

    grant_permission("managers", "eticmembers.access.manage")
    grant_permission("managers", "eticmembers.access.manage")
    grant_permission("inherited_group", "eticmembers.profile.read")
    position = make_position(code="chef", groups=["inherited_group"])
    actor = make_member(groups=["managers"])

    session = SessionLocal()
    try:
        session.add(Permission(code="eticdocs.manage", name="Secret", is_system=False))
        session.add(
            Mandate(
                member_id=actor.id,
                position_id=position.id,
                mandate_year=current_mandate_year(session),
            )
        )
        session.commit()
    finally:
        session.close()

    group = session_get_group_by_code("inherited_group")
    resp = client.post(
        f"/api/v1/groups/{group.id}/permissions",
        json={"permission_code": "eticdocs.manage"},
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "self_escalation"


# --------------------------------------------------------------------------- #
# core group (superadministrateur)                                             #
# --------------------------------------------------------------------------- #


def _make_superadmin_group_with_wildcard() -> Group:
    """Insert the superadministrateur group carrying the wildcard, as the seed does."""
    from app.models import GroupPermission

    session = SessionLocal()
    try:
        group = Group(code="superadministrateur", name="Super administrateur", is_system=True)
        perm = session.query(Permission).filter_by(code="*").one_or_none()
        if perm is None:
            perm = Permission(code="*", name="Superadministrateur", is_system=True)
            session.add(perm)
        session.add(group)
        session.flush()
        session.add(GroupPermission(group_id=group.id, permission_id=perm.id))
        session.commit()
        session.refresh(group)
        session.expunge(group)
        return group
    finally:
        session.close()


def _superadmin(make_member, grant_permission):
    grant_permission("sa", "*")
    return make_member(groups=["sa"])


def test_core_group_delete_refused_even_for_superadmin(client, make_member, grant_permission):
    group = _make_superadmin_group_with_wildcard()
    sa = _superadmin(make_member, grant_permission)
    resp = client.delete(
        f"/api/v1/groups/{group.id}", headers=auth_headers(sa.google_sub, sa.email)
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "core_group"


def test_core_group_untag_refused_even_for_superadmin(client, make_member, grant_permission):
    group = _make_superadmin_group_with_wildcard()
    sa = _superadmin(make_member, grant_permission)
    resp = client.patch(
        f"/api/v1/groups/{group.id}",
        json={"is_system": False},
        headers=auth_headers(sa.google_sub, sa.email),
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "core_group"


def test_core_group_wildcard_detach_refused_even_for_superadmin(
    client, make_member, grant_permission
):
    group = _make_superadmin_group_with_wildcard()
    sa = _superadmin(make_member, grant_permission)
    resp = client.delete(
        f"/api/v1/groups/{group.id}/permissions/*",
        headers=auth_headers(sa.google_sub, sa.email),
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "core_group"


def test_core_group_is_core_exposed_and_name_editable(client, make_member, grant_permission):
    group = _make_superadmin_group_with_wildcard()
    sa = _superadmin(make_member, grant_permission)
    h = auth_headers(sa.google_sub, sa.email)

    listed = client.get("/api/v1/groups", headers=h).json()["items"]
    by_code = {g["code"]: g for g in listed}
    assert by_code["superadministrateur"]["is_core"] is True
    assert by_code["sa"]["is_core"] is False

    # Renaming stays possible: only deletion and untagging are locked.
    resp = client.patch(f"/api/v1/groups/{group.id}", json={"name": "Racine"}, headers=h)
    assert resp.status_code == 200
    assert resp.json()["name"] == "Racine"
    assert resp.json()["is_system"] is True
