"""Copie hors site des sauvegardes (bucket S3 chiffré).

Le bucket est simulé en mémoire (``FakeS3``) : ces tests couvrent le contrat, pas boto3 —
chiffrement authentifié par blocs, envoi idempotent et rattrapant, manifeste déposé en
dernier, élagage conditionné à un cycle sans échec, retour vérifié (``pull``), et ce que
la page « Gestion serveur » et le chien de garde en déduisent.
"""

from __future__ import annotations

import hashlib
import io
import os
import shutil
import subprocess
import time
from datetime import UTC, datetime
from pathlib import Path

import pytest

from app.core.backup_crypto import (
    CHUNK_SIZE,
    HEADER_LEN,
    TAG_LEN,
    BackupCryptoError,
    decrypt_file,
    encrypt_file,
    encrypted_size,
    parse_key,
)
from tests.conftest import auth_headers

KEY_HEX = "a" * 64
TS = "20260830-030000"
OLDER = "20260823-030000"
OLDEST = "20260816-030000"


# --- Bucket simulé --------------------------------------------------------------------


class FakeS3:
    """Le sous-ensemble de l'API boto3 qu'utilisent services/offsite et maintenance/offsite."""

    def __init__(self) -> None:
        self.store: dict[str, tuple[bytes, datetime]] = {}
        self.fail_uploads_matching: str | None = None
        self.calls: list[str] = []

    def upload_file(self, Filename, Bucket, Key, ExtraArgs=None):  # noqa: N803
        self.calls.append(f"upload {Key}")
        if self.fail_uploads_matching and self.fail_uploads_matching in Key:
            raise RuntimeError("connexion perdue pendant l'envoi")
        self.store[Key] = (Path(Filename).read_bytes(), datetime.now(UTC))

    def put_object(self, Bucket, Key, Body, ContentType=None):  # noqa: N803
        self.calls.append(f"put {Key}")
        self.store[Key] = (Body if isinstance(Body, bytes) else Body.read(), datetime.now(UTC))

    def head_object(self, Bucket, Key):  # noqa: N803
        return {"ContentLength": len(self.store[Key][0])}

    def get_object(self, Bucket, Key):  # noqa: N803
        return {"Body": io.BytesIO(self.store[Key][0])}

    def download_file(self, Bucket, Key, Filename):  # noqa: N803
        Path(Filename).write_bytes(self.store[Key][0])

    def delete_object(self, Bucket, Key):  # noqa: N803
        self.calls.append(f"delete {Key}")
        self.store.pop(Key, None)

    def get_paginator(self, name):
        assert name == "list_objects_v2"
        store = self.store

        class _Paginator:
            def paginate(self, Bucket, Prefix=""):  # noqa: N803
                yield {
                    "Contents": [
                        {"Key": k, "Size": len(v[0]), "LastModified": v[1]}
                        for k, v in store.items()
                        if k.startswith(Prefix)
                    ]
                }

        return _Paginator()


class BrokenS3(FakeS3):
    def get_paginator(self, name):
        raise ConnectionError("endpoint injoignable")


# --- Fixtures --------------------------------------------------------------------------


def _write_db_artifact(db_dir: Path, name: str, payload: bytes, *, manifest: bool = True) -> Path:
    path = db_dir / name
    path.write_bytes(payload)
    if manifest:
        path.with_name(name + ".manifest").write_text(
            f"kind=database\ndatabase=x\ntaken_at_utc={TS}\nfile={name}\n"
            f"size_bytes={len(payload)}\nsha256={hashlib.sha256(payload).hexdigest()}\n"
            "verified=pg_restore_list\n"
        )
    return path


def _content_sha256_shell(snapshot: Path) -> str:
    """L'empreinte EXACTE que scripts/media_backup.sh écrit dans le manifeste."""
    out = subprocess.run(
        ["bash", "-c", "find . -type f -print0 | sort -z | xargs -0 -r sha256sum | sha256sum"],
        cwd=snapshot,
        capture_output=True,
        text=True,
        check=True,
    )
    return out.stdout.split()[0]


