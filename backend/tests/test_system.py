"""Server-management endpoints tests (/system/*): error events, metrics, forced backups
(the queue between the button and the backup service), internal media storage.

Tout ce qui touche au CONTENU des sauvegardes (bucket, cycles, page, chien de garde,
restauration) vit dans tests/test_backups.py."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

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


# The unhandled-exception incident (exactly one row, trace kept) is covered by
# tests/test_errors.py.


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
    from pathlib import Path

    from app.core.config import settings

    Path(settings.MEDIA_ROOT).mkdir(parents=True)  # sans lui, seul le disque système compte

    resp = client.get("/api/v1/system/metrics", headers=h)
    assert resp.status_code == 200
    body = resp.json()
    assert body["database"]["reachable"] is True
    assert body["database"]["latency_ms"] is not None
    disks = body["system"]["disks"]
    assert disks and all(d["total_bytes"] > 0 for d in disks)
    assert sorted(r for d in disks for r in d["roles"]) == ["media", "system"]
    assert body["app"]["uptime_seconds"] >= 0
    assert body["incidents"]["open_critical"] >= 1
    assert body["incidents"]["last_24h"] >= 1
    # No backup storage configured in tests: freshness is unknown, not an alarm.
    assert body["backups"]["storage_configured"] is False
    assert body["backups"]["db_backup_overdue"] is None


def _fake_disks(monkeypatch, tmp_path, media: tuple[int, int, int] | None):
    """``/`` sur un disque (st_dev 1, f_fsid 11, 100 blocs de 1 octet) et MEDIA_ROOT sur
    ``media`` = (st_dev, f_fsid, blocs), ou dossier absent si ``None``. ``os`` n'est remplacé
    que dans le module testé, pas pour tout le processus."""
    from types import SimpleNamespace

    from app.core.config import settings
    from app.services import system as system_service

    root = tmp_path / "media-root"
    if media is not None:
        root.mkdir()
    monkeypatch.setattr(settings, "MEDIA_ROOT", str(root))
    layout = {"/": (1, 11, 100), str(root): media}

    def statvfs(p):
        _dev, fsid, blocks = layout[str(p)]
        return SimpleNamespace(
            f_blocks=blocks, f_frsize=1, f_fsid=fsid, f_bfree=blocks // 4, f_bavail=blocks // 4
        )

    fake_os = SimpleNamespace(
        stat=lambda p: SimpleNamespace(st_dev=layout[str(p)][0]), statvfs=statvfs
    )
    monkeypatch.setattr(system_service, "os", fake_os)
    return system_service._disks()


def test_disks_one_entry_per_physical_disk(monkeypatch, tmp_path):
    # Production : le volume des médias est sur un second disque.
    disks = _fake_disks(monkeypatch, tmp_path, (2, 22, 50))
    assert [(d["roles"], d["total_bytes"]) for d in disks] == [(["system"], 100), (["media"], 50)]
    assert disks[0]["used_bytes"] == 75 and disks[0]["free_bytes"] == 25


def test_disks_same_size_but_distinct_kept_apart(monkeypatch, tmp_path):
    # Deux volumes provisionnés à la même taille restent deux disques.
    disks = _fake_disks(monkeypatch, tmp_path, (2, 22, 100))
    assert [d["roles"] for d in disks] == [["system"], ["media"]]


def test_disks_overlay_root_merged_by_fsid(monkeypatch, tmp_path):
    # ``/`` d'un conteneur est un overlay (st_dev propre) dont le statfs rend le f_fsid du
    # système de fichiers dessous.
    disks = _fake_disks(monkeypatch, tmp_path, (7, 11, 100))
    assert [d["roles"] for d in disks] == [["system", "media"]]


def test_disks_same_device_merged_without_fsid(monkeypatch, tmp_path):
    # f_fsid non fourni (0) : même st_dev suffit à reconnaître le même disque.
    disks = _fake_disks(monkeypatch, tmp_path, (1, 0, 100))
    assert [d["roles"] for d in disks] == [["system", "media"]]


def test_disks_media_missing_reports_system_only(monkeypatch, tmp_path):
    disks = _fake_disks(monkeypatch, tmp_path, None)
    assert [d["roles"] for d in disks] == [["system"]]


def test_disks_media_unreadable_reports_system_only(monkeypatch, tmp_path):
    from app.services import system as system_service

    _fake_disks(monkeypatch, tmp_path, (2, 22, 50))

    def broken(p):
        if str(p) != "/":
            raise OSError(5, "Input/output error")
        return original("/")

    original = system_service.os.statvfs
    monkeypatch.setattr(system_service.os, "statvfs", broken)
    assert [d["roles"] for d in system_service._disks()] == [["system"]]


# --- Backups inventory (/system/backups) ----------------------------------------


def test_backups_require_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/system/backups", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403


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
    """The hand-off the backup service performs: claim (``schedule.wait_for_any``), dump,
    report."""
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


def test_stale_delay_tolerates_a_long_media_cycle(client, make_member, grant_permission):
    """m1 — un cycle média forcé qui dure 20 min tourne encore : ne pas le déclarer échoué.

    Quinze minutes ne suffisaient pas (purge + archive + chiffrement + envoi d'un stock
    chargé), et l'UI affichait « échec » d'une sauvegarde qui allait aboutir.
    """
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


def test_scheduled_backup_failure_is_recorded_like_a_forced_one(
    client, make_member, grant_permission
):
    """M1(a) — un tick CRON qui échoue laisse une ligne backup_runs ET un incident critique.

    Avant : un tick CRON n'appelait jamais `finish` -> aucune trace du tout. C'est le chemin
    qu'emprunte le service backup (`schedule.record("database", "failed", …)`).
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
    client, make_member, grant_permission, monkeypatch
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

    # Le chien de garde est bridé à un passage/10 min : le réarmer pour ce test.
    monkeypatch.setattr(system_service, "_last_health_check", None)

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


def test_the_watchdog_runs_on_a_freshly_booted_host(monkeypatch):
    """Le tout premier contrôle ne doit pas être sauté sur une machine qui vient de démarrer.

    ``time.monotonic()`` compte depuis le boot de l'hôte. Tant que le verrou anti-répétition
    partait de ``0.0``, « jamais contrôlé » et « contrôlé au boot » étaient indistinguables :
    pendant les dix premières minutes de vie de la machine, le chien de garde se taisait — et
    les tests qui l'exercent échouaient sur un runner de CI fraîchement démarré tout en
    passant sur un poste allumé depuis des heures.
    """
    from app.core.db import SessionLocal
    from app.models import AppSetting
    from app.services import app_settings
    from app.services import system as system_service

    monkeypatch.setattr("time.monotonic", lambda: 30.0)  # hôte démarré il y a 30 s
    monkeypatch.setattr(system_service, "_last_health_check", None)

    session = SessionLocal()
    session.add(AppSetting(key="db_backup_cron", value="0 0 30 2 *"))
    session.commit()
    app_settings.invalidate_cache()

    # force=False : c'est bien le verrou qu'on teste, pas le contournement du verrou.
    emitted = system_service.check_backup_health(session)
    assert any("impossible" in m for m in emitted), emitted

    # Et il reste bridé ensuite : le second passage immédiat ne réécrit rien.
    assert system_service.check_backup_health(session) == []
    session.close()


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
