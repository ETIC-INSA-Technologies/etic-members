"""Server-management endpoints tests (/system/*): error events, metrics, backups,
internal media storage."""

from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path

import pytest

from app.services import server_events
from tests.conftest import auth_headers

# --- Faux dumps ------------------------------------------------------------------
#
# Un dump interrompu (connexion perdue, OOM, disque plein) laisse un fichier non vide,
# d'horodatage frais, que rien ne distingue à l'œil. Ce qui distingue une sauvegarde d'une
# coquille, c'est le `.manifest` (taille + sha256) que scripts/backup.sh n'écrit QU'APRÈS
# un `pg_restore --list` réussi. Toute la détection de « sauvegarde en retard » repose sur
# cette distinction : les fixtures doivent donc produire de vrais faux artefacts.

_DB_TS = "20260707-030000"


def _write_artifact(path: Path, payload: bytes = b"PGDMP-fake" * 20, *, manifest: bool = True):
    """Un artefact comme le service backup le laisse : fichier + manifeste (sauf demande)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)
    if manifest:
        path.with_name(path.name + ".manifest").write_text(
            f"kind=database\ndatabase=x\ntaken_at_utc={_DB_TS}\nfile={path.name}\n"
            f"size_bytes={len(payload)}\nsha256={hashlib.sha256(payload).hexdigest()}\n"
            "verified=pg_restore_list\n"
        )
    return path


def _write_truncated(path: Path) -> Path:
    """Ce que laisse un pg_dump mort en cours de route : un fichier, pas de manifeste."""
    return _write_artifact(path, b"PGDMP-tronque", manifest=False)


def _write_full_set(db_dir: Path, ts: str = _DB_TS, payload: bytes = b"PGDMP-fake" * 20):
    """Un cycle complet du service backup : chaque base supervisée + les globals. C'est
    la condition pour que l'agrégat « ETIC Data » soit au vert (une base jamais
    sauvegardée le laisse inconnu)."""
    files = [
        _write_artifact(db_dir / f"{base}_{ts}.dump", payload)
        for base in ("eticmembers", "eticdocs")
    ]
    files.append(
        _write_artifact(db_dir / f"globals_{ts}.sql", b"-- cluster dump\nCREATE ROLE x;\n")
    )
    return files


def _utime_all(files, stamp: float) -> None:
    for f in files:
        os.utime(f, (stamp, stamp))


# --- Error events (server_events service + /system/events) ---------------------


def test_record_persists_and_redacts():
    eid = server_events.record(
        source="backup",
        level="critical",
        message="Sauvegarde échouée token=abc123secret",
        detail="traceback...",
        context={"job": "daily", "password": "hunter2"},
    )
    assert eid is not None

    from app.core.db import SessionLocal
    from app.models import ServerEvent

    session = SessionLocal()
    evt = session.get(ServerEvent, eid)
    assert evt.source == "backup"
    assert evt.level == "critical"
    # Sensitive substrings/keys are redacted.
    assert "abc123secret" not in evt.message
    assert evt.context["password"] == "[REDACTED]"
    assert evt.resolved is False
    session.close()


def test_record_invalid_level_falls_back_to_error():
    eid = server_events.record(source="task", level="bogus", message="oops")
    from app.core.db import SessionLocal
    from app.models import ServerEvent

    session = SessionLocal()
    assert session.get(ServerEvent, eid).level == "error"
    session.close()


def test_events_require_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/system/events", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403


def test_events_list_and_filter(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    server_events.record(source="backup", level="critical", message="backup failed")
    server_events.record(source="exception", level="error", message="boom")

    resp = client.get("/api/v1/system/events", headers=h, params={"source": "backup"})
    assert resp.status_code == 200
    items = resp.json()["items"]
    assert len(items) >= 1
    assert all(i["source"] == "backup" for i in items)


def test_resolve_flow(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"], first_name="Alice", last_name="Martin")
    h = auth_headers(m.google_sub, m.email)

    eid = server_events.record(source="exception", message="to resolve")

    resp = client.patch(f"/api/v1/system/events/{eid}/resolve", headers=h)
    assert resp.status_code == 200
    body = resp.json()
    assert body["resolved"] is True
    assert body["resolved_by_label"] == "Alice Martin"

    # Only unresolved shown when filtering resolved=false.
    open_only = client.get("/api/v1/system/events", headers=h, params={"resolved": "false"})
    assert all(i["id"] != str(eid) for i in open_only.json()["items"])

    # Re-open.
    resp = client.patch(
        f"/api/v1/system/events/{eid}/resolve", headers=h, params={"resolved": "false"}
    )
    assert resp.json()["resolved"] is False


def test_resolve_requires_permission(client, make_member):
    """Without system.manage, the resolve mutation is forbidden."""
    m = make_member()
    h = auth_headers(m.google_sub, m.email)
    eid = server_events.record(source="exception", message="x")
    resp = client.patch(f"/api/v1/system/events/{eid}/resolve", headers=h)
    assert resp.status_code == 403


def test_bulk_resolve(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"], first_name="Alice", last_name="Martin")
    h = auth_headers(m.google_sub, m.email)

    e1 = server_events.record(source="exception", message="one")
    e2 = server_events.record(source="exception", message="two")
    already = server_events.record(source="exception", message="done")
    client.patch(f"/api/v1/system/events/{already}/resolve", headers=h)

    # Resolve two open + one already-resolved + one unknown id: only the two changes count.
    resp = client.post(
        "/api/v1/system/events/resolve",
        headers=h,
        json={"ids": [str(e1), str(e2), str(already), str(uuid.uuid4())], "resolved": True},
    )
    assert resp.status_code == 200
    assert resp.json()["updated"] == 2

    open_only = client.get("/api/v1/system/events", headers=h, params={"resolved": "false"})
    open_ids = {i["id"] for i in open_only.json()["items"]}
    assert str(e1) not in open_ids and str(e2) not in open_ids


def test_bulk_resolve_requires_permission(client, make_member):
    m = make_member()
    h = auth_headers(m.google_sub, m.email)
    eid = server_events.record(source="exception", message="x")
    resp = client.post(
        "/api/v1/system/events/resolve", headers=h, json={"ids": [str(eid)], "resolved": True}
    )
    assert resp.status_code == 403


def test_unhandled_exception_is_recorded(app):
    """A 500 raised in a request is captured as a critical incident."""
    from starlette.testclient import TestClient

    from app.core.db import SessionLocal
    from app.models import ServerEvent

    before = SessionLocal()
    count_before = before.query(ServerEvent).filter_by(source="exception").count()
    before.close()

    # Register a route that raises, hitting the global unhandled handler.
    @app.get("/api/v1/_boom_test")
    def _boom():
        raise RuntimeError("kaboom")

    # raise_server_exceptions=False so the client returns the 500 envelope
    # instead of re-raising, letting the handler run to completion.
    boom_client = TestClient(app, raise_server_exceptions=False)
    resp = boom_client.get("/api/v1/_boom_test")
    assert resp.status_code == 500

    after = SessionLocal()
    count_after = after.query(ServerEvent).filter_by(source="exception").count()
    after.close()
    assert count_after == count_before + 1


# --- Metrics (/system/metrics) --------------------------------------------------


def test_metrics_require_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/system/metrics", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403


def test_metrics_snapshot(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    server_events.record(source="exception", level="critical", message="open incident")

    resp = client.get("/api/v1/system/metrics", headers=h)
    assert resp.status_code == 200
    body = resp.json()
    assert body["database"]["reachable"] is True
    assert body["database"]["latency_ms"] is not None
    assert body["system"]["disk"]["total_bytes"] > 0
    assert body["app"]["uptime_seconds"] >= 0
    assert body["incidents"]["open_critical"] >= 1
    assert body["incidents"]["last_24h"] >= 1
    # No backup volume in tests: freshness is unknown, not an alarm.
    assert body["backups"]["db_backup_overdue"] is None


# --- Backups inventory (/system/backups) ----------------------------------------


def test_backups_require_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/system/backups", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403


def test_backups_unavailable_when_not_mounted(client, make_member, grant_permission, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "DB_BACKUPS_DIR", "/nonexistent/db")
    monkeypatch.setattr(settings, "MEDIA_BACKUPS_DIR", "/nonexistent/media")

    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    resp = client.get("/api/v1/system/backups", headers=h)
    assert resp.status_code == 200
    body = resp.json()
    assert body["database"]["available"] is False
    assert body["media"]["available"] is False


def test_backups_inventory(client, make_member, grant_permission, monkeypatch, tmp_path):
    from app.core.config import settings

    # Fake DB dumps (like scripts/backup.sh writes them): two full cycles.
    db_dir = tmp_path / "db"
    db_dir.mkdir()
    old_files = _write_full_set(db_dir, "20260601-030000", b"old dump")
    new_files = _write_full_set(db_dir, "20260707-030000", b"new dump" * 10)
    # Make "old" actually older than "new".
    _utime_all(old_files, time.time() - 3 * 86400)

    # Fake media layout: mirror + one snapshot hardlinked against it.
    media_dir = tmp_path / "media"
    mirror = media_dir / "mirror"
    snap = media_dir / "snapshots" / "20260707-040000"
    mirror.mkdir(parents=True)
    snap.mkdir(parents=True)
    photo = mirror / "photo.jpg"
    photo.write_bytes(b"x" * 1000)
    os.link(photo, snap / "photo.jpg")  # hardlink, like rsync --link-dest

    monkeypatch.setattr(settings, "DB_BACKUPS_DIR", str(db_dir))
    monkeypatch.setattr(settings, "MEDIA_BACKUPS_DIR", str(media_dir))

    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    resp = client.get("/api/v1/system/backups", headers=h)
    assert resp.status_code == 200
    body = resp.json()

    db_info = body["database"]
    assert db_info["available"] is True
    assert db_info["count"] == len(old_files) + len(new_files)
    # Sorted newest first.
    assert "20260707-030000" in db_info["backups"][0]["filename"]
    assert db_info["total_size_bytes"] == sum(f.stat().st_size for f in old_files + new_files)
    # Backup fresh (written just now) -> not overdue.
    assert db_info["overdue"] is False

    media_info = body["media"]
    assert media_info["available"] is True
    assert media_info["mirror_file_count"] == 1
    assert media_info["mirror_size_bytes"] == 1000
    assert len(media_info["snapshots"]) == 1
    assert media_info["snapshots"][0]["file_count"] == 1
    # Logical snapshot size counts the file, but the hardlinked real usage doesn't
    # double-count: 1000 bytes total, not 2000.
    assert media_info["snapshots"][0]["size_bytes"] == 1000
    assert media_info["real_disk_usage_bytes"] == 1000

    assert body["disk"]["total_bytes"] > 0

    # The metrics freshness block now sees the same backups.
    metrics = client.get("/api/v1/system/metrics", headers=h).json()
    assert metrics["backups"]["last_db_backup_at"] is not None
    assert metrics["backups"]["db_backup_overdue"] is False


def test_backups_inventory_reflects_admin_settings(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    """The page reports the cadence an admin stored, not the .env default — the very
    rows scripts/backup.sh reads before each cycle."""
    from app.core.config import settings

    db_dir = tmp_path / "db"
    db_dir.mkdir()
    _write_full_set(db_dir)
    monkeypatch.setattr(settings, "DB_BACKUPS_DIR", str(db_dir))
    monkeypatch.setattr(settings, "MEDIA_BACKUPS_DIR", str(tmp_path / "media"))

    grant_permission("membre", "eticmembers.system.manage")
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    saved = client.patch(
        "/api/v1/settings",
        json={"db_backup_cron": "30 2 * * *", "db_backup_max_count": 3},
        headers=h,
    )
    assert saved.status_code == 200

    db_info = client.get("/api/v1/system/backups", headers=h).json()["database"]
    assert db_info["cron"] == "30 2 * * *"
    assert db_info["max_count"] == 3
    assert db_info["next_run_at"] is not None


def test_backup_is_overdue_against_the_run_its_cadence_expected(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    """A dump is late once it predates the run the stored CRON expected by now.

    The boundary is derived from the schedule itself rather than from a fixed age, so
    the assertion holds whatever day the suite runs on.
    """
    from datetime import UTC, datetime, timedelta

    from app.core import cron
    from app.core.config import settings

    daily = "0 3 * * *"
    # The most recent run the schedule expected, leaving the service its grace period.
    expected = cron.previous_occurrence(daily, datetime.now(UTC) - timedelta(hours=2))

    db_dir = tmp_path / "db"
    db_dir.mkdir()
    files = _write_full_set(db_dir, "20260601-030000")
    monkeypatch.setattr(settings, "DB_BACKUPS_DIR", str(db_dir))
    monkeypatch.setattr(settings, "MEDIA_BACKUPS_DIR", str(tmp_path / "media"))

    grant_permission("membre", "eticmembers.system.manage")
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)
    saved = client.patch("/api/v1/settings", json={"db_backup_cron": daily}, headers=h)
    assert saved.status_code == 200

    def overdue_with_dump_taken_at(moment: datetime) -> bool | None:
        _utime_all(files, moment.timestamp())
        return client.get("/api/v1/system/backups", headers=h).json()["database"]["overdue"]

    assert overdue_with_dump_taken_at(expected + timedelta(minutes=1)) is False
    assert overdue_with_dump_taken_at(expected - timedelta(minutes=1)) is True


# --- Internal media storage (/system/storage) ------------------------------------


def test_storage_require_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/system/storage", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403


def test_storage_unavailable_when_missing(client, make_member, grant_permission, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "MEDIA_ROOT", "/nonexistent/media-root")

    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    resp = client.get("/api/v1/system/storage", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 200
    body = resp.json()
    assert body["available"] is False
    assert body["total_count"] == 0
    assert body["files"] == []


def test_storage_inventory(client, make_member, grant_permission, monkeypatch, tmp_path):
    import uuid as uuid_mod

    from app.core.config import settings

    monkeypatch.setattr(settings, "MEDIA_ROOT", str(tmp_path))

    grant_permission("membre", "eticmembers.system.manage")
    grant_permission("membre", "eticmembers.members.manage")
    m = make_member(groups=["membre"], first_name="Alice", last_name="Martin")
    h = auth_headers(m.google_sub, m.email)

    # Referenced photo + membership form, uploaded through the real endpoints.
    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 100
    pdf = b"%PDF-1.4\n%test\n" + b"0" * 64
    assert (
        client.post(
            f"/api/v1/members/{m.id}/photo",
            files={"file": ("p.png", png, "image/png")},
            headers=h,
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/v1/members/{m.id}/membership-form",
            files={"file": ("ba.pdf", pdf, "application/pdf")},
            headers=h,
        ).status_code
        == 200
    )

    # An orphan photo: on disk, but no member row references it.
    orphan_id = uuid_mod.uuid4()
    (tmp_path / "photos" / f"{orphan_id}.bin").write_bytes(png)

    resp = client.get("/api/v1/system/storage", headers=h)
    assert resp.status_code == 200
    body = resp.json()
    assert body["available"] is True
    assert body["total_count"] == 3
    assert body["photos"]["count"] == 2
    assert body["membership_forms"]["count"] == 1
    assert body["total_size_bytes"] == len(png) * 2 + len(pdf)
    assert body["disk"]["total_bytes"] > 0
    assert body["disk"]["free_bytes"] > 0

    by_name = {f["filename"]: f for f in body["files"]}
    # Referenced files carry the human-readable download name, not the on-disk UUID.
    photo = by_name["Photo_Martin_Alice.png"]
    assert photo["kind"] == "photo"
    assert photo["status"] == "referenced"
    assert photo["content_type"] == "image/png"
    assert photo["member_label"] == "Alice Martin"
    assert photo["member_id"] == str(m.id)

    form = by_name["BA_Martin_Alice.pdf"]
    assert form["kind"] == "membership_form"
    assert form["status"] == "referenced"
    assert form["content_type"] == "application/pdf"

    # An orphan without a member row keeps its raw on-disk name.
    orphan = by_name[f"{orphan_id}.bin"]
    assert orphan["status"] == "orphan"
    assert orphan["member_label"] is None


def test_storage_delete_requires_permission(client, make_member):
    m = make_member()
    resp = client.delete(
        f"/api/v1/system/storage/file?kind=photo&member_id={m.id}",
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 403


def test_storage_delete_orphan(client, make_member, grant_permission, monkeypatch, tmp_path):
    import uuid as uuid_mod

    from app.core.config import settings

    monkeypatch.setattr(settings, "MEDIA_ROOT", str(tmp_path))
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    orphan_id = uuid_mod.uuid4()
    (tmp_path / "photos").mkdir(parents=True, exist_ok=True)
    orphan_path = tmp_path / "photos" / f"{orphan_id}.bin"
    orphan_path.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 50)

    # system.manage alone can delete an orphan (no member referenced).
    resp = client.delete(f"/api/v1/system/storage/file?kind=photo&member_id={orphan_id}", headers=h)
    assert resp.status_code == 200
    assert resp.json()["was_referenced"] is False
    assert not orphan_path.exists()


def test_storage_delete_referenced_needs_members_manage(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    from app.core.config import settings

    monkeypatch.setattr(settings, "MEDIA_ROOT", str(tmp_path))
    grant_permission("membre", "eticmembers.system.manage")
    # An admin able to upload/delete member files necessarily also reads them.
    grant_permission("uploader", "eticmembers.members.read")
    grant_permission("uploader", "eticmembers.members.manage")
    m = make_member(groups=["membre", "uploader"])
    h = auth_headers(m.google_sub, m.email)

    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 100
    assert (
        client.post(
            f"/api/v1/members/{m.id}/photo",
            files={"file": ("p.png", png, "image/png")},
            headers=h,
        ).status_code
        == 200
    )
    photo_path = tmp_path / "photos" / f"{m.id}.bin"
    assert photo_path.exists()

    # A user with the server-management right but not members.manage cannot delete a
    # referenced file.
    grant_permission("readers", "eticmembers.system.manage")
    reader = make_member(groups=["readers"])
    rh = auth_headers(reader.google_sub, reader.email)
    resp = client.delete(f"/api/v1/system/storage/file?kind=photo&member_id={m.id}", headers=rh)
    assert resp.status_code == 403
    assert photo_path.exists()

    # With members.manage the file is deleted AND the member reference is cleared.
    resp = client.delete(f"/api/v1/system/storage/file?kind=photo&member_id={m.id}", headers=h)
    assert resp.status_code == 200
    assert resp.json()["was_referenced"] is True
    assert not photo_path.exists()
    # The member document endpoint now 404s (reference cleared, no dangling URL).
    assert client.get(f"/api/v1/members/{m.id}/photo", headers=h).status_code == 404
    # And the file is gone from the storage inventory.
    inventory = client.get("/api/v1/system/storage", headers=h).json()
    assert all(f["member_id"] != str(m.id) for f in inventory["files"] if f["kind"] == "photo")


def test_storage_bulk_delete(client, make_member, grant_permission, monkeypatch, tmp_path):
    import uuid as uuid_mod

    from app.core.config import settings

    monkeypatch.setattr(settings, "MEDIA_ROOT", str(tmp_path))
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    (tmp_path / "photos").mkdir(parents=True, exist_ok=True)
    ids = [uuid_mod.uuid4() for _ in range(3)]
    paths = [tmp_path / "photos" / f"{i}.bin" for i in ids]
    for p in paths:
        p.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 50)

    # Two real orphans + one already-missing id: only the two present ones are deleted.
    resp = client.post(
        "/api/v1/system/storage/delete",
        headers=h,
        json={
            "files": [
                {"kind": "photo", "member_id": str(ids[0])},
                {"kind": "photo", "member_id": str(ids[1])},
                {"kind": "photo", "member_id": str(uuid_mod.uuid4())},
            ]
        },
    )
    assert resp.status_code == 200
    assert resp.json()["deleted"] == 2
    assert not paths[0].exists() and not paths[1].exists()
    assert paths[2].exists()  # not in the request, untouched


def test_storage_bulk_delete_requires_permission(client, make_member):
    import uuid as uuid_mod

    m = make_member()
    h = auth_headers(m.google_sub, m.email)
    resp = client.post(
        "/api/v1/system/storage/delete",
        headers=h,
        json={"files": [{"kind": "photo", "member_id": str(uuid_mod.uuid4())}]},
    )
    assert resp.status_code == 403


def test_storage_delete_unknown_and_missing(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    import uuid as uuid_mod

    from app.core.config import settings

    monkeypatch.setattr(settings, "MEDIA_ROOT", str(tmp_path))
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    assert (
        client.delete(
            f"/api/v1/system/storage/file?kind=bogus&member_id={m.id}", headers=h
        ).status_code
        == 404
    )
    assert (
        client.delete(
            f"/api/v1/system/storage/file?kind=photo&member_id={uuid_mod.uuid4()}", headers=h
        ).status_code
        == 404
    )


# --- Forced backups (« Sauvegarder maintenant », /system/backups/run) --------------
#
# The API never takes the backup itself: it queues a row that the backup service claims
# on its next poll (services/backup_runs.py + app.maintenance.schedule). These tests walk
# that hand-off, because nothing else in the stack does.


def _system_admin(make_member, grant_permission):
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    return auth_headers(m.google_sub, m.email)


def test_run_backup_requires_permission(client, make_member):
    m = make_member()
    resp = client.post(
        "/api/v1/system/backups/run",
        json={"target": "database"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 403


def test_run_backup_queues_a_pending_run_and_shows_it_in_the_overview(
    client, make_member, grant_permission
):
    h = _system_admin(make_member, grant_permission)

    resp = client.post("/api/v1/system/backups/run", json={"target": "database"}, headers=h)
    assert resp.status_code == 202
    run = resp.json()
    assert run["target"] == "database"
    assert run["status"] == "pending"  # the backup service has not claimed it yet

    overview = client.get("/api/v1/system/backups", headers=h).json()
    assert overview["database"]["last_run"]["id"] == run["id"]
    assert overview["media"]["last_run"] is None  # the two targets are independent


def test_run_backup_refuses_a_second_run_while_one_is_in_flight(
    client, make_member, grant_permission
):
    h = _system_admin(make_member, grant_permission)

    assert (
        client.post(
            "/api/v1/system/backups/run", json={"target": "database"}, headers=h
        ).status_code
        == 202
    )
    resp = client.post("/api/v1/system/backups/run", json={"target": "database"}, headers=h)
    assert resp.status_code == 409
    # ...but the other target is not blocked by it.
    assert (
        client.post("/api/v1/system/backups/run", json={"target": "media"}, headers=h).status_code
        == 202
    )


def test_run_backup_rejects_an_unknown_target(client, make_member, grant_permission):
    h = _system_admin(make_member, grant_permission)
    resp = client.post("/api/v1/system/backups/run", json={"target": "bogus"}, headers=h)
    assert resp.status_code == 409


def test_backup_service_claims_the_run_then_reports_its_outcome(
    client, make_member, grant_permission
):
    """The hand-off scripts/backup.sh performs: claim (via `schedule wait`), dump, report."""
    from app.core.db import SessionLocal
    from app.maintenance import schedule
    from app.services import backup_runs

    h = _system_admin(make_member, grant_permission)
    run_id = client.post(
        "/api/v1/system/backups/run", json={"target": "database"}, headers=h
    ).json()["id"]

    session = SessionLocal()
    claimed = backup_runs.claim_pending(session, "database")
    assert claimed is not None and str(claimed.id) == run_id
    assert claimed.status == "running"
    # Claimed exactly once: a second poll (or the media service) must not re-run it.
    assert backup_runs.claim_pending(session, "database") is None
    assert backup_runs.claim_pending(session, "media") is None
    session.close()

    assert (
        client.get("/api/v1/system/backups", headers=h).json()["database"]["last_run"]["status"]
        == "running"
    )

    schedule.report(run_id, "failed", "pg_dump a échoué")

    last_run = client.get("/api/v1/system/backups", headers=h).json()["database"]["last_run"]
    assert last_run["status"] == "failed"
    assert last_run["message"] == "pg_dump a échoué"
    assert last_run["finished_at"] is not None
    # A finished run no longer blocks the button.
    assert (
        client.post(
            "/api/v1/system/backups/run", json={"target": "database"}, headers=h
        ).status_code
        == 202
    )


def test_a_run_no_service_ever_claims_times_out_instead_of_blocking_the_button(
    client, make_member, grant_permission
):
    """Backup service down: the run must not stay 'en cours' — and lock the UI — forever."""
    from datetime import UTC, datetime, timedelta

    from app.core.db import SessionLocal
    from app.models import BackupRun
    from app.services import backup_runs

    h = _system_admin(make_member, grant_permission)
    run_id = client.post("/api/v1/system/backups/run", json={"target": "media"}, headers=h).json()[
        "id"
    ]

    session = SessionLocal()
    run = session.get(BackupRun, uuid.UUID(run_id))
    run.created_at = datetime.now(UTC) - backup_runs._STALE_AFTER - timedelta(minutes=1)
    session.commit()
    session.close()

    last_run = client.get("/api/v1/system/backups", headers=h).json()["media"]["last_run"]
    assert last_run["status"] == "failed"
    assert "délai" in last_run["message"]
    assert (
        client.post("/api/v1/system/backups/run", json={"target": "media"}, headers=h).status_code
        == 202
    )


def test_media_snapshot_is_dated_by_its_name_not_its_mtime(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    """A snapshot taken today of media untouched for a week must not be reported as a
    week-old backup.

    ``rsync -a`` copies the source directory's mtime onto the snapshot it creates, so the
    fresh snapshot inherits the date of the last media change. Only its name carries the
    instant it was taken — that is what the page must show, otherwise a successful backup
    (forced from the button, or scheduled) looks like it never happened.
    """
    from app.core.config import settings

    media_dir = tmp_path / "media"
    mirror = media_dir / "mirror"
    mirror.mkdir(parents=True)
    (mirror / "photo.jpg").write_bytes(b"x" * 10)

    week_ago = time.time() - 7 * 86400
    taken_at = datetime.now(UTC).replace(microsecond=0)
    snap = media_dir / "snapshots" / taken_at.strftime("%Y%m%d-%H%M%S")
    snap.mkdir(parents=True)
    os.link(mirror / "photo.jpg", snap / "photo.jpg")
    os.utime(snap, (week_ago, week_ago))  # what rsync -a leaves behind
    os.utime(mirror, (time.time(), time.time()))  # what scripts/media_backup.sh touches

    monkeypatch.setattr(settings, "MEDIA_BACKUPS_DIR", str(media_dir))
    monkeypatch.setattr(settings, "DB_BACKUPS_DIR", str(tmp_path / "db"))
    h = _system_admin(make_member, grant_permission)

    media_info = client.get("/api/v1/system/backups", headers=h).json()["media"]
    assert media_info["snapshots"][0]["created_at"].startswith(taken_at.strftime("%Y-%m-%dT%H:%M"))
    assert media_info["last_snapshot_at"].startswith(taken_at.strftime("%Y-%m-%d"))
    # ...so a daily cadence does not flag the backup as overdue either.
    assert media_info["overdue"] is False
    # The mirror reports when it was refreshed (its own mtime), not the age of the media.
    assert media_info["mirror_updated_at"].startswith(datetime.now(UTC).strftime("%Y-%m-%d"))

    metrics = client.get("/api/v1/system/metrics", headers=h).json()
    assert metrics["backups"]["last_media_snapshot_at"].startswith(taken_at.strftime("%Y-%m-%d"))
    assert metrics["backups"]["media_backup_overdue"] is False


def test_stale_delay_tolerates_a_long_media_cycle(client, make_member, grant_permission):
    """m1 — un cycle média forcé qui dure 20 min tourne encore : ne pas le déclarer échoué.

    Quinze minutes ne suffisaient pas (reap + miroir + snapshot rsync sur un volume chargé),
    et l'UI affichait « échec » d'une sauvegarde qui allait aboutir.
    """
    from datetime import UTC, datetime, timedelta

    from app.core.db import SessionLocal
    from app.models import BackupRun
    from app.services import backup_runs

    assert backup_runs._STALE_AFTER >= timedelta(minutes=60)

    h = _system_admin(make_member, grant_permission)
    run_id = client.post("/api/v1/system/backups/run", json={"target": "media"}, headers=h).json()[
        "id"
    ]
    session = SessionLocal()
    run = session.get(BackupRun, uuid.UUID(run_id))
    run.created_at = datetime.now(UTC) - timedelta(minutes=20)
    run.status = "running"
    session.commit()
    session.close()

    last_run = client.get("/api/v1/system/backups", headers=h).json()["media"]["last_run"]
    assert last_run["status"] == "running"


# --- C1/M1 — intégrité des dumps et pannes silencieuses -----------------------------
#
# Le cœur du lot : un pg_dump tronqué laisse un fichier non vide, d'horodatage FRAIS. La
# page le voyait « à jour » (badge vert), et la rétention élaguait un vrai dump derrière
# lui. Ces tests interdisent le retour de ce comportement.


def _backup_dirs(monkeypatch, tmp_path):
    from app.core.config import settings
    from app.services import system as system_service

    db_dir = tmp_path / "db"
    media_dir = tmp_path / "media"
    (media_dir / "snapshots").mkdir(parents=True)
    db_dir.mkdir()
    monkeypatch.setattr(settings, "DB_BACKUPS_DIR", str(db_dir))
    monkeypatch.setattr(settings, "MEDIA_BACKUPS_DIR", str(media_dir))
    # Le chien de garde est bridé à un passage/10 min : le réarmer pour chaque test.
    monkeypatch.setattr(system_service, "_last_health_check", 0.0)
    system_service._dump_validity_cache.clear()
    return db_dir, media_dir


def test_a_truncated_dump_is_not_a_backup(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    """C1/M1(b) — un dump tronqué au mtime frais ne doit PAS faire un badge vert."""
    db_dir, _ = _backup_dirs(monkeypatch, tmp_path)
    _write_truncated(db_dir / f"eticmembers_{_DB_TS}.dump")

    h = _system_admin(make_member, grant_permission)
    db_info = client.get("/api/v1/system/backups", headers=h).json()["database"]

    # Le fichier est bien là, et bien frais…
    assert db_info["count"] == 1
    assert db_info["backups"][0]["size_bytes"] > 0
    # …mais ce n'est pas une sauvegarde : aucune date de dernière sauvegarde valide.
    assert db_info["last_backup_at"] is None
    assert db_info["overdue"] is None  # rien de valide à comparer — surtout pas « à jour »

    # Et l'incident est levé sans qu'on ait rien demandé.
    events = client.get(
        "/api/v1/system/events", headers=h, params={"source": "backup", "resolved": "false"}
    ).json()["items"]
    assert any("inexploitable" in e["message"] for e in events), events


def test_a_valid_dump_next_to_a_truncated_one_still_counts(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    """Le dump valide plus ancien reste la dernière sauvegarde réelle."""
    from datetime import UTC, datetime

    db_dir, _ = _backup_dirs(monkeypatch, tmp_path)
    good = _write_artifact(db_dir / "eticmembers_20260706-030000.dump")
    past = time.time() - 3600
    os.utime(good, (past, past))
    # Plus récent, et cassé : réécrit APRÈS son manifeste (empreinte discordante).
    broken = _write_artifact(db_dir / f"eticmembers_{_DB_TS}.dump")
    broken.write_bytes(b"PGDMP-reecrit-apres-verification")

    h = _system_admin(make_member, grant_permission)
    db_info = client.get("/api/v1/system/backups", headers=h).json()["database"]
    assert db_info["count"] == 2  # les deux fichiers sont bien listés
    # …mais la fraîcheur se mesure sur le dernier dump VALIDE, pas sur le dernier fichier.
    reported = datetime.fromisoformat(db_info["last_backup_at"])
    assert abs((reported - datetime.fromtimestamp(past, tz=UTC)).total_seconds()) < 2


def test_an_overdue_backup_raises_an_incident_on_its_own(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    """M1(c) — un retard doit produire un ServerEvent, pas seulement un badge."""
    from datetime import UTC, datetime, timedelta

    from app.core.db import SessionLocal
    from app.services import system as system_service

    db_dir, _ = _backup_dirs(monkeypatch, tmp_path)
    dump = _write_artifact(db_dir / "eticmembers_20260101-030000.dump")
    old = (datetime.now(UTC) - timedelta(days=30)).timestamp()
    os.utime(dump, (old, old))

    session = SessionLocal()
    emitted = system_service.check_backup_health(session, force=True)
    session.close()
    assert any("en retard" in m for m in emitted), emitted

    # Idempotent : tant que l'incident est ouvert, il n'en crée pas un second.
    session = SessionLocal()
    assert system_service.check_backup_health(session, force=True) == []
    session.close()


def test_scheduled_backup_failure_is_recorded_like_a_forced_one(
    client, make_member, grant_permission
):
    """M1(a) — un tick CRON qui échoue laisse une ligne backup_runs ET un incident critique.

    Avant : RUN_ID vide sur un tick CRON -> `finish` jamais appelé -> aucune trace du tout.
    C'est le chemin qu'emprunte scripts/backup.sh (`schedule record database failed …`).
    """
    from app.core.db import SessionLocal
    from app.maintenance import schedule

    h = _system_admin(make_member, grant_permission)

    schedule.record("database", "failed", "Le dump produit est tronqué ou corrompu.")

    last_run = client.get("/api/v1/system/backups", headers=h).json()["database"]["last_run"]
    assert last_run["status"] == "failed"
    assert last_run["message"] == "Le dump produit est tronqué ou corrompu."
    assert last_run["finished_at"] is not None

    events = client.get("/api/v1/system/events", headers=h, params={"source": "backup"}).json()
    assert any(
        e["level"] == "critical" and "base de données" in e["message"] for e in events["items"]
    ), events

    # Une réussite planifiée est tracée aussi, et ne lève aucun incident.
    session = SessionLocal()
    session.close()
    schedule.record("media", "success")
    media_run = client.get("/api/v1/system/backups", headers=h).json()["media"]["last_run"]
    assert media_run["status"] == "success"


def test_an_impossible_cron_is_an_alarm_not_an_unknown(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    """M3 — « 0 0 30 2 * » : une cadence qui ne se déclenche jamais.

    L'API la refuse maintenant en 422 (cf. test_settings.py). Restait le seul chemin par
    lequel elle peut encore arriver : une ligne écrite à la main en base (ou un .env). Elle
    ne doit alors ni faire boucler la boucle d'attente à l'infini, ni passer inaperçue.
    """
    from app.core.db import SessionLocal
    from app.models import AppSetting
    from app.services import app_settings
    from app.services import system as system_service

    _backup_dirs(monkeypatch, tmp_path)

    session = SessionLocal()
    session.add(AppSetting(key="db_backup_cron", value="0 0 30 2 *"))
    session.commit()
    app_settings.invalidate_cache()

    # 1. Elle est DITE : incident critique, sans qu'un admin ait ouvert quoi que ce soit.
    emitted = system_service.check_backup_health(session, force=True)
    assert any("impossible" in m for m in emitted), emitted

    # 2. Elle ne désactive PAS les sauvegardes : la cadence effective retombe sur un repli
    #    calculable, donc la boucle d'attente a toujours une occurrence à atteindre.
    effective = app_settings.get_value(session, "db_backup_cron")
    from app.core import cron

    assert cron.is_reachable(effective)
    session.close()

    h = _system_admin(make_member, grant_permission)
    db_info = client.get("/api/v1/system/backups", headers=h).json()["database"]
    assert db_info["cron"] == effective
    assert db_info["next_run_at"] is not None  # une occurrence existe bel et bien

    # 3. Et l'incident est lisible depuis la page « Gestion serveur ».
    events = client.get(
        "/api/v1/system/events", headers=h, params={"source": "backup", "resolved": "false"}
    ).json()["items"]
    assert any("0 0 30 2 *" in (e["detail"] or "") for e in events), events


# --- T7 — un bulletin d'adhésion n'est pas une métrique système ----------------------


def test_system_manage_alone_cannot_read_a_membership_form(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    """Le bulletin d'adhésion est un document nominatif signé (adresse, date de naissance,
    signature). ``system.manage`` est un droit d'infrastructure : il ne l'ouvre pas."""
    from app.core.config import settings

    monkeypatch.setattr(settings, "MEDIA_ROOT", str(tmp_path))

    grant_permission("membre", "eticmembers.system.manage")
    grant_permission("uploader", "eticmembers.members.read")
    grant_permission("uploader", "eticmembers.members.manage")
    owner = make_member(groups=["membre", "uploader"])
    oh = auth_headers(owner.google_sub, owner.email)

    pdf = b"%PDF-1.4\n%test\n" + b"0" * 64
    assert (
        client.post(
            f"/api/v1/members/{owner.id}/membership-form",
            files={"file": ("ba.pdf", pdf, "application/pdf")},
            headers=oh,
        ).status_code
        == 200
    )

    # Un administrateur « serveur » (infra) : system.manage, rien d'autre.
    grant_permission("infra", "eticmembers.system.manage")
    infra = make_member(groups=["infra"])
    ih = auth_headers(infra.google_sub, infra.email)

    resp = client.get(
        f"/api/v1/system/storage/file?kind=membership_form&member_id={owner.id}", headers=ih
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["required_permission"] == "eticmembers.members.manage"

    # La photo, elle, reste servie (elle n'est pas une pièce nominative signée).
    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 100
    client.post(
        f"/api/v1/members/{owner.id}/photo",
        files={"file": ("p.png", png, "image/png")},
        headers=oh,
    )
    assert (
        client.get(
            f"/api/v1/system/storage/file?kind=photo&member_id={owner.id}", headers=ih
        ).status_code
        == 200
    )

    # Avec les deux droits, le bulletin est servi.
    assert (
        client.get(
            f"/api/v1/system/storage/file?kind=membership_form&member_id={owner.id}", headers=oh
        ).status_code
        == 200
    )


# --- C3 — la restauration (scripts/restore.sh) --------------------------------------
#
# « Restore-test backups periodically » était une ligne de TODO dans le README : ni script,
# ni doc, ni test. Une sauvegarde qu'on ne sait pas restaurer n'est pas une sauvegarde.
# Ces deux tests exercent le script réel :
#   - le premier, partout : vérification d'intégrité + APPARIEMENT dump ↔ snapshot ;
#   - le second, dès qu'un PostgreSQL est joignable : un aller-retour COMPLET (dump, base
#     détruite, restauration, contrôle du contenu) sur une base jetable.

RESTORE_SH = Path(__file__).resolve().parents[2] / "scripts" / "restore.sh"


def _make_backup_tree(
    root: Path,
    *,
    dumps: dict[str, bytes],
    snapshots: dict[str, dict[str, bytes]],
    unverified: set[str] = frozenset(),
):
    """Reproduit la disposition des volumes : dumps d'un côté, mirror/snapshots de l'autre.
    ``unverified`` : dumps SANS manifeste (jamais vérifiés par le service backup)."""
    db_dir = root / "db"
    media_bk = root / "media_backups"
    db_dir.mkdir(parents=True)
    (media_bk / "mirror").mkdir(parents=True)
    (media_bk / "snapshots").mkdir(parents=True)
    for name, blob in dumps.items():
        _write_artifact(db_dir / name, blob, manifest=name not in unverified)
    for ts, files in snapshots.items():
        photos = media_bk / "snapshots" / ts / "photos"
        photos.mkdir(parents=True)
        for fname, blob in files.items():
            (photos / fname).write_bytes(blob)
    return db_dir, media_bk


def _run_restore(*args: str, db_dir: Path, media_bk: Path, media_root: Path, **extra: str):
    env = {
        **os.environ,
        "DB_BACKUPS_DIR": str(db_dir),
        "MEDIA_BACKUPS_DIR": str(media_bk),
        "MEDIA_ROOT": str(media_root),
        **extra,
    }
    return subprocess.run(
        ["bash", str(RESTORE_SH), *args], capture_output=True, text=True, env=env, timeout=120
    )


@pytest.mark.skipif(shutil.which("bash") is None, reason="bash requis")
def test_restore_refuses_a_truncated_dump_and_pairs_the_closest_snapshot(tmp_path):
    """C1 + M2, côté restauration.

    Le dump le plus RÉCENT est tronqué : restore.sh doit l'écarter et redescendre sur le
    dernier dump valide — jamais proposer à l'opérateur, un jour de sinistre, un fichier qui
    ne contient rien. Et il doit apparier ce dump avec le snapshot média le plus proche dans
    le temps, pas avec le plus récent.
    """
    db_dir, media_bk = _make_backup_tree(
        tmp_path,
        dumps={
            "eticmembers_20260705-030000.dump": b"PGDMP-bon" * 10,  # valide, plus ancien
            "eticmembers_20260707-030000.dump": b"PGDMP-tronque",  # jamais vérifié, plus récent
        },
        unverified={"eticmembers_20260707-030000.dump"},
        snapshots={
            "20260705-031000": {"a.bin": b"BON"},  # 10 min après le dump valide
            "20260707-030500": {"a.bin": b"TROP-RECENT"},  # 2 jours plus tard
        },
    )
    # Le script trie par mtime : le dump tronqué doit vraiment être le plus RÉCENT, sinon on
    # ne teste pas le cas qui compte (celui où le fichier « le plus frais » est une coquille).
    past = time.time() - 86400
    os.utime(db_dir / "eticmembers_20260705-030000.dump", (past, past))

    res = _run_restore("--dry-run", db_dir=db_dir, media_bk=media_bk, media_root=tmp_path / "media")
    out = res.stdout + res.stderr
    assert res.returncode == 0, out

    # Le dump tronqué est écarté, le dump valide est retenu.
    assert "eticmembers_20260707-030000.dump" in out and "invalide" in out
    assert "dump           : eticmembers_20260705-030000.dump" in out
    # …et apparié au snapshot le PLUS PROCHE (10 min), pas au plus récent.
    assert "snapshot média : 20260705-031000" in out
    assert "0h10m après le dump" in out

    # --list dit à l'opérateur, noir sur blanc, lequel est inutilisable.
    listing = _run_restore(
        "--list", db_dir=db_dir, media_bk=media_bk, media_root=tmp_path / "media"
    )
    assert "INUTILISABLE" in listing.stdout
    # Et rappelle qu'on ne restaure jamais depuis le miroir.
    assert "miroir" in listing.stdout and "SNAPSHOT" in listing.stdout


@pytest.mark.skipif(
    shutil.which("psql") is None or shutil.which("pg_dump") is None or not os.environ.get("PGHOST"),
    reason="PostgreSQL joignable requis (PGHOST + client psql/pg_dump 18)",
)
def test_restore_really_replays_on_a_throwaway_database(tmp_path):
    """C3 — l'aller-retour COMPLET, sur une vraie base jetable : dump -> destruction ->
    restauration -> contrôle du contenu ET des médias appariés.

    Identifiants d'opérateur : ``RESTORE_PGUSER`` / ``RESTORE_PGPASSWORD`` (superuser de
    l'instance de test), comme le jour du sinistre.
    """
    import secrets

    db_name = f"etic_restore_test_{secrets.token_hex(4)}"
    user = os.environ.get("RESTORE_PGUSER", "postgres")
    admin = {**os.environ, "PGPASSWORD": os.environ.get("RESTORE_PGPASSWORD", "postgres")}
    host = os.environ["PGHOST"]

    def psql(dbname: str, sql: str) -> str:
        cmd = ["psql", "-h", host, "-U", user, "-d", dbname, "-qAt", "-v", "ON_ERROR_STOP=1"]
        res = subprocess.run(
            [*cmd, "-c", sql], capture_output=True, text=True, env=admin, timeout=60
        )
        assert res.returncode == 0, res.stderr
        return res.stdout.strip()

    psql("postgres", f'CREATE DATABASE "{db_name}";')
    # restore.sh recrée les objets au nom du rôle owner de la base (--role=<base>_owner).
    psql("postgres", f'CREATE ROLE "{db_name}_owner";')
    try:
        psql(
            db_name,
            "CREATE TABLE members (id uuid PRIMARY KEY, first_name text, "
            "profile_picture_url text);",
        )
        mid = "11111111-1111-1111-1111-111111111111"
        psql(db_name, f"INSERT INTO members VALUES ('{mid}', 'Alice', '/photo');")

        db_dir = tmp_path / "db"
        media_bk = tmp_path / "media_backups"
        media_root = tmp_path / "media"
        snap = media_bk / "snapshots" / "20260707-030000" / "photos"
        snap.mkdir(parents=True)
        (snap / f"{mid}.bin").write_bytes(b"PHOTO-V1")
        db_dir.mkdir(parents=True)
        (media_root / "photos").mkdir(parents=True)

        # Un vrai dump, produit et manifesté exactement comme scripts/backup.sh le fait.
        dump = db_dir / f"{db_name}_20260707-030000.dump"
        dumped = subprocess.run(
            ["pg_dump", "-Fc", "-h", host, "-U", user, "-d", db_name, "-f", str(dump)],
            capture_output=True,
            env=admin,
            timeout=120,
        )
        assert dumped.returncode == 0, dumped.stderr
        _write_artifact(dump, dump.read_bytes())

        # LE SINISTRE : la base est perdue, les médias avec.
        psql(db_name, "DROP SCHEMA public CASCADE; CREATE SCHEMA public;")
        remaining = psql(
            db_name,
            "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';",
        )
        assert remaining == "0"

        # --snapshot explicite : la base jetable n'est pas « eticmembers », or seule
        # celle-ci a des médias — l'opérateur qui désigne un snapshot sait ce qu'il fait.
        res = _run_restore(
            "--yes",
            "--snapshot",
            "20260707-030000",
            db_dir=db_dir,
            media_bk=media_bk,
            media_root=media_root,
            RESTORE_PGHOST=host,
            RESTORE_PGUSER=user,
            RESTORE_PGPASSWORD=admin["PGPASSWORD"],
        )
        assert res.returncode == 0, res.stdout + res.stderr

        # La base est revenue…
        assert psql(db_name, "SELECT first_name FROM members;") == "Alice"
        # …et son média apparié aussi, restauré depuis le SNAPSHOT (jamais depuis le miroir).
        assert (media_root / "photos" / f"{mid}.bin").read_bytes() == b"PHOTO-V1"
        assert "cohérence OK" in res.stdout
    finally:
        psql("postgres", f'DROP DATABASE IF EXISTS "{db_name}" WITH (FORCE);')
        psql("postgres", f'DROP ROLE IF EXISTS "{db_name}_owner";')
