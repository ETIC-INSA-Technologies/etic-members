"""Mandate endpoint tests (cahier §15, §22.6)."""

from __future__ import annotations

from app.core.db import SessionLocal
from app.models import Mandate, Pole
from tests.conftest import auth_headers


def _ensure_pole(code: str, name: str | None = None) -> None:
    session = SessionLocal()
    try:
        existing = session.query(Pole).filter_by(code=code).one_or_none()
        if existing is None:
            session.add(Pole(code=code, name=name or code.title(), is_system=False))
            session.commit()
    finally:
        session.close()


def _create_mandate_row(
    member_id, role: str, pole: str, school_year: str, type_: str = "other"
) -> None:
    session = SessionLocal()
    try:
        session.add(
            Mandate(
                member_id=member_id,
                type=type_,
                role=role,
                pole=pole,
                school_year=school_year,
            )
        )
        session.commit()
    finally:
        session.close()


# --------------------------------------------------------------------------- #
# GET /mandate/current-president                                        #
# --------------------------------------------------------------------------- #


def test_current_president_none_returns_clear_error(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.president.read")
    m = make_member(groups=["membre"])
    resp = client.get(
        "/api/v1/mandate/current-president", headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "not_found"


def test_current_president_single(client, make_member, grant_permission):
    _ensure_pole("presidence", "Présidence")
    grant_permission("membre", "eticmembers.president.read")
    caller = make_member(groups=["membre"])
    president = make_member(email="president@etic-insa.com")

    _create_mandate_row(president.id, "Président", "presidence", "2026-2027", "president")

    resp = client.get(
        "/api/v1/mandate/current-president",
        headers=auth_headers(caller.google_sub, caller.email),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["id"] == str(president.id)
    assert body["email"] == president.email
    assert body["mandate"]["role"] == "Président"
    assert body["mandate"]["pole"] == "presidence"
    assert body["mandate"]["school_year"] == "2026-2027"
    assert body["mandate"]["type"] == "president"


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
    grant_permission("membre", "eticmembers.board.read")
    m = make_member(groups=["membre"])
    resp = client.get(
        "/api/v1/mandate/current-board", headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 200
    assert resp.json() == {"items": []}


def test_current_board_lists_current_school_year_only(client, make_member, grant_permission):
    _ensure_pole("presidence", "Présidence")
    _ensure_pole("commercial", "Commercial")
    grant_permission("membre", "eticmembers.board.read")
    caller = make_member(groups=["membre"])
    president = make_member(email="president2@etic-insa.com")
    old_member = make_member(email="old@etic-insa.com")

    _create_mandate_row(president.id, "Président", "presidence", "2026-2027", "president")
    _create_mandate_row(old_member.id, "Ancien trésorier", "commercial", "2024-2025")

    resp = client.get(
        "/api/v1/mandate/current-board", headers=auth_headers(caller.google_sub, caller.email)
    )
    assert resp.status_code == 200
    items = resp.json()["items"]
    assert len(items) == 1
    assert items[0]["school_year"] == "2026-2027"
    assert items[0]["id"] == str(president.id)


# --------------------------------------------------------------------------- #
# POST /mandate/mandates                                                 #
# --------------------------------------------------------------------------- #


def test_create_mandate_success_and_audit(client, make_member, grant_permission):
    _ensure_pole("commercial", "Commercial")
    grant_permission("membre", "eticmembers.board.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="target@etic-insa.com")

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "type": "member",
            "title": "Responsable commercial",
            "pole": "commercial",
            "school_year": "2026-2027",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["role"] == "Responsable commercial"
    assert body["pole"] == "commercial"
    assert body["school_year"] == "2026-2027"

    from app.models import Log

    session = SessionLocal()
    try:
        entries = session.query(Log).filter_by(action="mandate.created").all()
        assert len(entries) == 1
        assert entries[0].new_value["role"] == "Responsable commercial"
    finally:
        session.close()


def test_create_mandate_rejected_for_functional_account(client, make_member, grant_permission):
    _ensure_pole("commercial", "Commercial")
    grant_permission("membre", "eticmembers.board.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="dsi@etic-insa.com", account_type="functional")

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "type": "member",
            "title": "Responsable commercial",
            "pole": "commercial",
            "school_year": "2026-2027",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 409


def test_create_mandate_invalid_school_year_format(client, make_member, grant_permission):
    _ensure_pole("commercial", "Commercial")
    grant_permission("membre", "eticmembers.board.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="target2@etic-insa.com")

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "type": "member",
            "title": "Responsable commercial",
            "pole": "commercial",
            "school_year": "2026/2027",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 422


def test_create_mandate_inconsistent_school_year(client, make_member, grant_permission):
    _ensure_pole("commercial", "Commercial")
    grant_permission("membre", "eticmembers.board.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="target3@etic-insa.com")

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "type": "member",
            "title": "Responsable commercial",
            "pole": "commercial",
            "school_year": "2026-2028",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 422


def test_create_mandate_rejects_exact_duplicate(client, make_member, grant_permission):
    _ensure_pole("commercial", "Commercial")
    grant_permission("membre", "eticmembers.board.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="target4@etic-insa.com")

    payload = {
        "member_id": str(target.id),
        "type": "member",
            "title": "Responsable commercial",
        "pole": "commercial",
        "school_year": "2026-2027",
    }
    h = auth_headers(actor.google_sub, actor.email)
    first = client.post("/api/v1/mandate/mandates", json=payload, headers=h)
    assert first.status_code == 201

    second = client.post("/api/v1/mandate/mandates", json=payload, headers=h)
    assert second.status_code == 409
    assert second.json()["error"]["code"] == "conflict"


def test_create_mandate_enforces_single_current_president(client, make_member, grant_permission):
    _ensure_pole("presidence", "Présidence")
    grant_permission("membre", "eticmembers.board.manage")
    actor = make_member(groups=["membre"])
    p1 = make_member(email="p1@etic-insa.com")
    p2 = make_member(email="p2@etic-insa.com")
    h = auth_headers(actor.google_sub, actor.email)

    first = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(p1.id),
            "type": "president",
            "title": "Président",
            "pole": "presidence",
            "school_year": "2026-2027",
        },
        headers=h,
    )
    assert first.status_code == 201

    second = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(p2.id),
            "type": "president",
            "title": "Président",
            "pole": "presidence",
            "school_year": "2026-2027",
        },
        headers=h,
    )
    assert second.status_code == 409
    assert second.json()["error"]["code"] == "conflict"


def test_create_mandate_unknown_pole_rejected(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.board.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="target5@etic-insa.com")

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "type": "other",
            "title": "Responsable inconnu",
            "pole": "does_not_exist",
            "school_year": "2026-2027",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 422


def test_create_mandate_requires_board_manage(client, make_member):
    m = make_member()
    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(m.id),
            "type": "other",
            "title": "Test",
            "pole": "commercial",
            "school_year": "2026-2027",
        },
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 403


def test_create_mandate_rejects_unknown_type(client, make_member, grant_permission):
    _ensure_pole("commercial", "Commercial")
    grant_permission("membre", "eticmembers.board.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="badtype@etic-insa.com")

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "type": "supreme_leader",
            "pole": "commercial",
            "school_year": "2026-2027",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 422


def test_create_mandate_defaults_role_from_type(client, make_member, grant_permission):
    _ensure_pole("commercial", "Commercial")
    grant_permission("membre", "eticmembers.board.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="deftype@etic-insa.com")

    resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "type": "treasurer",
            "pole": "commercial",
            "school_year": "2026-2027",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["type"] == "treasurer"
    assert body["role"] == "Trésorier"


def test_single_treasurer_per_school_year(client, make_member, grant_permission):
    _ensure_pole("commercial", "Commercial")
    grant_permission("membre", "eticmembers.board.manage")
    actor = make_member(groups=["membre"])
    t1 = make_member(email="t1@etic-insa.com")
    t2 = make_member(email="t2@etic-insa.com")
    h = auth_headers(actor.google_sub, actor.email)

    base = {"type": "treasurer", "pole": "commercial", "school_year": "2026-2027"}
    first = client.post("/api/v1/mandate/mandates", json={**base, "member_id": str(t1.id)}, headers=h)
    assert first.status_code == 201
    second = client.post(
        "/api/v1/mandate/mandates", json={**base, "member_id": str(t2.id)}, headers=h
    )
    assert second.status_code == 409


def test_list_mandates_and_school_years(client, make_member, grant_permission):
    _ensure_pole("presidence", "Présidence")
    grant_permission("membre", "eticmembers.board.read")
    caller = make_member(groups=["membre"])
    p = make_member(email="listp@etic-insa.com")
    _create_mandate_row(p.id, "Président", "presidence", "2026-2027", "president")
    _create_mandate_row(p.id, "Membre", "presidence", "2024-2025", "member")
    h = auth_headers(caller.google_sub, caller.email)

    years = client.get("/api/v1/mandate/school-years", headers=h)
    assert years.status_code == 200
    assert years.json()["items"] == ["2026-2027", "2024-2025"]

    rows = client.get("/api/v1/mandate/mandates?school_year=2024-2025", headers=h)
    assert rows.status_code == 200
    items = rows.json()["items"]
    assert len(items) == 1
    assert items[0]["school_year"] == "2024-2025"
    assert items[0]["type"] == "member"


def test_update_and_delete_mandate(client, make_member, grant_permission):
    _ensure_pole("presidence", "Présidence")
    grant_permission("membre", "eticmembers.board.manage")
    grant_permission("membre", "eticmembers.board.read")
    actor = make_member(groups=["membre"])
    target = make_member(email="upd@etic-insa.com")
    h = auth_headers(actor.google_sub, actor.email)

    created = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "type": "member",
            "pole": "presidence",
            "school_year": "2026-2027",
        },
        headers=h,
    )
    assert created.status_code == 201
    mandate_id = created.json()["id"]

    updated = client.patch(
        f"/api/v1/mandate/mandates/{mandate_id}",
        json={
            "type": "treasurer",
            "title": "Trésorier adjoint",
            "pole": "presidence",
            "school_year": "2026-2027",
        },
        headers=h,
    )
    assert updated.status_code == 200
    assert updated.json()["type"] == "treasurer"
    assert updated.json()["role"] == "Trésorier adjoint"

    deleted = client.delete(f"/api/v1/mandate/mandates/{mandate_id}", headers=h)
    assert deleted.status_code == 204

    rows = client.get("/api/v1/mandate/mandates?school_year=2026-2027", headers=h)
    assert rows.json()["items"] == []


def test_current_officers(client, make_member, grant_permission):
    _ensure_pole("presidence", "Présidence")
    grant_permission("membre", "eticmembers.board.read")
    caller = make_member(groups=["membre"])
    pres = make_member(email="offp@etic-insa.com")
    treas = make_member(email="offt@etic-insa.com")
    _create_mandate_row(pres.id, "Président", "presidence", "2026-2027", "president")
    _create_mandate_row(treas.id, "Trésorier", "presidence", "2026-2027", "treasurer")

    resp = client.get(
        "/api/v1/mandate/current-officers", headers=auth_headers(caller.google_sub, caller.email)
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["school_year"] == "2026-2027"
    assert body["president"]["id"] == str(pres.id)
    assert body["treasurer"]["id"] == str(treas.id)
    assert body["secretary_general"] is None


# --------------------------------------------------------------------------- #
# Mandate changeover date (current mandate year computation)                   #
# --------------------------------------------------------------------------- #


def test_current_school_year_changeover_boundaries():
    """User-facing rule: with the default 1st April, mandate 2026-2027 starts on
    2026-04-01 and is preceded by mandate 2025-2026."""
    from datetime import date

    from app.services.mandates import current_school_year

    session = SessionLocal()
    try:
        # Default changeover (04-01, from the .env default).
        assert current_school_year(session, today=date(2026, 3, 31)) == "2025-2026"
        assert current_school_year(session, today=date(2026, 4, 1)) == "2026-2027"
        assert current_school_year(session, today=date(2026, 12, 15)) == "2026-2027"
        assert current_school_year(session, today=date(2027, 3, 31)) == "2026-2027"
    finally:
        session.close()


def test_changeover_setting_drives_current_board(client, make_member, grant_permission):
    """Changing the mandate_changeover setting flips which year is 'current'."""
    from datetime import date, timedelta

    _ensure_pole("si")
    grant_permission("membre", "eticmembers.board.read")
    grant_permission("membre", "eticmembers.settings.manage")
    caller = make_member(groups=["membre"])
    h = auth_headers(caller.google_sub, caller.email)
    holder = make_member(email="holder@etic-insa.com")

    today = date.today()
    # A changeover already passed this year vs. one still ahead (skewed by ±1 day;
    # both stay within the same calendar year thanks to the mid-year test dates used
    # in CI... but compute defensively from today either way).
    passed = today - timedelta(days=1)
    ahead = today + timedelta(days=1)

    year_if_passed = f"{today.year}-{today.year + 1}"
    year_if_ahead = f"{today.year - 1}-{today.year}"

    _create_mandate_row(holder.id, "Membre CA", "si", year_if_passed, type_="board")
    _create_mandate_row(holder.id, "Membre CA", "si", year_if_ahead, type_="board")

    def set_changeover(d: date) -> None:
        resp = client.patch(
            "/api/v1/settings",
            json={"mandate_changeover": f"{d.month:02d}-{d.day:02d}"},
            headers=h,
        )
        assert resp.status_code == 200

    def current_years() -> set[str]:
        body = client.get("/api/v1/mandate/current-board", headers=h).json()
        return {item["school_year"] for item in body["items"]}

    # Changeover yesterday => the new mandate year has started.
    if (passed.month, passed.day) <= (today.month, today.day):
        set_changeover(passed)
        assert current_years() == {year_if_passed}

    # Changeover tomorrow => still in the previous mandate year.
    if (ahead.month, ahead.day) >= (today.month, today.day):
        set_changeover(ahead)
        assert current_years() == {year_if_ahead}

    # /school-years exposes the computed current year.
    set_changeover(passed if (passed.month, passed.day) <= (today.month, today.day) else ahead)
    years_body = client.get("/api/v1/mandate/school-years", headers=h).json()
    assert "current" in years_body
