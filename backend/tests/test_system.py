"""Server-management endpoints tests (/system/*): error events, metrics, backups,
internal media storage."""

from __future__ import annotations

import gzip
import os
import time
import uuid
from datetime import UTC, datetime

from app.services import server_events
from tests.conftest import auth_headers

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

    # Fake DB dumps (like scripts/backup.sh writes them).
    db_dir = tmp_path / "db"
    db_dir.mkdir()
    old = db_dir / "etic-20260601-030000.sql.gz"
    new = db_dir / "etic-20260707-030000.sql.gz"
    old.write_bytes(gzip.compress(b"old dump"))
    new.write_bytes(gzip.compress(b"new dump" * 10))
    # Make "old" actually older than "new".
    past = time.time() - 3 * 86400
    os.utime(old, (past, past))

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
    assert db_info["count"] == 2
    # Sorted newest first.
    assert db_info["backups"][0]["filename"] == "etic-20260707-030000.sql.gz"
    assert db_info["total_size_bytes"] == old.stat().st_size + new.stat().st_size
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
    (db_dir / "etic-20260707-030000.sql.gz").write_bytes(gzip.compress(b"dump"))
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
    dump = db_dir / "etic-20260601-030000.sql.gz"
    dump.write_bytes(gzip.compress(b"dump"))
    monkeypatch.setattr(settings, "DB_BACKUPS_DIR", str(db_dir))
    monkeypatch.setattr(settings, "MEDIA_BACKUPS_DIR", str(tmp_path / "media"))

    grant_permission("membre", "eticmembers.system.manage")
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)
    saved = client.patch("/api/v1/settings", json={"db_backup_cron": daily}, headers=h)
    assert saved.status_code == 200

    def overdue_with_dump_taken_at(moment: datetime) -> bool | None:
        stamp = moment.timestamp()
        os.utime(dump, (stamp, stamp))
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