def _write_snapshot(media_dir: Path, ts: str, files: dict[str, bytes]) -> Path:
    snap = media_dir / "snapshots" / ts
    for rel, blob in files.items():
        (snap / rel).parent.mkdir(parents=True, exist_ok=True)
        (snap / rel).write_bytes(blob)
    snap.mkdir(exist_ok=True)
    (media_dir / "snapshots" / f"{ts}.manifest").write_text(
        f"kind=media_snapshot\ntaken_at_utc={ts}\nsnapshot={ts}\nmedia_root=/x\n"
        f"file_count={len(files)}\ncontent_sha256={_content_sha256_shell(snap)}\n"
    )
    return snap


@pytest.fixture()
def s3(monkeypatch, tmp_path):
    """Copie hors site configurée sur un bucket en mémoire ; volumes locaux vides."""
    from app.core.config import settings
    from app.services import offsite
    from app.services import system as system_service

    fake = FakeS3()
    db_dir = tmp_path / "db"
    media_dir = tmp_path / "media"
    db_dir.mkdir()
    (media_dir / "snapshots").mkdir(parents=True)
    monkeypatch.setattr(settings, "DB_BACKUPS_DIR", str(db_dir))
    monkeypatch.setattr(settings, "MEDIA_BACKUPS_DIR", str(media_dir))
    monkeypatch.setattr(settings, "BACKUP_S3_ENDPOINT_URL", "https://s3.example.test/")
    monkeypatch.setattr(settings, "BACKUP_S3_BUCKET", "etic-data-backups")
    monkeypatch.setattr(settings, "BACKUP_S3_REGION", "sbg")
    monkeypatch.setattr(settings, "BACKUP_S3_ACCESS_KEY_ID", "AKIA-test")
    monkeypatch.setattr(settings, "BACKUP_S3_SECRET_ACCESS_KEY", "secret-test")
    monkeypatch.setattr(settings, "BACKUP_S3_PREFIX", "")
    monkeypatch.setattr(settings, "BACKUP_S3_ENCRYPTION_KEY", KEY_HEX)
    monkeypatch.setattr(offsite, "client", lambda: fake)
    monkeypatch.setenv("BACKUP_S3_STAGING_DIR", str(tmp_path / "staging"))
    monkeypatch.setattr(system_service, "_last_health_check", 0.0)
    system_service._dump_validity_cache.clear()
    offsite.invalidate_cache()
    fake.db_dir = db_dir  # type: ignore[attr-defined]
    fake.media_dir = media_dir  # type: ignore[attr-defined]
    yield fake
    offsite.invalidate_cache()


def _system_admin(make_member, grant_permission):
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    return auth_headers(m.google_sub, m.email)


# --- Chiffrement ------------------------------------------------------------------------


@pytest.mark.parametrize(
    "size", [0, 1, CHUNK_SIZE - 1, CHUNK_SIZE, CHUNK_SIZE + 1, 3 * CHUNK_SIZE + 7]
)
def test_encrypt_decrypt_roundtrip_and_deterministic_size(tmp_path, size):
    key = parse_key(KEY_HEX)
    plain = tmp_path / "plain"
    plain.write_bytes(os.urandom(size))
    enc = tmp_path / "enc"
    assert encrypt_file(plain, enc, key) == enc.stat().st_size == encrypted_size(size)
    out = tmp_path / "out"
    assert decrypt_file(enc, out, key) == size
    assert out.read_bytes() == plain.read_bytes()


def test_tampered_or_truncated_ciphertext_is_refused_and_leaves_nothing(tmp_path):
    """Retirer les derniers blocs d'un fichier chiffré ne doit PAS donner un clair « valide »
    plus court : c'est le dump tronqué qui passe pour bon, le piège de toute la chaîne."""
    key = parse_key(KEY_HEX)
    plain = tmp_path / "plain"
    plain.write_bytes(os.urandom(2 * CHUNK_SIZE + 100))
    enc = tmp_path / "enc"
    encrypt_file(plain, enc, key)
    data = enc.read_bytes()

    truncated = tmp_path / "trunc"
    truncated.write_bytes(data[: HEADER_LEN + CHUNK_SIZE + TAG_LEN])  # un bloc entier, propre
    with pytest.raises(BackupCryptoError):
        decrypt_file(truncated, tmp_path / "out1", key)
    assert not (tmp_path / "out1").exists()

    flipped = bytearray(data)
    flipped[HEADER_LEN + 10] ^= 0x01
    (tmp_path / "flipped").write_bytes(flipped)
    with pytest.raises(BackupCryptoError):
        decrypt_file(tmp_path / "flipped", tmp_path / "out2", key)
    assert not (tmp_path / "out2").exists()

    with pytest.raises(BackupCryptoError):
        decrypt_file(enc, tmp_path / "out3", parse_key("b" * 64))
    assert not (tmp_path / "out3").exists()

    (tmp_path / "clear").write_bytes(b"pas chiffre du tout")
    with pytest.raises(BackupCryptoError):
        decrypt_file(tmp_path / "clear", tmp_path / "out4", key)


