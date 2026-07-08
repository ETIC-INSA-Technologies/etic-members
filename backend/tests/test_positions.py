"""Positions ("postes") endpoint tests + position-driven rights inheritance (cahier §17)."""

from __future__ import annotations

from app.core.db import SessionLocal
from app.models import Mandate
from tests.conftest import auth_headers


def _manager(make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.read")
    grant_permission("membre", "eticmembers.settings.manage")
    return make_member(groups=["membre"])


def test_create_position_computes_is_board(client, make_member, grant_permission):
    m = _manager(make_member, grant_permission)
    h = auth_headers(m.google_sub, m.email)

    resp = client.post(
        "/api/v1/positions",
        json={"code": "president", "name": "Président", "category": "president"},
        headers=h,
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["is_board"] is True
    assert body["category"] == "president"

    resp2 = client.post(
        "/api/v1/positions",
        json={"code": "charge_si", "name": "Chargé SI", "category": "other"},
        headers=h,
    )
    assert resp2.status_code == 201
    assert resp2.json()["is_board"] is False


def test_create_position_rejects_unknown_category(client, make_member, grant_permission):
    m = _manager(make_member, grant_permission)
    resp = client.post(
        "/api/v1/positions",
        json={"code": "x", "name": "X", "category": "supreme_leader"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 422


def test_position_groups_roundtrip_and_update(client, make_member, grant_permission):
    m = _manager(make_member, grant_permission)
    h = auth_headers(m.google_sub, m.email)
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
            "groups": ["app_rights"],
        },
        headers=h,
    )
    assert created.status_code == 201
    assert created.json()["groups"] == ["app_rights"]

    updated = client.patch(
        "/api/v1/positions/responsable_dsi",
        json={"name": "Responsable DSI", "category": "other", "groups": []},
        headers=h,
    )
    assert updated.status_code == 200
    assert updated.json()["groups"] == []


def test_attach_system_group_requires_authority(client, make_member, grant_permission):
    m = _manager(make_member, grant_permission)
    h = auth_headers(m.google_sub, m.email)
    from app.models import Group

    session = SessionLocal()
    try:
        session.add(Group(code="critical", name="Critical", is_system=True))
        session.commit()
    finally:
        session.close()

    resp = client.post(
        "/api/v1/positions",
        json={"code": "p", "name": "P", "category": "other", "groups": ["critical"]},
        headers=h,
    )
    assert resp.status_code == 403


def test_delete_position_in_use_refused(
    client, make_member, grant_permission, make_position
):
    m = _manager(make_member, grant_permission)
    grant_permission("membre", "eticmembers.board.manage")
    holder = make_member(email="h@etic-insa.com")
    pos = make_position(code="charge_si", name="Chargé SI", category="other")

    session = SessionLocal()
    try:
        from app.models import Pole

        if session.query(Pole).filter_by(code="si").one_or_none() is None:
            session.add(Pole(code="si", name="SI", is_system=False))
        session.add(
            Mandate(member_id=holder.id, position_id=pos.id, pole="si", mandate_year="2026-2027")
        )
        session.commit()
    finally:
        session.close()

    resp = client.delete("/api/v1/positions/charge_si", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 409


# --------------------------------------------------------------------------- #
# Position-driven rights inheritance (cahier §17)                             #
# --------------------------------------------------------------------------- #


def _add_mandate(member_id, position_id, mandate_year, pole="si"):
    session = SessionLocal()
    try:
        from app.models import Pole

        if session.query(Pole).filter_by(code=pole).one_or_none() is None:
            session.add(Pole(code=pole, name=pole.title(), is_system=False))
        session.add(
            Mandate(
                member_id=member_id,
                position_id=position_id,
                pole=pole,
                mandate_year=mandate_year,
            )
        )
        session.commit()
    finally:
        session.close()


def test_current_mandate_grants_position_groups(
    make_member, grant_permission, make_position
):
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


def test_past_mandate_does_not_grant_position_groups(
    make_member, grant_permission, make_position
):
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


def test_member_detail_lists_inherited_groups(
    client, make_member, grant_permission, make_position
):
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
