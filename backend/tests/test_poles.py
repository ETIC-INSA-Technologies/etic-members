"""Poles admin endpoint tests (cahier §17.1)."""

from __future__ import annotations

from app.core.db import SessionLocal
from app.models import Mandate, Pole
from tests.conftest import auth_headers


def test_list_poles(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.read")
    m = make_member(groups=["membre"])
    session = SessionLocal()
    try:
        session.add(Pole(code="marketing", name="Marketing", is_system=True))
        session.commit()
    finally:
        session.close()

    resp = client.get("/api/v1/poles", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 200
    codes = [p["code"] for p in resp.json()["items"]]
    assert "marketing" in codes


def test_list_poles_requires_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/poles", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403


def test_create_pole_success_and_audit(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])

    resp = client.post(
        "/api/v1/poles",
        json={"code": "juridique", "name": "Juridique"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["code"] == "juridique"
    assert body["is_system"] is False

    from app.models import Log

    session = SessionLocal()
    try:
        entries = session.query(Log).filter_by(action="pole.created").all()
        assert len(entries) == 1
        assert entries[0].new_value["code"] == "juridique"
    finally:
        session.close()


def test_create_pole_duplicate_code_rejected(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    first = client.post("/api/v1/poles", json={"code": "rh", "name": "RH"}, headers=h)
    assert first.status_code == 201

    second = client.post(
        "/api/v1/poles", json={"code": "rh", "name": "Ressources Humaines"}, headers=h
    )
    assert second.status_code == 409


def test_create_pole_invalid_code_rejected(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    resp = client.post(
        "/api/v1/poles",
        json={"code": "Not A Code!", "name": "Bad"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 422


def test_update_pole_label(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    session = SessionLocal()
    try:
        session.add(Pole(code="marketing", name="Marketing", is_system=True))
        session.commit()
    finally:
        session.close()

    resp = client.patch(
        "/api/v1/poles/marketing",
        json={"name": "Marketing & Communication"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["code"] == "marketing"
    assert body["name"] == "Marketing & Communication"

    from app.models import Log

    session = SessionLocal()
    try:
        entries = session.query(Log).filter_by(action="pole.updated").all()
        assert len(entries) == 1
        assert entries[0].new_value["name"] == "Marketing & Communication"
    finally:
        session.close()


def test_update_pole_requires_manage(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.read")
    m = make_member(groups=["membre"])
    session = SessionLocal()
    try:
        session.add(Pole(code="si", name="SI", is_system=True))
        session.commit()
    finally:
        session.close()

    resp = client.patch(
        "/api/v1/poles/si",
        json={"name": "Systèmes d'Information"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 403


def test_update_pole_not_found(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    resp = client.patch(
        "/api/v1/poles/does-not-exist",
        json={"name": "Nope"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 404


def test_delete_pole_in_use_refused_without_force(
    client, make_member, grant_permission, make_position
):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    pos = make_position(name="Responsable événements")
    session = SessionLocal()
    try:
        session.add(Pole(code="events", name="Événements", is_system=False))
        session.add(
            Mandate(
                member_id=m.id,
                position_id=pos.id,
                pole="events",
                mandate_year="2026-2027",
            )
        )
        session.commit()
    finally:
        session.close()

    resp = client.delete("/api/v1/poles/events", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "conflict"


def test_delete_pole_in_use_allowed_with_force(
    client, make_member, grant_permission, make_position
):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    pos = make_position(name="Responsable événements 2")
    session = SessionLocal()
    try:
        session.add(Pole(code="events2", name="Événements 2", is_system=False))
        session.add(
            Mandate(
                member_id=m.id,
                position_id=pos.id,
                pole="events2",
                mandate_year="2026-2027",
            )
        )
        session.commit()
    finally:
        session.close()

    resp = client.delete(
        "/api/v1/poles/events2?force=true", headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 200

    session = SessionLocal()
    try:
        assert session.query(Pole).filter_by(code="events2").one_or_none() is None
    finally:
        session.close()


def test_delete_system_pole_refused(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    session = SessionLocal()
    try:
        session.add(Pole(code="marketing2", name="Marketing 2", is_system=True))
        session.commit()
    finally:
        session.close()

    resp = client.delete(
        "/api/v1/poles/marketing2?force=true", headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 409


def test_delete_unknown_pole_404(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    resp = client.delete(
        "/api/v1/poles/does-not-exist", headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 404
