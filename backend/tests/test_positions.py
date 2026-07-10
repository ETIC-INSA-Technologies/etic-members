"""Positions ("postes") endpoint tests + position-driven rights inheritance (cahier §17).

A position belongs to exactly one pole (``positions.pole_id``), so every create/update payload
carries a ``pole`` code and the responses echo it back.
"""

from __future__ import annotations

from app.core.db import SessionLocal
from app.models import Mandate
from tests.conftest import auth_headers


def _manager(make_member, grant_permission):
    grant_permission("membre", "eticmembers.organization.read")
    grant_permission("membre", "eticmembers.organization.manage")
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
    grant_permission("membre", "eticmembers.organization.manage")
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


def _critical_group(code: str = "critical") -> None:
    from app.models import Group

    session = SessionLocal()
    try:
        session.add(Group(code=code, name=code.title(), is_system=True))
        session.commit()
    finally:
        session.close()


def test_delete_critical_position_refused(client, make_member, grant_permission, make_position):
    """A position granting a critical group is critical and undeletable."""
    m = _manager(make_member, grant_permission)
    _critical_group()
    make_position(code="president_crit", category="president", groups=["critical"])

    resp = client.delete(
        "/api/v1/positions/president_crit", headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "is_critical"


def test_position_stops_being_critical_when_its_last_critical_group_is_detached(
    client, make_member, grant_permission, make_position
):
    """The production bug: criticality follows the groups, and deletion unlocks with it.

    Detaching the critical group needs the system authority; once detached, the position is
    an ordinary one and any settings manager may delete it."""
    m = _manager(make_member, grant_permission)
    grant_permission("membre", "eticmembers.critical.manage")
    h = auth_headers(m.google_sub, m.email)
    _critical_group()
    make_position(code="legacy", name="Legacy", category="other", groups=["critical"])

    assert client.get("/api/v1/positions", headers=h).json()["items"][0]["is_critical"] is True

    detached = client.patch(
        "/api/v1/positions/legacy",
        json={"name": "Legacy", "category": "other", "pole": "si", "groups": []},
        headers=h,
    )
    assert detached.status_code == 200
    assert detached.json()["is_critical"] is False

    assert client.delete("/api/v1/positions/legacy", headers=h).status_code == 200


def test_detach_critical_group_from_position_requires_authority(
    client, make_member, grant_permission, make_position
):
    """Without the system authority, a settings manager cannot strip the critical group —
    so they cannot declassify the position to unlock its deletion."""
    m = _manager(make_member, grant_permission)  # no eticmembers.critical.manage
    h = auth_headers(m.google_sub, m.email)
    _critical_group()
    make_position(code="legacy", name="Legacy", category="other", groups=["critical"])

    stripped = client.patch(
        "/api/v1/positions/legacy",
        json={"name": "Legacy", "category": "other", "pole": "si", "groups": []},
        headers=h,
    )
    assert stripped.status_code == 403
    assert stripped.json()["error"]["details"]["critical_groups"] == ["critical"]
    assert client.delete("/api/v1/positions/legacy", headers=h).status_code == 403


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


# --------------------------------------------------------------------------- #
# The mandate as an RBAC edge: anti-escalation (cahier §18.3)                  #
# --------------------------------------------------------------------------- #


def _board_manager(make_member, grant_permission, email="bm@etic-insa.com"):
    grant_permission("membre", "eticmembers.organization.manage")
    return make_member(groups=["membre"], email=email)


def test_cannot_seat_anyone_on_a_critical_position_without_system_authority(
    client, make_member, grant_permission, make_position
):
    """`board.manage` alone must not hand out a critical position — its groups come with it."""
    actor = _board_manager(make_member, grant_permission)
    _critical_group()
    pos = make_position(code="president_crit", category="president", groups=["critical"])
    target = make_member(email="target@etic-insa.com")

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "position_id": str(pos.id),
            "mandate_year": "2026-2027",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["critical_groups"] == ["critical"]


def test_cannot_unseat_a_critical_position_holder_without_system_authority(
    client, make_member, grant_permission, make_position
):
    """Nor take one away: that is how one strips an officer of their powers."""
    actor = _board_manager(make_member, grant_permission)
    _critical_group()
    pos = make_position(code="president_crit", category="president", groups=["critical"])
    holder = make_member(email="holder@etic-insa.com")
    _add_mandate(holder.id, pos.id, "2026-2027")

    session = SessionLocal()
    try:
        mandate_id = session.query(Mandate).filter_by(member_id=holder.id).one().id
    finally:
        session.close()

    resp = client.delete(
        f"/api/v1/mandate/mandates/{mandate_id}",
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 403


def test_cannot_seat_self_on_a_position_granting_rights_one_lacks(
    client, make_member, grant_permission, make_position
):
    """Self-escalation via the mandate: the position grants a group the actor does not hold."""
    actor = _board_manager(make_member, grant_permission)
    grant_permission("elevated", "eticmembers.members.manage")
    pos = make_position(code="responsable_dsi", groups=["elevated"])

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(actor.id),
            "position_id": str(pos.id),
            "mandate_year": "2026-2027",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "self_escalation"


def test_can_seat_self_on_a_position_granting_nothing_new(
    client, make_member, grant_permission, make_position
):
    """The guard is about *rights gained*, not about self-assignment as such."""
    actor = _board_manager(make_member, grant_permission)
    pos = make_position(code="charge_si", groups=[])

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(actor.id),
            "position_id": str(pos.id),
            "mandate_year": "2026-2027",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 201
