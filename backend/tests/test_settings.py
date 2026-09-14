"""Application-settings endpoint tests (/settings)."""

from __future__ import annotations

import time

from app.core.db import SessionLocal
from app.models import AppSetting, Log
from app.services import app_settings
from tests.conftest import auth_headers


def test_get_settings_returns_defaults(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])

    resp = client.get("/api/v1/settings", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 200
    body = resp.json()
    # Effective values equal the .env defaults when nothing is stored yet.
    assert body["db_backup_max_count"] == body["defaults"]["db_backup_max_count"]
    assert body["mandate_changeover"] == body["defaults"]["mandate_changeover"]
    assert body["db_backup_cron"] == body["defaults"]["db_backup_cron"]


def test_get_settings_requires_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/settings", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403


def test_update_requires_manage_permission(client, make_member, grant_permission):
    # organization.manage (which gates poles/positions, formerly settings.*) must NOT
    # open the settings page: only settings.manage does.
    grant_permission("membre", "eticmembers.org.manage")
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
        json={"db_backup_max_count": 3, "mandate_changeover": "09-01"},
        headers=h,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["db_backup_max_count"] == 3
    assert body["mandate_changeover"] == "09-01"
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
    h = auth_headers(m.google_sub, m.email)
    for bad in ("not a cron", "0 3 * *", "0 99 * * *"):  # shape, arity, out-of-range hour
        resp = client.patch("/api/v1/settings", json={"db_backup_cron": bad}, headers=h)
        assert resp.status_code == 422, bad


def test_update_rejects_a_cron_that_never_fires(client, make_member, grant_permission):
    """M3 — une expression aux cinq champs valides mais IMPOSSIBLE désactive les sauvegardes
    pour toujours : la boucle d'attente des services tourne sans jamais rien déclencher.

    « 0 0 30 2 * » (30 février) était accepté en 200. Il faut un 422.
    """
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    for impossible in ("0 0 30 2 *", "0 0 31 2 *", "0 0 31 4 *", "0 0 31 2,4,6 *"):
        resp = client.patch("/api/v1/settings", json={"db_backup_cron": impossible}, headers=h)
        assert resp.status_code == 422, impossible
        assert "jamais" in resp.json()["error"]["message"], impossible

    # Le cas limite qui doit RESTER accepté : le 29 février existe (années bissextiles).
    ok = client.patch("/api/v1/settings", json={"db_backup_cron": "0 3 29 2 *"}, headers=h)
    assert ok.status_code == 200
    # Et « 31 février OU un vendredi » se déclenche bien (règle POSIX du OU jour/semaine).
    ok = client.patch("/api/v1/settings", json={"db_backup_cron": "0 3 31 2 5"}, headers=h)
    assert ok.status_code == 200


def test_update_accepts_and_normalises_a_valid_cron(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    resp = client.patch(
        "/api/v1/settings",
        json={"media_backup_cron": " 30  2 * * 1-5 "},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 200
    assert resp.json()["media_backup_cron"] == "30 2 * * 1-5"


def test_update_rejects_invalid_boundary_and_count(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    bad_boundary = client.patch("/api/v1/settings", json={"mandate_changeover": "13-40"}, headers=h)
    assert bad_boundary.status_code == 422
    bad_count = client.patch("/api/v1/settings", json={"media_backup_max_count": 0}, headers=h)
    assert bad_count.status_code == 422


# --------------------------------------------------------------------------- #
# Upload size caps                                                            #
# --------------------------------------------------------------------------- #


def test_file_size_settings_exposed_with_defaults(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])

    body = client.get("/api/v1/settings", headers=auth_headers(m.google_sub, m.email)).json()
    for key in ("max_photo_size_bytes", "max_membership_form_size_bytes", "max_request_body_bytes"):
        assert body[key] == body["defaults"][key]
    # The .env defaults the user asked for.
    assert body["defaults"]["max_photo_size_bytes"] == 5242880
    assert body["defaults"]["max_membership_form_size_bytes"] == 5242880
    assert body["defaults"]["max_request_body_bytes"] == 8388608


def test_update_file_size_settings_persists(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    # Body cap stays >= the untouched membership-form cap (5 MB default).
    resp = client.patch(
        "/api/v1/settings",
        json={"max_photo_size_bytes": 2 * 1024 * 1024, "max_request_body_bytes": 6 * 1024 * 1024},
        headers=h,
    )
    assert resp.status_code == 200
    assert resp.json()["max_photo_size_bytes"] == 2 * 1024 * 1024
    assert client.get("/api/v1/settings", headers=h).json()["max_request_body_bytes"] == 6291456


def test_per_file_cap_above_body_cap_rejected(client, make_member, grant_permission):
    """A per-file cap above the global body cap would 413 every upload — refuse it."""
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    # Photo cap (16 MB) > body cap (8 MB default).
    resp = client.patch(
        "/api/v1/settings", json={"max_photo_size_bytes": 16 * 1024 * 1024}, headers=h
    )
    assert resp.status_code == 422

    # Symmetrically: lowering the body cap below an existing per-file cap is refused.
    resp = client.patch("/api/v1/settings", json={"max_request_body_bytes": 1024 * 1024}, headers=h)
    assert resp.status_code == 422

    # Raising both together, consistently, is accepted.
    resp = client.patch(
        "/api/v1/settings",
        json={"max_photo_size_bytes": 16 * 1024 * 1024, "max_request_body_bytes": 32 * 1024 * 1024},
        headers=h,
    )
    assert resp.status_code == 200


def test_byte_size_below_minimum_rejected(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    resp = client.patch(
        "/api/v1/settings",
        json={"max_photo_size_bytes": 10},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 422


def test_byte_size_above_maximum_rejected(client, make_member, grant_permission):
    """Un réglage d'interface ne doit pas pouvoir DÉSARMER une garde du code.

    ``max_request_body_bytes`` est lu à chaud par ``BodySizeLimitMiddleware``, dont le rôle est
    d'empêcher qu'un corps démesuré soit tamponné. Sans plafond dur, un détenteur de
    ``settings.manage`` portait ce plafond à plusieurs gigaoctets depuis la page « Paramètres »
    et rouvrait le déni de service que le middleware existe pour fermer. La permission est de
    confiance ; la garde structurelle ne doit pas dépendre de cette confiance.
    """
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    resp = client.patch(
        "/api/v1/settings", json={"max_request_body_bytes": 4 * 1024 * 1024 * 1024}, headers=h
    )
    assert resp.status_code == 422
    assert resp.json()["error"]["details"]["max_bytes"] == 64 * 1024 * 1024

    # Le plafond borne aussi les caps par fichier, pas seulement le cap global.
    resp = client.patch(
        "/api/v1/settings", json={"max_photo_size_bytes": 128 * 1024 * 1024}, headers=h
    )
    assert resp.status_code == 422

    # La borne haute elle-même reste atteignable : on borne, on n'interdit pas.
    resp = client.patch(
        "/api/v1/settings", json={"max_request_body_bytes": 64 * 1024 * 1024}, headers=h
    )
    assert resp.status_code == 200
    assert resp.json()["max_request_body_bytes"] == 64 * 1024 * 1024


def test_mandate_start_year_bounds(client, make_member, grant_permission):
    """The first mandate year is constrained to [2000, 2100]."""
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    for out_of_range in (1999, 2101):
        resp = client.patch(
            "/api/v1/settings", json={"mandate_start_year": out_of_range}, headers=h
        )
        assert resp.status_code == 422, out_of_range

    for accepted in (2000, 2100):
        resp = client.patch("/api/v1/settings", json={"mandate_start_year": accepted}, headers=h)
        assert resp.status_code == 200, accepted
        assert resp.json()["mandate_start_year"] == accepted


# --- process cache (services/app_settings) -------------------------------------------------

# The changeover day in effect (the .env default) and a different one to switch to.
_OLD = app_settings.get_defaults()["mandate_changeover"]
_NEW = "09-01" if _OLD != "09-01" else "10-01"


def _store(key: str, value: str) -> None:
    session = SessionLocal()
    try:
        row = session.get(AppSetting, key)
        if row is None:
            session.add(AppSetting(key=key, value=value))
        else:
            row.value = value
        session.commit()
    finally:
        session.close()


def test_defaults_served_after_a_db_error_are_not_cached(monkeypatch):
    """A transient failure of ``get_all_cached`` degrades to the .env defaults for ITS
    caller only: the RBAC reader right after must read the real row through its session,
    not a wrong changeover day for a whole TTL."""
    _store("mandate_changeover", _NEW)
    app_settings.invalidate_cache()

    real_get_all = app_settings.get_all

    def boom(db):
        raise RuntimeError("base injoignable")

    monkeypatch.setattr(app_settings, "get_all", boom)
    degraded = app_settings.get_all_cached()
    assert degraded["mandate_changeover"] == app_settings.get_defaults()["mandate_changeover"]
    assert degraded["mandate_changeover"] != _NEW

    monkeypatch.setattr(app_settings, "get_all", real_get_all)
    session = SessionLocal()
    try:
        assert app_settings.get_value_cached(session, "mandate_changeover") == _NEW
    finally:
        session.close()
    assert app_settings.get_all_cached()["mandate_changeover"] == _NEW


def test_update_is_visible_through_the_cache_after_commit(make_member):
    actor = make_member()
    session = SessionLocal()
    try:
        assert app_settings.get_value_cached(session, "mandate_changeover") == _OLD
        app_settings.update(session, changes={"mandate_changeover": _NEW}, actor_member_id=actor.id)
        session.commit()
        assert app_settings.get_value_cached(session, "mandate_changeover") == _NEW
    finally:
        session.close()


def test_a_reader_before_commit_does_not_freeze_the_old_value_past_the_commit(make_member):
    """The window the flush-time invalidation left open: a concurrent reader refills the
    cache between the writer's flush and its commit (it cannot see the uncommitted row) —
    the old value must not outlive the commit."""
    actor = make_member()
    writer = SessionLocal()
    try:
        app_settings.update(writer, changes={"mandate_changeover": _NEW}, actor_member_id=actor.id)
        # The concurrent reader, between flush and commit. The test database is one shared
        # SQLite connection (no isolation between sessions), so its refill — the committed
        # state, i.e. the old value — is written directly.
        app_settings._cached_values = {**app_settings.get_defaults(), "mandate_changeover": _OLD}
        app_settings._cached_at = time.monotonic()
        assert app_settings.get_value_cached(writer, "mandate_changeover") == _OLD
        writer.commit()
        assert app_settings.get_value_cached(writer, "mandate_changeover") == _NEW
    finally:
        writer.close()


def test_a_rolled_back_update_leaves_the_cache_alone(make_member):
    actor = make_member()
    session = SessionLocal()
    try:
        assert app_settings.get_value_cached(session, "mandate_changeover") == _OLD
        app_settings.update(session, changes={"mandate_changeover": _NEW}, actor_member_id=actor.id)
        session.rollback()
        assert app_settings._cached_values is not None
        assert app_settings.get_value_cached(session, "mandate_changeover") == _OLD
    finally:
        session.close()