def test_key_must_be_32_hex_bytes():
    with pytest.raises(BackupCryptoError):
        parse_key("zz")
    with pytest.raises(BackupCryptoError):
        parse_key("ab" * 16)
    assert len(parse_key(KEY_HEX)) == 32


# --- Configuration ------------------------------------------------------------------------


def test_bucket_without_encryption_key_is_a_configuration_problem(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "BACKUP_S3_BUCKET", "")
    assert settings.offsite_backup_problem() is None  # désactivée : rien à redire

    monkeypatch.setattr(settings, "BACKUP_S3_BUCKET", "b")
    monkeypatch.setattr(settings, "BACKUP_S3_ENDPOINT_URL", "https://x")
    monkeypatch.setattr(settings, "BACKUP_S3_ACCESS_KEY_ID", "k")
    monkeypatch.setattr(settings, "BACKUP_S3_SECRET_ACCESS_KEY", "s")
    monkeypatch.setattr(settings, "BACKUP_S3_ENCRYPTION_KEY", "")
    assert "ENCRYPTION_KEY" in (settings.offsite_backup_problem() or "")
    monkeypatch.setattr(settings, "BACKUP_S3_ENCRYPTION_KEY", "change-me")
    assert "placeholder" in (settings.offsite_backup_problem() or "")
    monkeypatch.setattr(settings, "BACKUP_S3_ENCRYPTION_KEY", "abc")
    assert "64 caractères" in (settings.offsite_backup_problem() or "")
    monkeypatch.setattr(settings, "BACKUP_S3_ENCRYPTION_KEY", KEY_HEX)
    assert settings.offsite_backup_problem() is None
    monkeypatch.setattr(settings, "BACKUP_S3_SECRET_ACCESS_KEY", "")
    assert "BACKUP_S3_SECRET_ACCESS_KEY" in (settings.offsite_backup_problem() or "")


def test_cli_exits_3_when_offsite_is_disabled(monkeypatch):
    from app.core.config import settings
    from app.maintenance import offsite as cli

    monkeypatch.setattr(settings, "BACKUP_S3_BUCKET", "")
    with pytest.raises(SystemExit) as exc:
        cli.main(["sync", "database"])
    assert exc.value.code == cli.EXIT_DISABLED


def test_cli_refuses_to_send_anything_without_a_valid_key(s3, monkeypatch, capsys):
    """Rien ne part JAMAIS en clair : bucket configuré mais clé absente = échec franc."""
    from app.core.config import settings
    from app.maintenance import offsite as cli

    _write_db_artifact(s3.db_dir, f"eticmembers_{TS}.dump", b"PGDMP" * 100)
    monkeypatch.setattr(settings, "BACKUP_S3_ENCRYPTION_KEY", "")
    assert cli.main(["sync", "database"]) == cli.EXIT_FAILED
    assert s3.store == {}
    assert "ENCRYPTION_KEY" in capsys.readouterr().out


# --- Envoi des dumps -------------------------------------------------------------------------


