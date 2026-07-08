"""Server-management endpoints tests (/system/*): error events, metrics, backups,
internal media storage."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from app.services import server_events
from tests.conftest import auth_headers

# --- S3 backup listing test helpers ---------------------------------------------


def _s3_obj(key: str, size: int, dt: datetime) -> dict:
    """Shape of one object as returned by boto3's list_objects_v2."""
    return {"Key": key, "Size": size, "LastModified": dt}


def _install_fake_s3(monkeypatch, objects_by_prefix: dict[str, list[dict]]) -> None:
    """Configure S3 settings and stub boto3.client so system._list_s3_backups runs
    against in-memory objects (keyed by the Prefix passed to paginate)."""
    from app.core.config import settings

    monkeypatch.setattr(settings, "BACKUP_S3_BUCKET", "test-bucket")
    monkeypatch.setattr(settings, "BACKUP_S3_ACCESS_KEY_ID", "key")
    monkeypatch.setattr(settings, "BACKUP_S3_SECRET_ACCESS_KEY", "secret")

    class _Paginator:
        def paginate(self, Bucket, Prefix):  # noqa: N803 - boto3 kwarg names
            return [{"Contents": objects_by_prefix.get(Prefix, [])}]

    class _Client:
        def get_paginator(self, name):
            return _Paginator()

    import boto3

    monkeypatch.setattr(boto3, "client", lambda *a, **k: _Client())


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


def test_backups_unavailable_when_s3_not_configured(client, make_member, grant_permission):
    # No BACKUP_S3_* configured (default) -> the page degrades to "non configuré".
    grant_permission("membre", "logs.read")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    resp = client.get("/api/v1/system/backups", headers=h)
    assert resp.status_code == 200
    body = resp.json()
    assert body["database"]["available"] is False
    assert body["media"]["available"] is False


def test_backups_inventory(client, make_member, grant_permission, monkeypatch):
    from app.core.config import settings

    now = datetime.now(timezone.utc)
    old = now - timedelta(days=10)
    db_prefix = settings.BACKUP_S3_DB_PREFIX
    media_prefix = settings.BACKUP_S3_MEDIA_PREFIX
    objects = {
        db_prefix: [
            _s3_obj(f"{db_prefix}etic-20260601-030000.sql.gz", 100, old),
            _s3_obj(f"{db_prefix}etic-20260707-030000.sql.gz", 900, now),
        ],
        media_prefix: [
            _s3_obj(f"{media_prefix}media_data-20260707-040000.tar.gz", 1000, now),
        ],
    }
    _install_fake_s3(monkeypatch, objects)

    grant_permission("membre", "logs.read")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    resp = client.get("/api/v1/system/backups", headers=h)
    assert resp.status_code == 200
    body = resp.json()

    db_info = body["database"]
    assert db_info["available"] is True
    assert db_info["count"] == 2
    # Sorted newest first; the common prefix is stripped from the displayed name.
    assert db_info["backups"][0]["name"] == "etic-20260707-030000.sql.gz"
    assert db_info["total_size_bytes"] == 1000
    assert db_info["location"] == "s3://test-bucket/etic/db/"
    # Latest archive is fresh (now) -> not overdue.
    assert db_info["overdue"] is False

    media_info = body["media"]
    assert media_info["available"] is True
    assert media_info["count"] == 1
    assert media_info["backups"][0]["name"] == "media_data-20260707-040000.tar.gz"
    assert media_info["total_size_bytes"] == 1000
    assert media_info["overdue"] is False

    assert body["disk"]["total_bytes"] > 0

    # The metrics freshness block sees the same backups.
    metrics = client.get("/api/v1/system/metrics", headers=h).json()
    assert metrics["backups"]["last_db_backup_at"] is not None
    assert metrics["backups"]["db_backup_overdue"] is False
    assert metrics["backups"]["last_media_backup_at"] is not None


# --- Internal media storage (/system/storage) ------------------------------------


def test_storage_require_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/system/storage", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403


def test_storage_unavailable_when_missing(client, make_member, grant_permission, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "MEDIA_ROOT", "/nonexistent/media-root")

    grant_permission("membre", "logs.read")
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

    grant_permission("membre", "logs.read")
    grant_permission("membre", "members.update")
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
