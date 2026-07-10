"""Mandate endpoint tests (cahier §15, §22.6).

A mandate now references a *position* (the official function). The controlled category, the
human label and the pole live on the position, so the payloads carry ``position_id`` only and
the responses expose ``position`` (name), ``category`` and ``pole`` read through it.
"""

from __future__ import annotations

from app.core.db import SessionLocal
from app.models import Mandate
from tests.conftest import auth_headers


def _create_mandate_row(member_id, position_id, mandate_year: str) -> None:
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


# --------------------------------------------------------------------------- #
# GET /mandate/current-president                                        #
# --------------------------------------------------------------------------- #


def test_current_president_none_returns_clear_error(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.org.read")
    m = make_member(groups=["membre"])
    resp = client.get(
        "/api/v1/mandate/current-president", headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "not_found"


def test_current_president_single(client, make_member, grant_permission, make_position):
    grant_permission("membre", "eticmembers.org.read")
    caller = make_member(groups=["membre"])
    president = make_member(email="president@etic-insa.com")
    pos = make_position(code="president", name="Président", category="president", pole="presidence")

    _create_mandate_row(president.id, pos.id, "2026-2027")

    resp = client.get(
        "/api/v1/mandate/current-president",
        headers=auth_headers(caller.google_sub, caller.email),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["id"] == str(president.id)
    assert body["email"] == president.email
    assert body["mandate"]["position"] == "Président"
    assert body["mandate"]["pole"] == "presidence"
    assert body["mandate"]["mandate_year"] == "2026-2027"
    assert body["mandate"]["category"] == "president"


def test_current_president_requires_permission(client, make_member):
    m = make_member()
    resp = client.get(
        "/api/v1/mandate/current-president", headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "forbidden"


# --------------------------------------------------------------------------- #
# GET /mandate/current-board                                             #
# --------------------------------------------------------------------------- #


def test_current_board_empty_when_no_mandates(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.org.read")
    m = make_member(groups=["membre"])
    resp = client.get("/api/v1/mandate/current-board", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 200
    assert resp.json() == {"items": []}


def test_current_board_lists_current_mandate_year_only(
    client, make_member, grant_permission, make_position
):
    grant_permission("membre", "eticmembers.org.read")
    caller = make_member(groups=["membre"])
    president = make_member(email="president2@etic-insa.com")
    old_member = make_member(email="old@etic-insa.com")
    pres_pos = make_position(
        code="president", name="Président", category="president", pole="presidence"
    )
    old_pos = make_position(code="ancien_tresorier", name="Ancien trésorier")

    _create_mandate_row(president.id, pres_pos.id, "2026-2027")
    _create_mandate_row(old_member.id, old_pos.id, "2024-2025")

    resp = client.get(
        "/api/v1/mandate/current-board", headers=auth_headers(caller.google_sub, caller.email)
    )
    assert resp.status_code == 200
    items = resp.json()["items"]
    assert len(items) == 1
    assert items[0]["mandate_year"] == "2026-2027"
    assert items[0]["id"] == str(president.id)


# --------------------------------------------------------------------------- #
# POST /mandate/mandates                                                 #
# --------------------------------------------------------------------------- #


def test_create_mandate_success_and_audit(client, make_member, grant_permission, make_position):
    grant_permission("membre", "eticmembers.org.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="target@etic-insa.com")
    pos = make_position(name="Responsable commercial", category="member", pole="commercial")

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "position_id": str(pos.id),
            "mandate_year": "2026-2027",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["position_id"] == str(pos.id)
    assert body["pole"] == "commercial"
    assert body["mandate_year"] == "2026-2027"

    from app.models import Log

    session = SessionLocal()
    try:
        entries = session.query(Log).filter_by(action="mandate.created").all()
        assert len(entries) == 1
        assert entries[0].new_value["position"] == "Responsable commercial"
    finally:
        session.close()


def test_create_mandate_rejected_for_functional_account(
    client, make_member, grant_permission, make_position
):
    grant_permission("membre", "eticmembers.org.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="dsi@etic-insa.com", account_type="functional")
    pos = make_position(name="Responsable commercial", category="member", pole="commercial")

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "position_id": str(pos.id),
            "mandate_year": "2026-2027",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 409


def test_create_mandate_invalid_mandate_year_format(
    client, make_member, grant_permission, make_position
):
    grant_permission("membre", "eticmembers.org.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="target2@etic-insa.com")
    pos = make_position(category="member")

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "position_id": str(pos.id),
            "mandate_year": "2026/2027",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 422


def test_create_mandate_inconsistent_mandate_year(
    client, make_member, grant_permission, make_position
):
    grant_permission("membre", "eticmembers.org.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="target3@etic-insa.com")
    pos = make_position(category="member")

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "position_id": str(pos.id),
            "mandate_year": "2026-2028",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 422


def test_create_mandate_rejects_exact_duplicate(
    client, make_member, grant_permission, make_position
):
    grant_permission("membre", "eticmembers.org.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="target4@etic-insa.com")
    pos = make_position(category="member")

    payload = {
        "member_id": str(target.id),
        "position_id": str(pos.id),
        "mandate_year": "2026-2027",
    }
    h = auth_headers(actor.google_sub, actor.email)
    first = client.post("/api/v1/mandate/mandates", json=payload, headers=h)
    assert first.status_code == 201

    second = client.post("/api/v1/mandate/mandates", json=payload, headers=h)
    assert second.status_code == 409
    assert second.json()["error"]["code"] == "conflict"


def test_create_mandate_rejects_second_position_on_same_year(
    client, make_member, grant_permission, make_position
):
    """No cumul des mandats: one position per member and per mandate year (cahier §8.7)."""
    grant_permission("membre", "eticmembers.org.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="cumul@etic-insa.com")
    held = make_position(name="Responsable commercial", category="member", pole="commercial")
    other = make_position(name="Chargé SI", category="member", pole="si")

    h = auth_headers(actor.google_sub, actor.email)
    first = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "position_id": str(held.id),
            "mandate_year": "2026-2027",
        },
        headers=h,
    )
    assert first.status_code == 201

    second = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "position_id": str(other.id),
            "mandate_year": "2026-2027",
        },
        headers=h,
    )
    assert second.status_code == 409
    error = second.json()["error"]
    assert error["code"] == "conflict"
    # The refusal names the position that already occupies the year.
    assert error["details"]["position"] == "Responsable commercial"
    assert error["details"]["reason"] == "member_already_has_mandate"


def test_create_mandate_allows_same_member_on_another_year(
    client, make_member, grant_permission, make_position
):
    """The rule is per year: successive mandates on distinct years stay legal."""
    grant_permission("membre", "eticmembers.org.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="successive@etic-insa.com")
    pos = make_position(category="member")

    h = auth_headers(actor.google_sub, actor.email)
    for year in ("2025-2026", "2026-2027"):
        resp = client.post(
            "/api/v1/mandate/mandates",
            json={
                "member_id": str(target.id),
                "position_id": str(pos.id),
                "mandate_year": year,
            },
            headers=h,
        )
        assert resp.status_code == 201


def test_update_mandate_rejects_year_already_served(
    client, make_member, grant_permission, make_position
):
    """Moving a mandate onto a year the member already serves is refused."""
    grant_permission("membre", "eticmembers.org.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="move@etic-insa.com")
    pos_a = make_position(category="member")
    pos_b = make_position(category="member")

    h = auth_headers(actor.google_sub, actor.email)
    old = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "position_id": str(pos_a.id),
            "mandate_year": "2025-2026",
        },
        headers=h,
    )
    assert old.status_code == 201
    recent = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "position_id": str(pos_b.id),
            "mandate_year": "2026-2027",
        },
        headers=h,
    )
    assert recent.status_code == 201

    # Dragging the 2025-2026 mandate onto 2026-2027 would give the member two positions there.
    clash = client.patch(
        f"/api/v1/mandate/mandates/{old.json()['id']}",
        json={"position_id": str(pos_a.id), "mandate_year": "2026-2027"},
        headers=h,
    )
    assert clash.status_code == 409
    assert clash.json()["error"]["details"]["reason"] == "member_already_has_mandate"

    # Changing only the position of an existing mandate is unaffected.
    same_year = client.patch(
        f"/api/v1/mandate/mandates/{old.json()['id']}",
        json={"position_id": str(pos_b.id), "mandate_year": "2025-2026"},
        headers=h,
    )
    assert same_year.status_code == 200


def test_create_mandate_enforces_single_current_president(
    client, make_member, grant_permission, make_position
):
    grant_permission("membre", "eticmembers.org.manage")
    actor = make_member(groups=["membre"])
    p1 = make_member(email="p1@etic-insa.com")
    p2 = make_member(email="p2@etic-insa.com")
    pos = make_position(code="president", name="Président", category="president", pole="presidence")
    h = auth_headers(actor.google_sub, actor.email)

    first = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(p1.id),
            "position_id": str(pos.id),
            "mandate_year": "2026-2027",
        },
        headers=h,
    )
    assert first.status_code == 201

    second = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(p2.id),
            "position_id": str(pos.id),
            "mandate_year": "2026-2027",
        },
        headers=h,
    )
    assert second.status_code == 409
    assert second.json()["error"]["code"] == "conflict"


def test_create_mandate_requires_board_manage(client, make_member, make_position):
    m = make_member()
    pos = make_position(category="other")
    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(m.id),
            "position_id": str(pos.id),
            "mandate_year": "2026-2027",
        },
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 403


def test_create_mandate_rejects_unknown_position(client, make_member, grant_permission):
    import uuid as _uuid

    grant_permission("membre", "eticmembers.org.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="badpos@etic-insa.com")

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "position_id": str(_uuid.uuid4()),
            "mandate_year": "2026-2027",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 422


def test_single_treasurer_per_mandate_year(client, make_member, grant_permission, make_position):
    grant_permission("membre", "eticmembers.org.manage")
    actor = make_member(groups=["membre"])
    t1 = make_member(email="t1@etic-insa.com")
    t2 = make_member(email="t2@etic-insa.com")
    pos = make_position(code="tresorier", name="Trésorier", category="treasurer")
    h = auth_headers(actor.google_sub, actor.email)

    base = {"position_id": str(pos.id), "mandate_year": "2026-2027"}
    first = client.post(
        "/api/v1/mandate/mandates", json={**base, "member_id": str(t1.id)}, headers=h
    )
    assert first.status_code == 201
    second = client.post(
        "/api/v1/mandate/mandates", json={**base, "member_id": str(t2.id)}, headers=h
    )
    assert second.status_code == 409


def test_list_mandates_and_mandate_years(client, make_member, grant_permission, make_position):
    grant_permission("membre", "eticmembers.org.read")
    caller = make_member(groups=["membre"])
    p = make_member(email="listp@etic-insa.com")
    pres = make_position(code="president", name="Président", category="president")
    memb = make_position(code="membre_ca", name="Membre", category="member")
    _create_mandate_row(p.id, pres.id, "2026-2027")
    _create_mandate_row(p.id, memb.id, "2024-2025")
    h = auth_headers(caller.google_sub, caller.email)

    years = client.get("/api/v1/mandate/mandate-years", headers=h)
    assert years.status_code == 200
    assert years.json()["items"] == ["2026-2027", "2024-2025"]

    rows = client.get("/api/v1/mandate/mandates?mandate_year=2024-2025", headers=h)
    assert rows.status_code == 200
    items = rows.json()["items"]
    assert len(items) == 1
    assert items[0]["mandate_year"] == "2024-2025"
    assert items[0]["category"] == "member"
    assert items[0]["position"] == "Membre"


def test_update_and_delete_mandate(client, make_member, grant_permission, make_position):
    grant_permission("membre", "eticmembers.org.manage")
    grant_permission("membre", "eticmembers.org.read")
    actor = make_member(groups=["membre"])
    target = make_member(email="upd@etic-insa.com")
    memb = make_position(code="membre_ca", name="Membre", category="member")
    treas = make_position(code="tresorier", name="Trésorier adjoint", category="treasurer")
    h = auth_headers(actor.google_sub, actor.email)

    created = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "position_id": str(memb.id),
            "mandate_year": "2026-2027",
        },
        headers=h,
    )
    assert created.status_code == 201
    mandate_id = created.json()["id"]

    updated = client.patch(
        f"/api/v1/mandate/mandates/{mandate_id}",
        json={
            "position_id": str(treas.id),
            "mandate_year": "2026-2027",
        },
        headers=h,
    )
    assert updated.status_code == 200
    assert updated.json()["position_id"] == str(treas.id)

    rows = client.get("/api/v1/mandate/mandates?mandate_year=2026-2027", headers=h)
    assert rows.json()["items"][0]["category"] == "treasurer"

    deleted = client.delete(f"/api/v1/mandate/mandates/{mandate_id}", headers=h)
    assert deleted.status_code == 204

    rows = client.get("/api/v1/mandate/mandates?mandate_year=2026-2027", headers=h)
    assert rows.json()["items"] == []