def test_sync_database_uploads_verified_artifacts_encrypted_with_manifest_last(s3):
    from app.maintenance import offsite as cli
    from app.services import offsite

    good = _write_db_artifact(s3.db_dir, f"eticmembers_{TS}.dump", b"PGDMP-members" * 1000)
    _write_db_artifact(s3.db_dir, f"globals_{TS}.sql", b"-- cluster dump\nCREATE ROLE x;\n")
    _write_db_artifact(
        s3.db_dir, f"eticdocs_{TS}.dump", b"PGDMP-docs", manifest=False
    )  # jamais vérifié
    (s3.db_dir / "notes.txt").write_bytes(b"etranger")  # hors convention : jamais copié

    result = cli.sync_database()
    assert result.ok and sorted(result.uploaded) == [f"eticmembers_{TS}.dump", f"globals_{TS}.sql"]

    obj, man = offsite.db_object_names(good.name)
    assert set(s3.store) == {
        obj,
        man,
        f"globals/globals_{TS}.sql.enc",
        f"globals/globals_{TS}.sql.manifest",
    }
    # L'objet est bien chiffré (pas le clair), de la taille déterministe attendue…
    blob = s3.store[obj][0]
    assert b"PGDMP-members" not in blob and blob.startswith(b"ETICBKP1")
    assert len(blob) == encrypted_size(good.stat().st_size)
    # … et le manifeste, déposé APRÈS l'objet, porte l'empreinte du clair ET du chiffré.
    assert s3.calls.index(f"upload {obj}") < s3.calls.index(f"put {man}")
    manifest = s3.store[man][0].decode()
    assert f"sha256={hashlib.sha256(good.read_bytes()).hexdigest()}" in manifest
    assert f"encrypted_sha256={hashlib.sha256(blob).hexdigest()}" in manifest
    assert "encryption=ETICBKP1-aes256gcm" in manifest
    # Le staging est nettoyé.
    assert not any((Path(os.environ["BACKUP_S3_STAGING_DIR"])).glob("*"))

    # Idempotent : un second passage n'envoie rien.
    again = cli.sync_database()
    assert again.uploaded == [] and again.skipped == 2 and again.ok


def test_sync_database_retries_incomplete_copies_and_never_prunes_after_a_failure(s3, monkeypatch):
    from app.maintenance import offsite as cli

    monkeypatch.setattr(cli, "_retention", lambda key: 1)
    for ts in (OLDEST, OLDER, TS):
        _write_db_artifact(s3.db_dir, f"eticmembers_{ts}.dump", f"PGDMP-{ts}".encode() * 10)

    # Premier passage : l'envoi du plus récent échoue → pas d'élagage, les deux autres sont là.
    s3.fail_uploads_matching = TS
    result = cli.sync_database()
    assert not result.ok and len(result.failed) == 1 and TS in result.failed[0]
    assert result.pruned == []
    assert f"eticmembers/eticmembers_{OLDEST}.dump.enc" in s3.store
    assert f"eticmembers/eticmembers_{TS}.dump.enc" not in s3.store
    assert cli.main(["sync", "database"]) == cli.EXIT_FAILED

    # Réseau revenu : le manquant part, PUIS l'élagage ramène le bucket à la rétention (1).
    s3.fail_uploads_matching = None
    result = cli.sync_database()
    assert result.ok and result.uploaded == [f"eticmembers_{TS}.dump"]
    kept = {k for k in s3.store if k.endswith(".enc")}
    assert kept == {f"eticmembers/eticmembers_{TS}.dump.enc"}
    assert sorted(result.pruned) == sorted(
        [
            f"eticmembers/eticmembers_{OLDEST}.dump.enc",
            f"eticmembers/eticmembers_{OLDEST}.dump.manifest",
            f"eticmembers/eticmembers_{OLDER}.dump.enc",
            f"eticmembers/eticmembers_{OLDER}.dump.manifest",
        ]
    )


def test_sync_database_replaces_a_copy_of_the_wrong_size(s3):
    """Un objet présent mais tronqué (envoi coupé, manifeste jamais déposé) est renvoyé."""
    from app.maintenance import offsite as cli

    art = _write_db_artifact(s3.db_dir, f"eticmembers_{TS}.dump", b"PGDMP" * 500)
    s3.store[f"eticmembers/{art.name}.enc"] = (b"tronque", datetime.now(UTC))
    result = cli.sync_database()
    assert result.uploaded == [art.name]
    assert len(s3.store[f"eticmembers/{art.name}.enc"][0]) == encrypted_size(art.stat().st_size)


# --- Retour (pull) ----------------------------------------------------------------------------


