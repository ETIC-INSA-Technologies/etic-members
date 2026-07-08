"""Application-settings endpoint tests (/settings)."""

from __future__ import annotations

from app.core.db import SessionLocal
from app.models import Log
from tests.conftest import auth_headers


def test_get_settings_returns_defaults(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])

    resp = client.get("/api/v1/settings", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 200
    body = resp.json()
    # Effective values equal the .env defaults when nothing is stored yet.
    assert body["db_backup_max_count"] == body["defaults"]["db_backup_max_count"]
    assert body["mandate_year_boundary"] == body["defaults"]["mandate_year_boundary"]
    assert body["db_backup_cron"] == body["defaults"]["db_backup_cron"]


def test_get_settings_requires_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/settings", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403


def test_update_requires_manage_permission(client, make_member, grant_permission):
    # settings.read alone must NOT allow writes.
    grant_permission("membre", "eticmembers.settings.read")
    m = make_member(groups=["membre"])
    resp = client.patch(
        "/api/v1/settings",
        json={"db_backup_max_count": 3},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 403


def test_update_persists_and_audits(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    resp = client.patch(
        "/api/v1/settings",
        json={"db_backup_max_count": 3, "mandate_year_boundary": "09-01"},
        headers=h,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["db_backup_max_count"] == 3
    assert body["mandate_year_boundary"] == "09-01"
    # Defaults are unchanged (still reflect the .env).
    assert body["defaults"]["db_backup_max_count"] != 3

    # Persisted: a fresh GET returns the stored override.
    again = client.get("/api/v1/settings", headers=h).json()
    assert again["db_backup_max_count"] == 3

    session = SessionLocal()
    try:
        entries = session.query(Log).filter_by(action="settings.updated").all()
        assert len(entries) == 1
        assert entries[0].new_value["db_backup_max_count"] == 3
    finally:
        session.close()


def test_update_rejects_invalid_cron(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    resp = client.patch(
        "/api/v1/settings",
        json={"db_backup_cron": "not a cron"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 422


def test_update_rejects_invalid_boundary_and_count(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    bad_boundary = client.patch(
        "/api/v1/settings", json={"mandate_year_boundary": "13-40"}, headers=h
    )
    assert bad_boundary.status_code == 422
    bad_count = client.patch(
        "/api/v1/settings", json={"media_backup_max_count": 0}, headers=h
    )
    assert bad_count.status_code == 422
