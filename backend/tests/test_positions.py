"""Positions ("postes") endpoint tests + position-driven rights inheritance (cahier §17).

A position belongs to exactly one pole (``positions.pole_id``), so every create/update payload
carries a ``pole`` code and the responses echo it back.
"""

from __future__ import annotations

from app.core.db import SessionLocal
from app.models import Mandate
from tests.conftest import auth_headers


def _manager(make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.read")
    grant_permission("membre", "eticmembers.settings.manage")
    return make_member(groups=["membre"])


def test_create_position_computes_is_board(client, make_member, grant_permission, make_pole):
    m = _manager(make_member, grant_permission)
    h = auth_headers(m.google_sub, m.email)

    make_pole("presidence", "Présidence")
    make_pole("si", "SI")

    resp = client.post(
        "/api/v1/positions",
        json={
            "code": "president",
            "name": "Président",
            "category": "president",
            "pole": "presidence",
        },
        headers=h,
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["is_board"] is True
    assert body["category"] == "president"
    assert body["pole"] == "presidence"

    resp2 = client.post(
        "/api/v1/positions",
        json={"code": "charge_si", "name": "Chargé SI", "category": "other", "pole": "si"},
        headers=h,
    )
    assert resp2.status_code == 201
    assert resp2.json()["is_board"] is False
    assert resp2.json()["pole"] == "si"


def test_create_position_rejects_unknown_category(client, make_member, grant_permission, make_pole):
    m = _manager(make_member, grant_permission)
    make_pole("si", "SI")
    resp = client.post(
        "/api/v1/positions",
        json={"code": "x", "name": "X", "category": "supreme_leader", "pole": "si"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 422


def test_create_position_unknown_pole_rejected(client, make_member, grant_permission):
    """The pole moved from the mandate onto the position: it is validated here now."""
    m = _manager(make_member, grant_permission)
    resp = client.post(
        "/api/v1/positions",
        json={"code": "x", "name": "X", "category": "other", "pole": "does_not_exist"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 422
    assert resp.json()["error"]["details"]["field"] == "pole"


def test_update_position_changes_pole(client, make_member, grant_permission, make_pole):
    m = _manager(make_member, grant_permission)
    h = auth_headers(m.google_sub, m.email)
    make_pole("si", "SI")
    make_pole("commercial", "Commercial")

    client.post(
        "/api/v1/positions",
        json={"code": "charge_si", "name": "Chargé SI", "category": "other", "pole": "si"},
        headers=h,
    )
    resp = client.patch(
        "/api/v1/positions/charge_si",
        json={"name": "Chargé SI", "category": "other", "pole": "commercial", "groups": []},
        headers=h,
    )
    assert resp.status_code == 200
    assert resp.json()["pole"] == "commercial"


def test_position_groups_roundtrip_and_update(client, make_member, grant_permission, make_pole):
    m = _manager(make_member, grant_permission)
    h = auth_headers(m.google_sub, m.email)
    make_pole("si", "SI")
    # A non-system group can be attached without special authority.
    from app.models import Group

    session = SessionLocal()
    try:
        session.add(Group(code="app_rights", name="Application Rights", is_system=False))
        session.commit()
    finally:
        session.close()

    created = client.post(
        "/api/v1/positions",
        json={
            "code": "responsable_dsi",
            "name": "Responsable DSI",
            "category": "other",
            "pole": "si",
            "groups": ["app_rights"],
        },
        headers=h,
    )
    assert created.status_code == 201
    assert created.json()["groups"] == ["app_rights"]

    updated = client.patch(
        "/api/v1/positions/responsable_dsi",
        json={"name": "Responsable DSI", "category": "other", "pole": "si", "groups": []},
        headers=h,
    )
    assert updated.status_code == 200
    assert updated.json()["groups"] == []


def test_attach_system_group_requires_authority(client, make_member, grant_permission, make_pole):
    m = _manager(make_member, grant_permission)
    h = auth_headers(m.google_sub, m.email)
    make_pole("si", "SI")
    from app.models import Group

    session = SessionLocal()
    try:
        session.add(Group(code="critical", name="Critical", is_system=True))
        session.commit()
    finally:
        session.close()

    resp = client.post(
        "/api/v1/positions",
        json={"code": "p", "name": "P", "category": "other", "pole": "si", "groups": ["critical"]},
        headers=h,
    )
    assert resp.status_code == 403


def test_delete_position_in_use_refused(client, make_member, grant_permission, make_position):
    m = _manager(make_member, grant_permission)
    grant_permission("membre", "eticmembers.board.manage")
    holder = make_member(email="h@etic-insa.com")
    pos = make_position(code="charge_si", name="Chargé SI", category="other")

    session = SessionLocal()
    try:
        session.add(Mandate(member_id=holder.id, position_id=pos.id, mandate_year="2026-2027"))
        session.commit()
    finally:
        session.close()

    resp = client.delete("/api/v1/positions/charge_si", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 409


def test_delete_system_position_refused(client, make_member, grant_permission, make_pole):
    from app.models import Position
    from app.models.position import compute_is_board

    m = _manager(make_member, grant_permission)
    pole = make_pole("si", "SI")

    session = SessionLocal()
    try:
        session.add(
            Position(
                code="president_sys",
                name="Président (système)",
                category="president",
                pole_id=pole.id,
                is_board=compute_is_board("president"),
                is_system=True,
            )
        )
        session.commit()
    finally:
        session.close()

    resp = client.delete(
        "/api/v1/positions/president_sys", headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "forbidden"
    assert resp.json()["error"]["details"]["reason"] == "is_system"


# --------------------------------------------------------------------------- #
# Position-driven rights inheritance (cahier §17)                             #
# --------------------------------------------------------------------------- #


def _add_mandate(member_id, position_id, mandate_year):
    session = SessionLocal()
    try:
        session.add(
            Mandate(
                member_id=member_id,
                position_id=position_id,
                mandate_year=mandate_year,
            )
        )
        session.commit()
    finally:
        session.close()


def test_current_mandate_grants_position_groups(make_member, grant_permission, make_position):
    """A member holding a position on the current mandate inherits its groups' permissions."""
    from app.services import rbac
    from app.services.mandates import current_mandate_year

    grant_permission("app_rights", "eticdocs.manage")
    pos = make_position(code="responsable_dsi", name="Responsable DSI", groups=["app_rights"])
    member = make_member()

    session = SessionLocal()
    try:
        current = current_mandate_year(session)
    finally:
        session.close()

    _add_mandate(member.id, pos.id, current)

    session = SessionLocal()
    try:
        perms = rbac.effective_permissions(session, member.id)
        assert "eticdocs.manage" in perms
        assert rbac.has_permission(session, member.id, "eticdocs.manage")
    finally:
        session.close()


def test_past_mandate_does_not_grant_position_groups(make_member, grant_permission, make_position):
    """A position held only on a past mandate grants none of its groups today."""
    from app.services import rbac

    grant_permission("app_rights", "eticdocs.manage")
    pos = make_position(code="responsable_dsi", name="Responsable DSI", groups=["app_rights"])
    member = make_member()

    # 2000-2001 is never the current mandate year.
    _add_mandate(member.id, pos.id, "2000-2001")

    session = SessionLocal()
    try:
        perms = rbac.effective_permissions(session, member.id)
        assert "eticdocs.manage" not in perms
    finally:
        session.close()


def test_member_detail_lists_inherited_groups(client, make_member, grant_permission, make_position):
    admin_grp = "membre"
    grant_permission(admin_grp, "eticmembers.members.read")
    grant_permission("app_rights", "eticdocs.manage")
    admin = make_member(groups=[admin_grp])
    pos = make_position(code="responsable_dsi", name="Responsable DSI", groups=["app_rights"])
    target = make_member(email="dsi.holder@etic-insa.com")

    from app.services.mandates import current_mandate_year

    session = SessionLocal()
    try:
        current = current_mandate_year(session)
    finally:
        session.close()
    _add_mandate(target.id, pos.id, current)

    resp = client.get(
        f"/api/v1/members/{target.id}", headers=auth_headers(admin.google_sub, admin.email)
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["groups"] == []  # nothing assigned directly
    inherited = body["inherited_groups"]
    assert len(inherited) == 1
    assert inherited[0]["code"] == "app_rights"
    assert inherited[0]["position_name"] == "Responsable DSI"
    assert "eticdocs.manage" in body["permissions"]
