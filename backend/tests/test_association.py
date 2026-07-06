"""Association endpoint tests (cahier §15, §22.6)."""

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


def _create_mandate_row(member_id, role: str, pole: str, school_year: str) -> None:
    session = SessionLocal()
    try:
        session.add(Mandate(member_id=member_id, role=role, pole=pole, school_year=school_year))
        session.commit()
    finally:
        session.close()


# --------------------------------------------------------------------------- #
# GET /association/current-president                                        #
# --------------------------------------------------------------------------- #


def test_current_president_none_returns_clear_error(client, make_member, grant_permission):
    grant_permission("membre", "president.read")
    m = make_member(groups=["membre"])
    resp = client.get(
        "/api/v1/association/current-president", headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "not_found"


def test_current_president_single(client, make_member, grant_permission):
    _ensure_pole("presidence", "Présidence")
    grant_permission("membre", "president.read")
    caller = make_member(groups=["membre"])
    president = make_member(email="president@etic-insa.com")

    _create_mandate_row(president.id, "Président", "presidence", "2026-2027")

    resp = client.get(
        "/api/v1/association/current-president",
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
        "/api/v1/association/current-president", headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "forbidden"


# --------------------------------------------------------------------------- #
# GET /association/current-board                                             #
# --------------------------------------------------------------------------- #


def test_current_board_empty_when_no_mandates(client, make_member, grant_permission):
    grant_permission("membre", "board.read")
    m = make_member(groups=["membre"])
    resp = client.get(
        "/api/v1/association/current-board", headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 200
    assert resp.json() == {"items": []}


def test_current_board_lists_current_school_year_only(client, make_member, grant_permission):
    _ensure_pole("presidence", "Présidence")
    _ensure_pole("commercial", "Commercial")
    grant_permission("membre", "board.read")
    caller = make_member(groups=["membre"])
    president = make_member(email="president2@etic-insa.com")
    old_member = make_member(email="old@etic-insa.com")

    _create_mandate_row(president.id, "Président", "presidence", "2026-2027")
    _create_mandate_row(old_member.id, "Ancien trésorier", "commercial", "2024-2025")

    resp = client.get(
        "/api/v1/association/current-board", headers=auth_headers(caller.google_sub, caller.email)
    )
    assert resp.status_code == 200
    items = resp.json()["items"]
    assert len(items) == 1
    assert items[0]["school_year"] == "2026-2027"
    assert items[0]["id"] == str(president.id)


# --------------------------------------------------------------------------- #
# POST /association/mandates                                                 #
# --------------------------------------------------------------------------- #


def test_create_mandate_success_and_audit(client, make_member, grant_permission):
    _ensure_pole("commercial", "Commercial")
    grant_permission("membre", "board.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="target@etic-insa.com")

    resp = client.post(
        "/api/v1/association/mandates",
        json={
            "member_id": str(target.id),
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

    from app.models import AuditLog

    session = SessionLocal()
    try:
        entries = session.query(AuditLog).filter_by(action="mandate.created").all()
        assert len(entries) == 1
        assert entries[0].new_value["role"] == "Responsable commercial"
    finally:
        session.close()


def test_create_mandate_rejected_for_functional_account(client, make_member, grant_permission):
    _ensure_pole("commercial", "Commercial")
    grant_permission("membre", "board.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="dsi@etic-insa.com", account_type="functional")

    resp = client.post(
        "/api/v1/association/mandates",
        json={
            "member_id": str(target.id),
            "title": "Responsable commercial",
            "pole": "commercial",
            "school_year": "2026-2027",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 409


def test_create_mandate_invalid_school_year_format(client, make_member, grant_permission):
    _ensure_pole("commercial", "Commercial")
    grant_permission("membre", "board.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="target2@etic-insa.com")

    resp = client.post(
        "/api/v1/association/mandates",
        json={
            "member_id": str(target.id),
            "title": "Responsable commercial",
            "pole": "commercial",
            "school_year": "2026/2027",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 422


def test_create_mandate_inconsistent_school_year(client, make_member, grant_permission):
    _ensure_pole("commercial", "Commercial")
    grant_permission("membre", "board.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="target3@etic-insa.com")

    resp = client.post(
        "/api/v1/association/mandates",
        json={
            "member_id": str(target.id),
            "title": "Responsable commercial",
            "pole": "commercial",
            "school_year": "2026-2028",
        },
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 422


def test_create_mandate_rejects_exact_duplicate(client, make_member, grant_permission):
    _ensure_pole("commercial", "Commercial")
    grant_permission("membre", "board.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="target4@etic-insa.com")

    payload = {
        "member_id": str(target.id),
        "title": "Responsable commercial",
        "pole": "commercial",
        "school_year": "2026-2027",
    }
    h = auth_headers(actor.google_sub, actor.email)
    first = client.post("/api/v1/association/mandates", json=payload, headers=h)
    assert first.status_code == 201

    second = client.post("/api/v1/association/mandates", json=payload, headers=h)
    assert second.status_code == 409
    assert second.json()["error"]["code"] == "conflict"


def test_create_mandate_enforces_single_current_president(client, make_member, grant_permission):
    _ensure_pole("presidence", "Présidence")
    grant_permission("membre", "board.manage")
    actor = make_member(groups=["membre"])
    p1 = make_member(email="p1@etic-insa.com")
    p2 = make_member(email="p2@etic-insa.com")
    h = auth_headers(actor.google_sub, actor.email)

    first = client.post(
        "/api/v1/association/mandates",
        json={
            "member_id": str(p1.id),
            "title": "Président",
            "pole": "presidence",
            "school_year": "2026-2027",
        },
        headers=h,
    )
    assert first.status_code == 201

    second = client.post(
        "/api/v1/association/mandates",
        json={
            "member_id": str(p2.id),
            "title": "Président",
            "pole": "presidence",
            "school_year": "2026-2027",
        },
        headers=h,
    )
    assert second.status_code == 409
    assert second.json()["error"]["code"] == "conflict"


def test_create_mandate_unknown_pole_rejected(client, make_member, grant_permission):
    grant_permission("membre", "board.manage")
    actor = make_member(groups=["membre"])
    target = make_member(email="target5@etic-insa.com")

    resp = client.post(
        "/api/v1/association/mandates",
        json={
            "member_id": str(target.id),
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
        "/api/v1/association/mandates",
        json={
            "member_id": str(m.id),
            "title": "Test",
            "pole": "commercial",
            "school_year": "2026-2027",
        },
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 403