def test_pull_database_artifact_restores_verified_clear_file(s3, tmp_path):
    from app.maintenance import offsite as cli

    payload = os.urandom(CHUNK_SIZE + 123)
    art = _write_db_artifact(s3.db_dir, f"eticmembers_{TS}.dump", payload)
    assert cli.sync_database().ok
    manifest_text = Path(f"{art}.manifest").read_text()

    dest = tmp_path / "restored"
    out = cli.pull(f"eticmembers/{art.name}", dest)
    assert out == dest / art.name and out.read_bytes() == payload
    restored_manifest = (dest / f"{art.name}.manifest").read_text()
    assert restored_manifest.startswith(manifest_text.rstrip("\n"))
    # Le manifeste ramené est accepté tel quel par la vérification locale (services/system).
    from app.services import system as system_service

    assert system_service._verify_manifest(out)

    with pytest.raises(cli.OffsiteError):  # existe déjà, sans --force
        cli.pull(art.name, dest)  # le nom seul suffit : le dossier est celui de la base
    with pytest.raises(cli.OffsiteError):  # dossier ≠ base du fichier : refus
        cli.pull(f"eticdocs/{art.name}", tmp_path / "wrong")

    # Objet altéré dans le bucket : refus, et rien sur le disque.
    key = f"eticmembers/{art.name}.enc"
    blob = bytearray(s3.store[key][0])
    blob[-1] ^= 0xFF
    s3.store[key] = (bytes(blob), datetime.now(UTC))
    with pytest.raises(cli.OffsiteError):
        cli.pull(art.name, tmp_path / "again")
    assert not (tmp_path / "again" / art.name).exists()


@pytest.mark.skipif(shutil.which("bash") is None, reason="bash requis")
def test_sync_media_then_pull_snapshot_roundtrip(s3, tmp_path):
    from app.maintenance import offsite as cli
    from app.services import offsite

    files = {
        "photos/a.bin": os.urandom(3000),
        "photos/b.bin": os.urandom(10),
        "membership_forms/c.pdf": b"%PDF-1.4 fake",
    }
    _write_snapshot(s3.media_dir, TS, files)
    (s3.media_dir / "snapshots" / OLDER).mkdir()  # sans manifeste : ignoré

    result = cli.sync_media()
    assert result.ok and result.uploaded == [TS]
    obj, man = offsite.media_object_names(TS)
    assert set(s3.store) == {obj, man}
    assert s3.store[obj][0].startswith(b"ETICBKP1")
    assert cli.sync_media().skipped == 1

    dest = tmp_path / "snapshots"
    out = cli.pull(f"media/{TS}", dest)
    assert out == dest / TS
    for rel, blob in files.items():
        assert (out / rel).read_bytes() == blob
    assert "content_sha256=" in (dest / f"{TS}.manifest").read_text()
    assert not (dest / f".{TS}.partial").exists()


def test_content_sha256_matches_the_shell_pipeline(tmp_path):
    """L'empreinte recalculée à la restauration doit être celle de scripts/media_backup.sh."""
    if shutil.which("bash") is None:
        pytest.skip("bash requis")
    from app.maintenance import offsite as cli

    snap = tmp_path / "snap"
    (snap / "photos").mkdir(parents=True)
    (snap / "photos" / "z.bin").write_bytes(b"zz")
    (snap / "photos" / "a.bin").write_bytes(b"aa")
    (snap / "membership_forms").mkdir()
    (snap / "membership_forms" / "m.pdf").write_bytes(b"pdf")
    assert cli._content_sha256(snap) == _content_sha256_shell(snap)
    empty = tmp_path / "empty"
    empty.mkdir()
    assert cli._content_sha256(empty) == _content_sha256_shell(empty)


# --- Ce que la page et le chien de garde en font ------------------------------------------


