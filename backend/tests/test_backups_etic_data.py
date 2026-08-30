"""Sauvegardes multi-bases de l'instance ETIC Data (bascule 2026-08-30).

Le service backup dumpe CHAQUE base de l'instance (``BACKUP_DATABASES``) plus les globals,
au format custom (``<base>_<ts>.dump``), vérifié par ``pg_restore --list`` côté service.
L'API, elle, n'a pas de client PostgreSQL : sa preuve de validité est le ``.manifest``
(taille + sha256) que le service n'écrit QU'APRÈS une vérification réussie. Ces tests
couvrent ce contrat, la vue par base, l'agrégat « au vert seulement si tout est à jour »,
et la trace par base dans ``backup_runs``.
"""

from __future__ import annotations

import gzip
import hashlib
import os
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

from tests.conftest import auth_headers

NOW_TS = "20260830-030000"


def _write_artifact(path: Path, payload: bytes, *, manifest: bool = True) -> None:
    """Un artefact ETIC Data comme scripts/backup.sh le laisse : fichier + manifeste."""
    path.write_bytes(payload)
    if manifest:
        path.with_name(path.name + ".manifest").write_text(
            f"kind=database\ndatabase=x\ntaken_at_utc={NOW_TS}\nfile={path.name}\n"
            f"size_bytes={len(payload)}\nsha256={hashlib.sha256(payload).hexdigest()}\n"
            "verified=pg_restore_list\n"
        )


def _legacy_dump(payload: bytes = b"CREATE TABLE members (id uuid);\n") -> bytes:
    return gzip.compress(
        b"--\n-- PostgreSQL database dump\n--\n"
        + payload
        + b"\n--\n-- PostgreSQL database dump complete\n--\n"
    )


def _backup_dirs(monkeypatch, tmp_path) -> Path:
    from app.core.config import settings
    from app.services import system as system_service

    db_dir = tmp_path / "db"
    db_dir.mkdir()
    (tmp_path / "media" / "snapshots").mkdir(parents=True)
    monkeypatch.setattr(settings, "DB_BACKUPS_DIR", str(db_dir))
    monkeypatch.setattr(settings, "MEDIA_BACKUPS_DIR", str(tmp_path / "media"))
    monkeypatch.setattr(system_service, "_last_health_check", 0.0)
    system_service._dump_validity_cache.clear()
    return db_dir


def _system_admin(make_member, grant_permission):
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    return auth_headers(m.google_sub, m.email)