def test_current_officers(client, make_member, grant_permission, make_position):
    grant_permission("membre", "eticmembers.org.read")
    caller = make_member(groups=["membre"])
    pres = make_member(email="offp@etic-insa.com")
    treas = make_member(email="offt@etic-insa.com")
    pres_pos = make_position(
        code="president", name="Président", category="president", pole="presidence"
    )
    treas_pos = make_position(code="tresorier", name="Trésorier", category="treasurer")
    _create_mandate_row(pres.id, pres_pos.id, "2026-2027")
    _create_mandate_row(treas.id, treas_pos.id, "2026-2027")

    resp = client.get(
        "/api/v1/mandate/current-officers", headers=auth_headers(caller.google_sub, caller.email)
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["mandate_year"] == "2026-2027"
    assert body["president"]["id"] == str(pres.id)
    assert body["treasurer"]["id"] == str(treas.id)
    assert body["secretary_general"] is None


# --------------------------------------------------------------------------- #
# Mandate changeover date (current mandate year computation)                   #
# --------------------------------------------------------------------------- #


def test_current_mandate_year_changeover_boundaries():
    """User-facing rule: with the default 1st April, mandate 2026-2027 starts on
    2026-04-01 and is preceded by mandate 2025-2026."""
    from datetime import date

    from app.services.mandates import current_mandate_year

    session = SessionLocal()
    try:
        # Default changeover (04-01, from the .env default).
        assert current_mandate_year(session, today=date(2026, 3, 31)) == "2025-2026"
        assert current_mandate_year(session, today=date(2026, 4, 1)) == "2026-2027"
        assert current_mandate_year(session, today=date(2026, 12, 15)) == "2026-2027"
        assert current_mandate_year(session, today=date(2027, 3, 31)) == "2026-2027"
    finally:
        session.close()


def test_changeover_setting_drives_current_board(
    client, make_member, grant_permission, make_position
):
    """Changing the mandate_changeover setting flips which year is 'current'."""
    from datetime import date, timedelta

    grant_permission("membre", "eticmembers.org.read")
    grant_permission("membre", "eticmembers.settings.manage")
    caller = make_member(groups=["membre"])
    h = auth_headers(caller.google_sub, caller.email)
    holder = make_member(email="holder@etic-insa.com")
    pos = make_position(code="membre_ca", name="Membre CA", category="board")

    today = date.today()
    passed = today - timedelta(days=1)
    ahead = today + timedelta(days=1)

    year_if_passed = f"{today.year}-{today.year + 1}"
    year_if_ahead = f"{today.year - 1}-{today.year}"

    _create_mandate_row(holder.id, pos.id, year_if_passed)
    _create_mandate_row(holder.id, pos.id, year_if_ahead)

    def set_changeover(d: date) -> None:
        resp = client.patch(
            "/api/v1/settings",
            json={"mandate_changeover": f"{d.month:02d}-{d.day:02d}"},
            headers=h,
        )
        assert resp.status_code == 200

    def current_years() -> set[str]:
        body = client.get("/api/v1/mandate/current-board", headers=h).json()
        return {item["mandate_year"] for item in body["items"]}

    # Changeover yesterday => the new mandate year has started.
    if (passed.month, passed.day) <= (today.month, today.day):
        set_changeover(passed)
        assert current_years() == {year_if_passed}

    # Changeover tomorrow => still in the previous mandate year.
    if (ahead.month, ahead.day) >= (today.month, today.day):
        set_changeover(ahead)
        assert current_years() == {year_if_ahead}

    # /mandate-years exposes the computed current year.
    set_changeover(passed if (passed.month, passed.day) <= (today.month, today.day) else ahead)
    years_body = client.get("/api/v1/mandate/mandate-years", headers=h).json()
    assert "current" in years_body


def test_selectable_mandate_years_range_and_anticipation():
    """The dropdown list runs from the start year to the current one, revealing the
    next year exactly one month before the changeover date."""
    import uuid
    from datetime import date

    from app.services import app_settings
    from app.services.mandates import selectable_mandate_years

    session = SessionLocal()
    try:
        app_settings.update(
            session,
            changes={"mandate_changeover": "04-01", "mandate_start_year": 2010},
            actor_member_id=uuid.uuid4(),
        )

        # Mid mandate 2026-2027: full list, most recent first, no next year yet.
        years = selectable_mandate_years(session, today=date(2026, 6, 1))
        assert years[0] == "2026-2027"
        assert years[-1] == "2010-2011"
        assert "2027-2028" not in years
        assert len(years) == 17  # 2010-2011 … 2026-2027 inclusive

        # Just before the one-month window opens: still no next year.
        assert "2027-2028" not in selectable_mandate_years(session, today=date(2027, 2, 28))

        # Exactly one month before the 2027-04-01 changeover: next year appears.
        early = selectable_mandate_years(session, today=date(2027, 3, 1))
        assert early[0] == "2027-2028"
        assert early[1] == "2026-2027"
    finally:
        session.close()