def test_overview_reports_offsite_in_sync_after_a_sync(s3, client, make_member, grant_permission):
    from app.maintenance import offsite as cli

    _write_db_artifact(s3.db_dir, f"eticmembers_{TS}.dump", b"PGDMP" * 100)
    _write_db_artifact(s3.db_dir, f"eticdocs_{TS}.dump", b"PGDMP-d" * 100)
    _write_db_artifact(s3.db_dir, f"globals_{TS}.sql", b"-- cluster dump\nCREATE ROLE x;\n")
    assert cli.sync_database().ok

    h = _system_admin(make_member, grant_permission)
    body = client.get("/api/v1/system/backups", headers=h).json()
    off = body["offsite"]
    assert off["enabled"] and off["reachable"] and off["problem"] is None and off["encrypted"]
    assert off["bucket"] == "etic-data-backups" and off["object_count"] == 3
    assert off["overdue"] is False
    by_name = {t["name"]: t for t in off["targets"]}
    assert set(by_name) == {"eticmembers", "eticdocs", "globals", "media"}
    for name in ("eticmembers", "eticdocs", "globals"):
        assert by_name[name]["in_sync"] is True and by_name[name]["overdue"] is False
        assert by_name[name]["count"] == 1
    assert (
        by_name["media"]["in_sync"] is None and by_name["media"]["overdue"] is None
    )  # rien à copier
    assert off["bucket_only"] == []  # tout ce qui est dans le bucket est aussi sur le volume
    # Chaque artefact local porte son statut hors site, et chaque base sa synthèse.
    db_info = body["database"]
    assert {b["offsite"] for b in db_info["backups"]} == {"copied"}
    for status in db_info["databases"]:
        assert status["offsite_in_sync"] is True and status["offsite_count"] == 1
    assert body["media"]["offsite_in_sync"] is None and body["media"]["offsite_count"] == 0

    metrics = client.get("/api/v1/system/metrics", headers=h).json()["backups"]
    assert metrics["offsite_enabled"] is True and metrics["offsite_backup_overdue"] is False
    assert metrics["last_offsite_upload_at"] is not None


def test_a_verified_artifact_still_missing_offsite_after_the_grace_is_an_incident(
    s3, client, make_member, grant_permission
):
    from app.maintenance import offsite as cli
    from app.services import system as system_service

    old = _write_db_artifact(s3.db_dir, f"eticmembers_{OLDER}.dump", b"PGDMP" * 100)
    assert cli.sync_database().ok

    # Un dump plus récent, vérifié, dont l'envoi n'a pas eu lieu — depuis 3 h.
    fresh = _write_db_artifact(s3.db_dir, f"eticmembers_{TS}.dump", b"PGDMP-new" * 100)
    stale = time.time() - 3 * 3600
    os.utime(fresh, (stale, stale))
    os.utime(old, (stale - 10, stale - 10))
    system_service._dump_validity_cache.clear()
    from app.services import offsite

    offsite.invalidate_cache()

    h = _system_admin(make_member, grant_permission)
    body = client.get("/api/v1/system/backups", headers=h).json()
    off = body["offsite"]
    members = next(t for t in off["targets"] if t["name"] == "eticmembers")
    assert members["in_sync"] is False and members["overdue"] is True
    assert members["local_newest"] == fresh.name
    assert off["overdue"] is True
    by_file = {b["filename"]: b["offsite"] for b in body["database"]["backups"]}
    assert by_file == {fresh.name: "absent", old.name: "copied"}
    row = next(d for d in body["database"]["databases"] if d["name"] == "eticmembers")
    assert row["offsite_in_sync"] is False and row["offsite_overdue"] is True

    events = client.get("/api/v1/system/events", params={"resolved": "false"}, headers=h).json()[
        "items"
    ]
    assert any(e["message"] == "Copie hors site en retard (eticmembers)" for e in events), events

    # Un artefact récent pas encore copié n'est PAS un retard : l'envoi est en cours.
    now = time.time()
    os.utime(fresh, (now, now))
    system_service._dump_validity_cache.clear()
    offsite.invalidate_cache()
    off = client.get("/api/v1/system/backups", headers=h).json()["offsite"]
    members = next(t for t in off["targets"] if t["name"] == "eticmembers")
    assert members["in_sync"] is False and members["overdue"] is False


def test_unreachable_bucket_degrades_the_page_and_raises_an_incident(
    s3, monkeypatch, client, make_member, grant_permission
):
    from app.services import offsite

    monkeypatch.setattr(offsite, "client", lambda: BrokenS3())
    offsite.invalidate_cache()
    h = _system_admin(make_member, grant_permission)
    off = client.get("/api/v1/system/backups", headers=h).json()["offsite"]
    assert off["enabled"] and off["reachable"] is False
    assert "ConnectionError" in off["error"] and off["overdue"] is None
    events = client.get("/api/v1/system/events", params={"resolved": "false"}, headers=h).json()[
        "items"
    ]
    assert any(e["message"] == "Stockage hors site injoignable" for e in events), events