def test_per_database_statuses_and_green_aggregate(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    """Deux bases + globals frais et vérifiés : chaque base au vert, agrégat au vert."""
    db_dir = _backup_dirs(monkeypatch, tmp_path)
    _write_artifact(db_dir / f"eticmembers_{NOW_TS}.dump", b"PGDMP-fake-members" * 10)
    _write_artifact(db_dir / f"eticdocs_{NOW_TS}.dump", b"PGDMP-fake-docs" * 5)
    _write_artifact(db_dir / f"globals_{NOW_TS}.sql", b"-- cluster dump\nCREATE ROLE x;\n")

    h = _system_admin(make_member, grant_permission)
    db_info = client.get("/api/v1/system/backups", headers=h).json()["database"]

    assert db_info["overdue"] is False  # l'agrégat ETIC Data
    by_name = {d["name"]: d for d in db_info["databases"]}
    assert set(by_name) == {"eticmembers", "eticdocs", "globals"}
    for status in by_name.values():
        assert status["overdue"] is False
        assert status["count"] == 1
        assert status["last_backup_at"] is not None
        assert status["last_size_bytes"] > 0

    # Chaque artefact est attribué à sa base, valide, et non historique.
    by_file = {b["filename"]: b for b in db_info["backups"]}
    assert by_file[f"eticmembers_{NOW_TS}.dump"]["database"] == "eticmembers"
    assert by_file[f"eticdocs_{NOW_TS}.dump"]["database"] == "eticdocs"
    assert by_file[f"globals_{NOW_TS}.sql"]["database"] == "globals"
    assert all(b["valid"] and not b["legacy"] for b in db_info["backups"])

    # La vue « métriques » voit le même agrégat.
    metrics = client.get("/api/v1/system/metrics", headers=h).json()
    assert metrics["backups"]["db_backup_overdue"] is False


def test_one_stale_database_turns_the_aggregate_red(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    """eticmembers à l'heure ne doit JAMAIS masquer eticdocs en retard : l'agrégat vire,
    et l'incident nomme la base fautive."""
    db_dir = _backup_dirs(monkeypatch, tmp_path)
    _write_artifact(db_dir / f"eticmembers_{NOW_TS}.dump", b"fresh" * 10)
    _write_artifact(db_dir / f"globals_{NOW_TS}.sql", b"-- cluster dump\nCREATE ROLE x;\n")
    stale = db_dir / "eticdocs_20260701-030000.dump"
    _write_artifact(stale, b"old-docs" * 10)
    old = (datetime.now(UTC) - timedelta(days=30)).timestamp()
    os.utime(stale, (old, old))

    h = _system_admin(make_member, grant_permission)
    db_info = client.get("/api/v1/system/backups", headers=h).json()["database"]

    by_name = {d["name"]: d for d in db_info["databases"]}
    assert by_name["eticmembers"]["overdue"] is False
    assert by_name["eticdocs"]["overdue"] is True
    assert db_info["overdue"] is True  # l'agrégat n'est au vert que si TOUT est à jour

    # L'incident (levé par le contrôle de santé embarqué dans la lecture) NOMME la base
    # fautive — et n'accuse pas celle qui est à l'heure.
    events = client.get(
        "/api/v1/system/events", headers=h, params={"source": "backup", "resolved": "false"}
    ).json()["items"]
    assert any("eticdocs" in e["message"] and "en retard" in e["message"] for e in events), events
    assert not any("eticmembers" in e["message"] for e in events), events


def test_a_dump_without_manifest_is_not_a_backup(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    """L'API n'a pas de pg_restore : sans manifeste (écrit APRÈS vérification par le
    service), un .dump frais n'est pas une sauvegarde — et l'incident est levé."""
    db_dir = _backup_dirs(monkeypatch, tmp_path)
    _write_artifact(db_dir / f"eticmembers_{NOW_TS}.dump", b"never-verified", manifest=False)

    h = _system_admin(make_member, grant_permission)
    db_info = client.get("/api/v1/system/backups", headers=h).json()["database"]

    by_name = {d["name"]: d for d in db_info["databases"]}
    assert by_name["eticmembers"]["count"] == 1  # le fichier est bien là…
    assert by_name["eticmembers"]["last_backup_at"] is None  # …mais ce n'est pas une sauvegarde
    assert db_info["backups"][0]["valid"] is False

    events = client.get(
        "/api/v1/system/events", headers=h, params={"source": "backup", "resolved": "false"}
    ).json()["items"]
    assert any("inexploitable" in e["message"] and "eticmembers" in e["message"] for e in events), (
        events
    )


def test_an_altered_dump_fails_the_manifest_check(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    """Un artefact modifié après coup (troncature, corruption disque) ne concorde plus
    avec son manifeste : invalide, même si le manifeste existe."""
    db_dir = _backup_dirs(monkeypatch, tmp_path)
    artifact = db_dir / f"eticmembers_{NOW_TS}.dump"
    _write_artifact(artifact, b"good-bytes" * 20)
    artifact.write_bytes(b"good-bytes" * 19)  # tronqué APRÈS l'écriture du manifeste

    h = _system_admin(make_member, grant_permission)
    db_info = client.get("/api/v1/system/backups", headers=h).json()["database"]
    assert db_info["backups"][0]["valid"] is False
    assert db_info["last_backup_at"] is None


def test_legacy_dumps_stay_visible_and_labeled(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    """L'historique de l'ancienne base locale (etic-*.sql.gz) reste consultable, étiqueté
    comme tel — il n'entre pas dans la fraîcheur des bases ETIC Data une fois la bascule
    faite (au moins un artefact au nouveau format)."""
    db_dir = _backup_dirs(monkeypatch, tmp_path)
    legacy = db_dir / "etic-20260707-030000.sql.gz"
    legacy.write_bytes(_legacy_dump())
    week_ago = time.time() - 7 * 86400
    os.utime(legacy, (week_ago, week_ago))
    _write_artifact(db_dir / f"eticmembers_{NOW_TS}.dump", b"fresh" * 10)
    _write_artifact(db_dir / f"eticdocs_{NOW_TS}.dump", b"fresh-docs" * 10)
    _write_artifact(db_dir / f"globals_{NOW_TS}.sql", b"-- cluster dump\nCREATE ROLE x;\n")

    h = _system_admin(make_member, grant_permission)
    db_info = client.get("/api/v1/system/backups", headers=h).json()["database"]

    by_file = {b["filename"]: b for b in db_info["backups"]}
    old = by_file["etic-20260707-030000.sql.gz"]
    assert old["legacy"] is True
    assert old["database"] == "etic"
    assert old["valid"] is True  # toujours restaurable (période de rollback)
    # Le dump historique, vieux d'une semaine, ne tire pas l'agrégat au rouge : la
    # fraîcheur se joue sur les bases de l'instance, toutes à jour.
    assert db_info["overdue"] is False
    # Et il n'existe pas d'entrée « etic » dans la vue par base (seules les bases
    # supervisées y figurent).
    assert {d["name"] for d in db_info["databases"]} == {"eticmembers", "eticdocs", "globals"}


def test_before_the_switch_a_legacy_volume_keeps_the_old_semantics(
    client, make_member, grant_permission, monkeypatch, tmp_path
):
    """Volume 100 % historique (déploiement pas encore passé par un cycle ETIC Data) :
    l'agrégat retombe sur l'ancien calcul — un dump frais = à jour, pas de fausse alarme."""
    db_dir = _backup_dirs(monkeypatch, tmp_path)
    (db_dir / "etic-20260830-020000.sql.gz").write_bytes(_legacy_dump())

    h = _system_admin(make_member, grant_permission)
    db_info = client.get("/api/v1/system/backups", headers=h).json()["database"]
    assert db_info["overdue"] is False
    # Les bases ETIC Data sont « jamais sauvegardées » (None), sans alarme : le premier
    # cycle du service les couvrira dans les minutes qui suivent le déploiement.
    assert all(d["overdue"] is None for d in db_info["databases"])


def test_cli_records_one_run_per_database(client, make_member, grant_permission):
    """Le chemin qu'emprunte scripts/backup.sh : `schedule record database <status>
    --database <base> --size … --duration …` — une ligne backup_runs PAR base."""
    from app.maintenance import schedule

    h = _system_admin(make_member, grant_permission)

    schedule.main(
        [
            "record",
            "database",
            "success",
            "Dump vérifié (pg_restore --list).",
            "--database",
            "eticmembers",
            "--size",
            "12345",
            "--duration",
            "3.5",
        ]
    )
    schedule.main(
        [
            "record",
            "database",
            "failed",
            "pg_dump a échoué pour la base eticdocs.",
            "--database",
            "eticdocs",
            "--duration",
            "1.0",
        ]
    )

    # Les lignes PAR base n'alimentent pas le « dernier run » du bouton : celui-ci ne
    # reflète que le bilan AGRÉGÉ du cycle (sinon un « globals : ok » écrit en dernier
    # masquerait l'échec d'une autre base). Ici, aucun agrégé n'a encore été écrit.
    assert client.get("/api/v1/system/backups", headers=h).json()["database"]["last_run"] is None
    # Le bilan agrégé du cycle (ce que scripts/backup.sh écrit en dernier) : c'est LUI que
    # le bouton reflète.
    schedule.main(["record", "database", "failed", "eticmembers: ok; eticdocs: ÉCHEC"])
    last_run = client.get("/api/v1/system/backups", headers=h).json()["database"]["last_run"]
    assert last_run["database_name"] is None
    assert last_run["status"] == "failed"
    assert "eticdocs" in last_run["message"]

    from app.core.db import SessionLocal
    from app.models import BackupRun

    session = SessionLocal()
    runs = {r.database_name: r for r in session.query(BackupRun).all()}
    session.close()
    ok = runs["eticmembers"]
    assert ok.status == "success"
    assert ok.size_bytes == 12345
    assert ok.finished_at is not None and ok.started_at is not None
    assert abs((ok.finished_at - ok.started_at).total_seconds() - 3.5) < 0.5

    # L'échec d'eticdocs a produit son incident critique, qui NOMME la base.
    events = client.get(
        "/api/v1/system/events", headers=h, params={"source": "backup", "resolved": "false"}
    ).json()["items"]
    assert any("eticdocs" in e["message"] for e in events), events
    # Le succès d'eticmembers, lui, n'en a produit aucun.
    assert not any("eticmembers" in e["message"] for e in events), events
