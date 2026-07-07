"""Server-management endpoints tests (/system/*): error events, metrics, backups."""

from __future__ import annotations

import gzip
import os
import time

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
    grant_permission("membre", "logs.read")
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
    grant_permission("membre", "logs.read")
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
    """Without logs.read, the resolve mutation is forbidden."""
    m = make_member()
    h = auth_headers(m.google_sub, m.email)
    eid = server_events.record(source="exception", message="x")
    resp = client.patch(f"/api/v1/system/events/{eid}/resolve", headers=h)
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
    grant_permission("membre", "logs.read")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    server_events.record(source="exception", level="critical", message="open incident")

    resp = client.get("/api/v1/system/metrics", headers=h)
    assert resp.status_code == 200
    body = resp.json()
    assert body["database"]["reachable"] is True
    assert body["database"]["latency_ms"] is not None
    assert body["system"]["disk"]["total_bytes"] > 0
    # Disk carries the volume label keys (mountpoint/device may be null off Linux).
    assert "mountpoint" in body["system"]["disk"]
    assert "device" in body["system"]["disk"]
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

    grant_permission("membre", "logs.read")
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

    grant_permission("membre", "logs.read")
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