def test_misconfigured_offsite_is_an_incident_not_a_silent_skip(
    s3, monkeypatch, client, make_member, grant_permission
):
    from app.core.config import settings

    monkeypatch.setattr(settings, "BACKUP_S3_ENCRYPTION_KEY", "")
    h = _system_admin(make_member, grant_permission)
    off = client.get("/api/v1/system/backups", headers=h).json()["offsite"]
    assert off["enabled"] and off["reachable"] is False and "ENCRYPTION_KEY" in off["problem"]
    events = client.get("/api/v1/system/events", params={"resolved": "false"}, headers=h).json()[
        "items"
    ]
    assert any(e["message"].startswith("Copie hors site inopérante") for e in events), events


def test_disabled_offsite_is_reported_as_such_without_noise(
    client, make_member, grant_permission, monkeypatch
):
    from app.core.config import settings

    monkeypatch.setattr(settings, "BACKUP_S3_BUCKET", "")
    h = _system_admin(make_member, grant_permission)
    off = client.get("/api/v1/system/backups", headers=h).json()["offsite"]
    assert off["enabled"] is False and off["overdue"] is None and off["targets"] == []
    events = client.get("/api/v1/system/events", params={"resolved": "false"}, headers=h).json()[
        "items"
    ]
    assert not any("hors site" in e["message"] for e in events)
    metrics = client.get("/api/v1/system/metrics", headers=h).json()["backups"]
    assert metrics["offsite_enabled"] is False and metrics["offsite_backup_overdue"] is None


def test_bucket_layout_is_one_folder_per_database():
    """Chaque base a son dossier, nommé comme elle ; un objet rangé ailleurs est étranger."""
    from app.services import offsite

    assert offsite.db_object_names("eticmembers_20260830-030000.dump") == (
        "eticmembers/eticmembers_20260830-030000.dump.enc",
        "eticmembers/eticmembers_20260830-030000.dump.manifest",
    )
    assert offsite.db_object_names("globals_20260830-030000.sql")[0].startswith("globals/")
    assert offsite.describe("eticdocs/eticdocs_20260830-030000.dump.enc")["target"] == "eticdocs"
    assert offsite.describe("media/20260830-030000.tar.gz.enc")["target"] == "media"
    assert offsite.describe("db/eticmembers_20260830-030000.dump.enc") is None  # ancien rangement
    assert offsite.describe("eticdocs/eticmembers_20260830-030000.dump.enc") is None
    assert offsite.describe("_probe/x") is None
    with pytest.raises(ValueError):
        offsite.db_object_names("notes.txt")


def test_bucket_only_lists_what_the_volume_no_longer_has(s3, client, make_member, grant_permission):
    """Un objet élagué localement mais encore dans le bucket n'est listé QUE là ; un objet
    présent des deux côtés n'apparaît qu'avec son fichier local (jamais deux fois)."""
    from app.maintenance import offsite as cli

    kept = _write_db_artifact(s3.db_dir, f"eticmembers_{TS}.dump", b"PGDMP" * 100)
    gone = _write_db_artifact(s3.db_dir, f"eticmembers_{OLDER}.dump", b"PGDMP-old" * 100)
    _write_snapshot(s3.media_dir, TS, {"photos/a.bin": b"x"})
    assert cli.sync_database().ok and cli.sync_media().ok
    gone.unlink()
    Path(f"{gone}.manifest").unlink()

    h = _system_admin(make_member, grant_permission)
    body = client.get("/api/v1/system/backups", headers=h).json()
    assert [o["key"] for o in body["offsite"]["bucket_only"]] == [f"eticmembers/{gone.name}.enc"]
    assert [b["filename"] for b in body["database"]["backups"]] == [kept.name]
    assert body["media"]["snapshots"][0]["offsite"] == "copied"
    assert body["media"]["offsite_count"] == 1 and body["media"]["offsite_in_sync"] is True


def test_check_probes_read_write_delete(s3, capsys):
    from app.maintenance import offsite as cli

    assert cli.main(["check"]) == cli.EXIT_OK
    out = capsys.readouterr().out
    assert out.startswith("OK") and "etic-data-backups" in out
    assert not any(k.startswith("_probe/") for k in s3.store)  # la sonde est effacée
