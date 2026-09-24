"""Sauvegardes « S3 seul » : le service backup, le bucket, la page « Gestion serveur », le
chien de garde et la restauration.

Le bucket est simulé en mémoire (``FakeS3``) et les binaires PostgreSQL sont substitués
(``_fake_pg``) : ces tests couvrent le CONTRAT, pas boto3 ni pg_dump — chiffrement
authentifié par blocs, manifeste déposé en dernier, un run par base, élagage par cible
seulement après succès, garde-fous média, retour vérifié (``pull``), appariement de la
restauration, et ce que la page et le chien de garde déduisent du contenu du bucket. Le
seul test qui exige un vrai PostgreSQL (``PGHOST``) rejoue l'aller-retour complet
dump → sinistre → restauration.
"""

from __future__ import annotations

import hashlib
import io
import os
import shutil
import subprocess
import tarfile
import time
from datetime import UTC, datetime, timedelta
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
from app.maintenance import backup, restore, schedule
from app.services import backup_storage as storage
from app.services import system as system_service
from tests.conftest import auth_headers

KEY_HEX = "a" * 64
TS = "20260830-030000"
OLDER = "20260823-030000"
OLDEST = "20260816-030000"
GLOBALS_SQL = b"--\n-- PostgreSQL database cluster dump\n--\n\nCREATE ROLE etic_backup;\n"


# --- Bucket simulé --------------------------------------------------------------------


class FakeS3:
    """Le sous-ensemble de l'API boto3 qu'utilisent backup_storage, backup et restore."""

    def __init__(self) -> None:
        self.store: dict[str, tuple[bytes, datetime]] = {}
        self.fail_uploads_matching: str | None = None
        self.calls: list[str] = []
        self.built = 0  # nombre de fois que ``storage.client()`` a été appelé

    def of(self, verb: str) -> list[str]:
        return [c for c in self.calls if c.startswith(f"{verb} ")]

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
        self.calls.append(f"get {Key}")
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

    # Raccourcis d'inspection.
    def encrypted(self) -> set[str]:
        return {k for k in self.store if k.endswith(".enc")}


class BrokenS3(FakeS3):
    def get_paginator(self, name):
        raise ConnectionError("endpoint injoignable")


# --- Fixtures --------------------------------------------------------------------------


@pytest.fixture()
def s3(monkeypatch, tmp_path):
    """Stockage configuré sur un bucket en mémoire ; MEDIA_ROOT jetable avec sa sentinelle."""
    from app.core.config import settings
    from app.services.files import MEDIA_SENTINEL

    fake = FakeS3()
    media_root = tmp_path / "media"
    media_root.mkdir()
    (media_root / MEDIA_SENTINEL).write_text("test\n")
    monkeypatch.setattr(settings, "MEDIA_ROOT", str(media_root))
    monkeypatch.setattr(settings, "BACKUP_WORK_DIR", str(tmp_path / "work"))
    monkeypatch.setattr(settings, "BACKUP_S3_ENDPOINT_URL", "https://s3.example.test/")
    monkeypatch.setattr(settings, "BACKUP_S3_BUCKET", "etic-data-backups")
    monkeypatch.setattr(settings, "BACKUP_S3_REGION", "sbg")
    monkeypatch.setattr(settings, "BACKUP_S3_ACCESS_KEY_ID", "AKIA-test")
    monkeypatch.setattr(settings, "BACKUP_S3_SECRET_ACCESS_KEY", "secret-test")
    monkeypatch.setattr(settings, "BACKUP_S3_PREFIX", "")
    monkeypatch.setattr(settings, "BACKUP_S3_ENCRYPTION_KEY", KEY_HEX)

    def _build_client():
        fake.built += 1
        return fake

    monkeypatch.setattr(storage, "client", _build_client)
    monkeypatch.setattr(system_service, "_last_health_check", None)
    storage.invalidate_cache()
    fake.media_root = media_root  # type: ignore[attr-defined]
    fake.tmp = tmp_path  # type: ignore[attr-defined]
    yield fake
    storage.invalidate_cache()


def _system_admin(make_member, grant_permission):
    grant_permission("membre", "eticmembers.system.manage")
    m = make_member(groups=["membre"])
    return auth_headers(m.google_sub, m.email)


def _storage(fake: FakeS3) -> backup._Storage:
    return backup._Storage(s3=fake, key=parse_key(KEY_HEX))


def seed_db(fake: FakeS3, name: str, payload: bytes = b"PGDMP" * 100, *, complete: bool = True):
    """Un artefact de base tel que le service l'envoie — par la VRAIE chaîne (chiffrement +
    manifeste). ``complete=False`` : l'envoi a été coupé avant le manifeste."""
    work = Path(fake.tmp) / "seed"  # type: ignore[attr-defined]
    work.mkdir(exist_ok=True)
    plain = work / name
    plain.write_bytes(payload)
    kind = "globals" if name.startswith("globals_") else "database"
    ts = name.rsplit("_", 1)[1].split(".")[0]
    manifest = backup._artifact_manifest(
        kind, storage.artifact_database(name), ts, plain, "pg_restore_list"
    )
    obj, man = storage.db_object_names(name)
    backup.push(_storage(fake), work, plain, manifest, obj, man)
    if not complete:
        fake.store.pop(man)
    plain.unlink()
    storage.invalidate_cache()
    return obj, man


def seed_media(fake: FakeS3, ts: str, files: dict[str, bytes], *, complete: bool = True):
    """Une archive média telle que le service l'envoie."""
    work = Path(fake.tmp) / f"seed-media-{ts}"  # type: ignore[attr-defined]
    src = work / "src"
    for rel, blob in files.items():
        (src / rel).parent.mkdir(parents=True, exist_ok=True)
        (src / rel).write_bytes(blob)
    src.mkdir(exist_ok=True)
    archive = work / f"{ts}.tar.gz"
    with tarfile.open(archive, "w:gz") as tar:
        tar.add(src, arcname=".")
    manifest = (
        f"kind=media_snapshot\ntaken_at_utc={ts}\nsnapshot={ts}\nmedia_root=/x\n"
        f"file_count={len(files)}\ncontent_sha256={storage.content_sha256(src)}\n"
    )
    obj, man = storage.media_object_names(ts)
    backup.push(_storage(fake), work, archive, manifest, obj, man)
    if not complete:
        fake.store.pop(man)
    shutil.rmtree(work, ignore_errors=True)
    storage.invalidate_cache()
    return obj, man


def _fake_pg(monkeypatch, payloads: dict[str, bytes], *, broken: set[str] = frozenset()):
    """Remplace pg_dump / pg_dumpall / pg_restore --list par des substituts déterministes.
    ``broken`` : bases dont le dump ne passe pas la vérification (dump tronqué)."""
    monkeypatch.setattr(backup, "discover_databases", lambda: list(payloads))
    monkeypatch.setattr(
        backup, "pg_dump", lambda database, out: out.write_bytes(payloads[database])
    )
    monkeypatch.setattr(backup, "pg_dumpall_globals", lambda out: out.write_bytes(GLOBALS_SQL))

    def verify(path: Path) -> None:
        if any(path.name.startswith(f"{b}_") for b in broken):
            raise backup.BackupError(f"{path.name} : pg_restore --list échoue (dump tronqué)")

    monkeypatch.setattr(backup, "verify_dump", verify)


def _runs() -> dict:
    from app.core.db import SessionLocal
    from app.models import BackupRun

    with SessionLocal() as session:
        rows = session.query(BackupRun).order_by(BackupRun.created_at).all()
        return {(r.target, r.database_name): (r.status, r.message, r.size_bytes) for r in rows}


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
    assert settings.backup_storage_problem() is None  # non configuré : rien à redire ici

    monkeypatch.setattr(settings, "BACKUP_S3_BUCKET", "b")
    monkeypatch.setattr(settings, "BACKUP_S3_ENDPOINT_URL", "https://x")
    monkeypatch.setattr(settings, "BACKUP_S3_ACCESS_KEY_ID", "k")
    monkeypatch.setattr(settings, "BACKUP_S3_SECRET_ACCESS_KEY", "s")
    monkeypatch.setattr(settings, "BACKUP_S3_ENCRYPTION_KEY", "")
    assert "ENCRYPTION_KEY" in (settings.backup_storage_problem() or "")
    monkeypatch.setattr(settings, "BACKUP_S3_ENCRYPTION_KEY", "change-me")
    assert "placeholder" in (settings.backup_storage_problem() or "")
    monkeypatch.setattr(settings, "BACKUP_S3_ENCRYPTION_KEY", "abc")
    assert "64 caractères" in (settings.backup_storage_problem() or "")
    monkeypatch.setattr(settings, "BACKUP_S3_ENCRYPTION_KEY", KEY_HEX)
    assert settings.backup_storage_problem() is None
    monkeypatch.setattr(settings, "BACKUP_S3_SECRET_ACCESS_KEY", "")
    assert "BACKUP_S3_SECRET_ACCESS_KEY" in (settings.backup_storage_problem() or "")


def test_a_cycle_without_storage_fails_loudly_and_sends_nothing(s3, monkeypatch):
    """Plus de volume local : sans bucket (ou sans clé), il n'y a AUCUNE sauvegarde — et
    le cycle le dit (run en échec + incident), au lieu de « réussir » sans rien écrire."""
    from app.core.config import settings

    _fake_pg(monkeypatch, {"eticmembers": b"PGDMP" * 10})
    monkeypatch.setattr(settings, "BACKUP_S3_ENCRYPTION_KEY", "")
    assert backup.run_database_cycle() is False
    assert s3.store == {}
    status, message, _ = _runs()[("database", None)]
    assert status == "failed" and "ENCRYPTION_KEY" in message

    monkeypatch.setattr(settings, "BACKUP_S3_BUCKET", "")
    assert backup.run_media_cycle() is False
    assert "BACKUP_S3_BUCKET" in _runs()[("media", None)][1]
    assert backup.main(["list"]) == backup.EXIT_UNCONFIGURED


# --- Cycle « database » ----------------------------------------------------------------------


def test_database_cycle_dumps_verifies_encrypts_and_records_one_run_per_base(s3, monkeypatch):
    _fake_pg(monkeypatch, {"eticmembers": b"PGDMP-members" * 1000, "eticdocs": b"PGDMP-docs" * 10})

    assert backup.run_database_cycle() is True

    cat = storage.catalogue(force=True)
    assert {a.target for a in cat.artifacts} == {"eticmembers", "eticdocs", "globals"}
    assert all(a.complete for a in cat.artifacts)
    members = cat.newest_complete("eticmembers")
    blob = s3.store[members.key][0]
    # L'objet est bien chiffré (pas le clair), de la taille déterministe attendue…
    assert b"PGDMP-members" not in blob and blob.startswith(b"ETICBKP1")
    assert len(blob) == encrypted_size(len(b"PGDMP-members" * 1000))
    # … le manifeste, déposé APRÈS l'objet, porte l'empreinte du clair ET du chiffré…
    assert s3.calls.index(f"upload {members.key}") < s3.calls.index(f"put {members.manifest_key}")
    manifest = s3.store[members.manifest_key][0].decode()
    assert f"sha256={hashlib.sha256(b'PGDMP-members' * 1000).hexdigest()}" in manifest
    assert f"encrypted_sha256={hashlib.sha256(blob).hexdigest()}" in manifest
    assert "verified=pg_restore_list" in manifest
    # … et les globals ont été vérifiés par leur en-tête.
    assert (
        "verified=pg_dumpall_header"
        in s3.store[cat.newest_complete("globals").manifest_key][0].decode()
    )

    # Une ligne backup_runs PAR base (taille en clair), plus le bilan agrégé — succès.
    runs = _runs()
    assert runs[("database", "eticmembers")][0] == "success"
    assert runs[("database", "eticmembers")][2] == len(b"PGDMP-members" * 1000)
    assert runs[("database", "eticdocs")][0] == "success"
    assert runs[("database", "globals")][0] == "success"
    status, message, _ = runs[("database", None)]
    assert status == "success" and "eticmembers: ok" in message and "globals: ok" in message
    # Rien ne subsiste sur l'hôte.
    assert not list(Path(s3.tmp / "work").rglob("*"))


def test_a_failed_base_does_not_hide_the_others_and_prunes_nothing(
    s3, monkeypatch, client, make_member, grant_permission
):
    """eticdocs tronqué : SON run échoue et l'incident la nomme ; eticmembers et les globals
    passent ; le bilan du cycle est un échec ; les anciennes copies d'eticdocs restent."""
    seed_db(s3, f"eticdocs_{OLDER}.dump", b"old-docs" * 10)
    monkeypatch.setattr(backup, "_retention", lambda key: 1)
    _fake_pg(
        monkeypatch, {"eticmembers": b"PGDMP" * 10, "eticdocs": b"tronque"}, broken={"eticdocs"}
    )

    assert backup.run_database_cycle() is False

    runs = _runs()
    assert runs[("database", "eticmembers")][0] == "success"
    assert runs[("database", "eticdocs")][0] == "failed"
    assert "tronqué" in runs[("database", "eticdocs")][1]
    status, message, _ = runs[("database", None)]
    assert status == "failed" and "eticdocs: ÉCHEC" in message and "eticmembers: ok" in message
    # L'ancienne copie d'eticdocs est toujours là : on n'élague jamais après un échec.
    assert f"eticdocs/eticdocs_{OLDER}.dump.enc" in s3.store
    assert not any(k.startswith("eticdocs/eticdocs_2") and OLDER not in k for k in s3.store)

    h = _system_admin(make_member, grant_permission)
    events = client.get(
        "/api/v1/system/events", headers=h, params={"source": "backup", "resolved": "false"}
    ).json()["items"]
    assert any("eticdocs" in e["message"] for e in events), events
    assert not any("eticmembers" in e["message"] for e in events), events


def test_retention_is_applied_per_target_and_clears_interrupted_uploads(s3, monkeypatch):
    for ts in (OLDEST, OLDER):
        seed_db(s3, f"eticmembers_{ts}.dump", f"PGDMP-{ts}".encode() * 10)
    seed_db(s3, f"eticmembers_{TS}.dump", b"coupe", complete=False)  # envoi interrompu
    seed_db(s3, f"eticdocs_{OLDEST}.dump", b"docs" * 10)  # autre cible : intouchée
    monkeypatch.setattr(backup, "_retention", lambda key: 1)
    _fake_pg(monkeypatch, {"eticmembers": b"PGDMP-new" * 10})

    assert backup.run_database_cycle() is True

    members = [k for k in s3.encrypted() if k.startswith("eticmembers/")]
    assert (
        len(members) == 1
        and OLDEST not in members[0]
        and OLDER not in members[0]
        and TS not in members[0]
    )
    assert f"eticmembers/eticmembers_{TS}.dump.enc" not in s3.store  # l'incomplet est parti
    assert f"eticdocs/eticdocs_{OLDEST}.dump.enc" in s3.store  # pas supervisée ce cycle : intacte


def test_an_upload_failure_leaves_no_manifest_and_keeps_older_copies(s3, monkeypatch):
    seed_db(s3, f"eticmembers_{OLDER}.dump", b"good" * 10)
    monkeypatch.setattr(backup, "_retention", lambda key: 1)
    _fake_pg(monkeypatch, {"eticmembers": b"PGDMP-new" * 10})
    s3.fail_uploads_matching = "eticmembers/"

    assert backup.run_database_cycle() is False
    assert f"eticmembers/eticmembers_{OLDER}.dump.enc" in s3.store
    assert [k for k in s3.store if k.startswith("eticmembers/") and k.endswith(".manifest")] == [
        f"eticmembers/eticmembers_{OLDER}.dump.manifest"
    ]
    assert "connexion perdue" in _runs()[("database", "eticmembers")][1]


# --- Cycle « media » ---------------------------------------------------------------------------


def _fill_media(root: Path, files: dict[str, bytes]) -> None:
    for rel, blob in files.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_bytes(blob)


def test_media_cycle_archives_the_whole_stock_and_the_guards_hold(s3, monkeypatch):
    from app.services.files import MEDIA_SENTINEL

    monkeypatch.setattr(backup, "_reap_orphans", lambda: None)
    files = {"photos/a.bin": os.urandom(3000), "membership_forms/c.pdf": b"%PDF-1.4 fake"}
    _fill_media(s3.media_root, files)

    assert backup.run_media_cycle() is True
    cat = storage.catalogue(force=True)
    archive = cat.newest_complete("media")
    assert archive is not None and s3.store[archive.key][0].startswith(b"ETICBKP1")
    manifest = storage.read_manifest(archive)
    assert manifest["file_count"] == "3"  # les deux fichiers + la sentinelle
    assert manifest["content_sha256"] == storage.content_sha256(s3.media_root)
    assert _runs()[("media", None)][0] == "success"

    # Sentinelle absente = volume non monté : refus, rien d'envoyé, cycle en échec.
    (s3.media_root / MEDIA_SENTINEL).unlink()
    before = set(s3.store)
    assert backup.run_media_cycle() is False
    assert set(s3.store) == before and "sentinelle" in _runs()[("media", None)][1]

    # Stock vide alors que la dernière archive contenait des fichiers : refus aussi.
    (s3.media_root / MEDIA_SENTINEL).write_text("test\n")
    for rel in files:
        (s3.media_root / rel).unlink()
    assert backup.run_media_cycle() is False
    assert set(s3.store) == before and "ABANDON" in _runs()[("media", None)][1]


def test_media_cycle_is_a_failure_when_the_reaper_refuses(s3, monkeypatch):
    """Le reaper détecte une anomalie et ne supprime rien : on n'archive PAS cet état."""
    from app.maintenance import media as media_module

    def refuse(db):
        raise media_module.ReapRefused("la table members est VIDE alors que le stock est plein")

    monkeypatch.setattr(media_module, "reap_orphans", refuse)
    _fill_media(s3.media_root, {"photos/a.bin": b"x"})
    assert backup.run_media_cycle() is False
    assert s3.store == {}
    assert "REFUSÉ" in _runs()[("media", None)][1]


def test_media_retention_keeps_the_newest_archives(s3, monkeypatch):
    monkeypatch.setattr(backup, "_reap_orphans", lambda: None)
    monkeypatch.setattr(backup, "_retention", lambda key: 2)
    seed_media(s3, OLDEST, {"photos/a.bin": b"1"})
    seed_media(s3, OLDER, {"photos/a.bin": b"2"})
    _fill_media(s3.media_root, {"photos/a.bin": b"3"})
    assert backup.run_media_cycle() is True
    kept = sorted(k for k in s3.encrypted() if k.startswith("media/"))
    assert len(kept) == 2 and f"media/{OLDEST}.tar.gz.enc" not in kept


# --- Restauration : pull, plan, aller-retour --------------------------------------------------


def test_pull_database_artifact_restores_verified_clear_file(s3, tmp_path):
    payload = os.urandom(CHUNK_SIZE + 123)
    name = f"eticmembers_{TS}.dump"
    seed_db(s3, name, payload)

    dest = tmp_path / "restored"
    out = restore.pull(f"eticmembers/{name}", dest)
    assert out == dest / name and out.read_bytes() == payload
    manifest = storage.manifest_values((dest / f"{name}.manifest").read_text())
    assert manifest["sha256"] == hashlib.sha256(payload).hexdigest()

    with pytest.raises(restore.RestoreError):  # existe déjà, sans --force
        restore.pull(name, dest)  # le nom seul suffit : le dossier est celui de la base
    with pytest.raises(restore.RestoreError):  # dossier ≠ base du fichier : refus
        restore.pull(f"eticdocs/{name}", tmp_path / "wrong")

    # Objet altéré dans le bucket : refus, et rien sur le disque.
    key = f"eticmembers/{name}.enc"
    blob = bytearray(s3.store[key][0])
    blob[-1] ^= 0xFF
    s3.store[key] = (bytes(blob), datetime.now(UTC))
    with pytest.raises(restore.RestoreError):
        restore.pull(name, tmp_path / "again")
    assert not (tmp_path / "again" / name).exists()


def test_pull_media_archive_roundtrip(s3, tmp_path):
    files = {
        "photos/a.bin": os.urandom(3000),
        "photos/b.bin": b"b",
        "membership_forms/c.pdf": b"%PDF",
    }
    seed_media(s3, TS, files)
    out = restore.pull(f"media/{TS}", tmp_path / "media")
    assert out == tmp_path / "media" / TS
    for rel, blob in files.items():
        assert (out / rel).read_bytes() == blob
    assert not (tmp_path / "media" / f".{TS}.partial").exists()


def test_content_sha256_matches_the_historical_shell_pipeline(tmp_path):
    """Les archives déjà dans le bucket portent l'empreinte de l'ancien media_backup.sh :
    la restauration doit la recalculer à l'identique."""
    if shutil.which("bash") is None:
        pytest.skip("bash requis")
    snap = tmp_path / "snap"
    (snap / "photos").mkdir(parents=True)
    (snap / "photos" / "z.bin").write_bytes(b"zz")
    (snap / "photos" / "a.bin").write_bytes(b"aa")
    (snap / "membership_forms").mkdir()
    (snap / "membership_forms" / "m.pdf").write_bytes(b"pdf")
    shell = subprocess.run(
        ["bash", "-c", "find . -type f -print0 | sort -z | xargs -0 -r sha256sum | sha256sum"],
        cwd=snap,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.split()[0]
    assert storage.content_sha256(snap) == shell


def test_restore_skips_incomplete_dumps_and_pairs_the_closest_archive(s3, capsys, monkeypatch):
    """Le dump le plus RÉCENT est un envoi interrompu : la restauration l'écarte et redescend
    sur le dernier dump complet — jamais proposer, un jour de sinistre, un fichier qui ne
    contient rien. Et elle apparie ce dump avec l'archive média la plus PROCHE, pas la plus
    récente."""
    seed_db(s3, "eticmembers_20260705-030000.dump", b"PGDMP-bon" * 10)
    seed_db(s3, "eticmembers_20260707-030000.dump", b"PGDMP-tronque", complete=False)
    seed_db(s3, "eticdocs_20260707-030000.dump", b"docs")  # une autre base : pas le défaut
    seed_media(s3, "20260705-031000", {"a.bin": b"BON"})  # 10 min après le dump valide
    seed_media(s3, "20260707-030500", {"a.bin": b"TROP-RECENT"})  # 2 jours plus tard

    assert restore.main(["--dry-run"]) == 0
    out = capsys.readouterr()
    text = out.out + out.err
    assert "eticmembers_20260707-030000.dump" in text and "invalide" in text
    assert "dump           : eticmembers_20260705-030000.dump" in text
    assert "archive média  : 20260705-031000" in text
    assert "0h10m après le dump" in text
    assert "rien n'a été modifié" in text

    # --list dit à l'opérateur, noir sur blanc, lequel est inutilisable.
    assert restore.main(["--list"]) == 0
    assert "INUTILISABLE" in capsys.readouterr().out

    # Une autre base se restaure seule, sans toucher aux médias.
    p = restore.plan(storage.catalogue(force=True), dump_name="eticdocs_20260707-030000.dump")
    assert p.target_db == "eticdocs" and p.archive is None
    # Désigner un artefact incomplet est refusé, explicitement.
    with pytest.raises(restore.RestoreError):
        restore.plan(storage.catalogue(force=True), dump_name="eticmembers_20260707-030000.dump")
    # Sans identifiants opérateur, rien ne se lance.
    monkeypatch.delenv("RESTORE_PGUSER", raising=False)
    assert restore.main(["--yes"]) == 1
    assert "identifiants opérateur" in capsys.readouterr().err


@pytest.mark.skipif(
    shutil.which("psql") is None or shutil.which("pg_dump") is None or not os.environ.get("PGHOST"),
    reason="PostgreSQL joignable requis (PGHOST + client psql/pg_dump 18)",
)
def test_restore_really_replays_on_a_throwaway_database(s3, monkeypatch):
    """L'aller-retour COMPLET, sur une vraie base jetable : dump (par le service) → sinistre →
    restauration depuis le bucket → contrôle du contenu ET des médias appariés."""
    import secrets

    from app.core.config import settings

    db_name = f"etic_restore_test_{secrets.token_hex(4)}"
    user = os.environ.get("RESTORE_PGUSER", "postgres")
    password = os.environ.get("RESTORE_PGPASSWORD", "postgres")
    host = os.environ["PGHOST"]
    admin = {**os.environ, "PGPASSWORD": password}

    def psql(dbname: str, sql: str) -> str:
        cmd = ["psql", "-h", host, "-U", user, "-d", dbname, "-qAt", "-v", "ON_ERROR_STOP=1"]
        res = subprocess.run(
            [*cmd, "-c", sql], capture_output=True, text=True, env=admin, timeout=60
        )
        assert res.returncode == 0, res.stderr
        return res.stdout.strip()

    psql("postgres", f'CREATE DATABASE "{db_name}";')
    psql("postgres", f'CREATE ROLE "{db_name}_owner";')  # --role=<base>_owner
    try:
        psql(
            db_name,
            "CREATE TABLE members "
            "(id uuid PRIMARY KEY, first_name text, profile_picture_url text);",
        )
        mid = "11111111-1111-1111-1111-111111111111"
        psql(db_name, f"INSERT INTO members VALUES ('{mid}', 'Alice', '/photo');")

        # Le service dumpe la base jetable avec le superuser de test, par la VRAIE chaîne.
        monkeypatch.setattr(settings, "BACKUP_PGHOST", host)
        monkeypatch.setattr(settings, "BACKUP_PGUSER", user)
        monkeypatch.setattr(settings, "BACKUP_PGPASSWORD", password)
        monkeypatch.setattr(settings, "BACKUP_PGDATABASE", db_name)
        monkeypatch.setattr(backup, "discover_databases", lambda: [db_name])
        assert backup.run_database_cycle() is True
        dump = storage.catalogue(force=True).newest_complete(db_name)
        assert dump is not None
        seed_media(s3, dump.timestamp, {f"photos/{mid}.bin": b"PHOTO-V1"})

        # LE SINISTRE : la base est perdue, les médias avec.
        psql(db_name, "DROP SCHEMA public CASCADE; CREATE SCHEMA public;")
        assert (
            psql(
                db_name,
                "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';",
            )
            == "0"
        )
        shutil.rmtree(s3.media_root)

        monkeypatch.setenv("RESTORE_PGHOST", host)
        monkeypatch.setenv("RESTORE_PGUSER", user)
        monkeypatch.setenv("RESTORE_PGPASSWORD", password)
        # --archive explicite : la base jetable n'est pas « eticmembers », or seule celle-ci
        # a des médias — l'opérateur qui désigne une archive sait ce qu'il fait.
        assert restore.main(["--yes", "--dump", dump.name, "--archive", dump.timestamp]) == 0

        assert psql(db_name, "SELECT first_name FROM members;") == "Alice"
        assert (s3.media_root / "photos" / f"{mid}.bin").read_bytes() == b"PHOTO-V1"
    finally:
        psql("postgres", f'DROP DATABASE IF EXISTS "{db_name}" WITH (FORCE);')
        psql("postgres", f'DROP ROLE IF EXISTS "{db_name}_owner";')


# --- La page « Gestion serveur » et le chien de garde ----------------------------------------


class _ServiceClock(datetime):
    """``datetime`` dont ``now`` est figé — seul le service de la page voit cette horloge."""

    @classmethod
    def now(cls, tz=None):  # noqa: ARG003 - mirrors datetime.now(UTC)
        return datetime(2026, 8, 30, 6, 0, tzinfo=UTC)  # TS + 3 h : passé la marge de 2 h


def test_overview_reads_the_bucket_per_base(s3, client, make_member, grant_permission, monkeypatch):
    # Les artefacts sont datés de TS (un dimanche 03:00, cadence par défaut) : sans horloge
    # figée, « overdue » bascule à True dès la cadence suivante et le test casse avec le temps.
    monkeypatch.setattr(system_service, "datetime", _ServiceClock)
    seed_db(s3, f"eticmembers_{TS}.dump", b"PGDMP" * 100)
    seed_db(s3, f"eticdocs_{TS}.dump", b"PGDMP-d" * 100)
    seed_db(s3, f"globals_{TS}.sql", GLOBALS_SQL)
    seed_media(s3, TS, {"photos/a.bin": b"x", "photos/b.bin": b"y"})
    monkeypatch.setattr(
        system_service,
        "supervised_databases",
        lambda db, cat=None: (["eticmembers", "eticdocs"], "instance"),
    )

    h = _system_admin(make_member, grant_permission)
    body = client.get("/api/v1/system/backups", headers=h).json()
    assert set(body) == {"generated_at", "storage", "database", "media"}  # plus d'espace disque ici

    st = body["storage"]
    assert st["configured"] and st["reachable"] and st["problem"] is None and st["encrypted"]
    assert st["bucket"] == "etic-data-backups" and st["artifact_count"] == 4
    assert st["incomplete_count"] == 0 and st["foreign"] == []

    dbi = body["database"]
    assert dbi["available"] and dbi["databases_source"] == "instance"
    by_name = {d["name"]: d for d in dbi["databases"]}
    assert set(by_name) == {"eticmembers", "eticdocs", "globals"}
    for status in by_name.values():
        assert status["overdue"] is False and status["count"] == 1
        assert status["last_backup_at"].startswith("2026-08-30T03:00:00")
        assert status["last_size_bytes"] > 0
    assert dbi["overdue"] is False and dbi["count"] == 3
    by_file = {b["name"]: b for b in dbi["backups"]}
    assert by_file[f"eticmembers_{TS}.dump"]["database"] == "eticmembers"
    assert by_file[f"globals_{TS}.sql"]["database"] == "globals"
    assert all(b["complete"] for b in dbi["backups"])
    assert by_file[f"eticmembers_{TS}.dump"]["size_bytes"] == encrypted_size(len(b"PGDMP" * 100))

    media = body["media"]
    assert media["available"] and media["count"] == 1 and media["overdue"] is False
    assert media["archives"][0]["file_count"] == 2 and media["archives"][0]["complete"]

    metrics = client.get("/api/v1/system/metrics", headers=h).json()["backups"]
    assert metrics["storage_configured"] and metrics["storage_reachable"]
    assert metrics["db_backup_overdue"] is False and metrics["media_backup_overdue"] is False
    assert metrics["last_db_backup_at"] is not None and metrics["last_media_backup_at"] is not None


def test_one_stale_database_turns_the_aggregate_red_and_names_it(
    s3, client, make_member, grant_permission, monkeypatch
):
    """eticmembers à l'heure ne doit JAMAIS masquer eticdocs en retard."""
    now = datetime.now(UTC)
    fresh = (now - timedelta(minutes=5)).strftime("%Y%m%d-%H%M%S")
    seed_db(s3, f"eticmembers_{fresh}.dump")
    seed_db(s3, f"globals_{fresh}.sql", GLOBALS_SQL)
    seed_db(s3, "eticdocs_20260701-030000.dump", b"old-docs" * 10)
    monkeypatch.setattr(
        system_service,
        "supervised_databases",
        lambda db, cat=None: (["eticmembers", "eticdocs"], "instance"),
    )

    h = _system_admin(make_member, grant_permission)
    dbi = client.get("/api/v1/system/backups", headers=h).json()["database"]
    by_name = {d["name"]: d for d in dbi["databases"]}
    assert by_name["eticmembers"]["overdue"] is False
    assert by_name["eticdocs"]["overdue"] is True
    assert dbi["overdue"] is True

    events = client.get(
        "/api/v1/system/events", headers=h, params={"source": "backup", "resolved": "false"}
    ).json()["items"]
    assert any("eticdocs" in e["message"] and "en retard" in e["message"] for e in events), events
    assert not any("eticmembers" in e["message"] for e in events), events


def test_an_interrupted_upload_is_not_a_backup(
    s3, client, make_member, grant_permission, monkeypatch
):
    """Un objet sans manifeste est frais et non vide — mais ce n'est pas une sauvegarde : pas
    de date de dernière sauvegarde, et l'incident est levé sans qu'on ait rien demandé."""
    seed_db(s3, f"eticmembers_{TS}.dump", b"never-finished", complete=False)
    monkeypatch.setattr(
        system_service, "supervised_databases", lambda db, cat=None: (["eticmembers"], "instance")
    )

    h = _system_admin(make_member, grant_permission)
    body = client.get("/api/v1/system/backups", headers=h).json()
    dbi = body["database"]
    by_name = {d["name"]: d for d in dbi["databases"]}
    assert by_name["eticmembers"]["count"] == 1  # l'objet est bien là…
    assert by_name["eticmembers"]["last_backup_at"] is None  # …mais ce n'est pas une sauvegarde
    assert dbi["backups"][0]["complete"] is False
    assert dbi["last_backup_at"] is None and dbi["overdue"] is None
    assert body["storage"]["incomplete_count"] == 1

    events = client.get(
        "/api/v1/system/events", headers=h, params={"source": "backup", "resolved": "false"}
    ).json()["items"]
    assert any("incomplète" in e["message"] and "eticmembers" in e["message"] for e in events), (
        events
    )


def test_backup_is_overdue_against_the_run_its_cadence_expected(
    s3, client, make_member, grant_permission, monkeypatch
):
    """A backup is late once it predates the run the stored CRON expected by now. The
    boundary is derived from the schedule itself, so the assertion holds whatever day the
    suite runs on."""
    from app.core import cron

    monkeypatch.setattr(
        system_service, "supervised_databases", lambda db, cat=None: (["eticmembers"], "instance")
    )
    grant_permission("membre", "eticmembers.system.manage")
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)
    daily = "0 3 * * *"
    assert (
        client.patch("/api/v1/settings", json={"db_backup_cron": daily}, headers=h).status_code
        == 200
    )
    expected = cron.previous_occurrence(daily, datetime.now(UTC) - timedelta(hours=2))

    def overdue_with_dump_taken_at(moment: datetime) -> bool | None:
        s3.store.clear()
        ts = moment.strftime("%Y%m%d-%H%M%S")
        seed_db(s3, f"eticmembers_{ts}.dump")
        seed_db(s3, f"globals_{ts}.sql", GLOBALS_SQL)
        return client.get("/api/v1/system/backups", headers=h).json()["database"]["overdue"]

    assert overdue_with_dump_taken_at(expected + timedelta(minutes=1)) is False
    assert overdue_with_dump_taken_at(expected - timedelta(minutes=1)) is True


def test_inventory_reflects_admin_settings(s3, client, make_member, grant_permission):
    """The page reports the cadence an admin stored, not the .env default — the very rows
    the backup service reads before each cycle."""
    grant_permission("membre", "eticmembers.system.manage")
    grant_permission("membre", "eticmembers.settings.manage")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)
    saved = client.patch(
        "/api/v1/settings",
        json={
            "db_backup_cron": "30 2 * * *",
            "db_backup_max_count": 3,
            "media_backup_max_count": 2,
        },
        headers=h,
    )
    assert saved.status_code == 200
    body = client.get("/api/v1/system/backups", headers=h).json()
    assert body["database"]["cron"] == "30 2 * * *" and body["database"]["max_count"] == 3
    assert body["database"]["next_run_at"] is not None
    assert body["media"]["max_count"] == 2


def test_unreachable_bucket_degrades_the_page_and_raises_an_incident(
    s3, monkeypatch, client, make_member, grant_permission
):
    monkeypatch.setattr(storage, "client", lambda: BrokenS3())
    storage.invalidate_cache()
    h = _system_admin(make_member, grant_permission)
    body = client.get("/api/v1/system/backups", headers=h).json()
    st = body["storage"]
    assert st["configured"] and st["reachable"] is False and "ConnectionError" in st["error"]
    assert body["database"]["available"] is False and body["media"]["available"] is False
    events = client.get("/api/v1/system/events", params={"resolved": "false"}, headers=h).json()[
        "items"
    ]
    assert any(e["message"] == "Stockage des sauvegardes injoignable" for e in events), events
    metrics = client.get("/api/v1/system/metrics", headers=h).json()["backups"]
    assert metrics["storage_reachable"] is False and metrics["db_backup_overdue"] is None


def test_misconfigured_storage_is_an_incident_not_a_silent_skip(
    s3, monkeypatch, client, make_member, grant_permission
):
    from app.core.config import settings

    monkeypatch.setattr(settings, "BACKUP_S3_ENCRYPTION_KEY", "")
    h = _system_admin(make_member, grant_permission)
    st = client.get("/api/v1/system/backups", headers=h).json()["storage"]
    assert st["configured"] and st["reachable"] is False and "ENCRYPTION_KEY" in st["problem"]
    events = client.get("/api/v1/system/events", params={"resolved": "false"}, headers=h).json()[
        "items"
    ]
    assert any(e["message"].startswith("Stockage des sauvegardes inopérant") for e in events), (
        events
    )


def test_unconfigured_storage_is_quiet_in_dev_but_an_incident_in_production(
    client, make_member, grant_permission, monkeypatch
):
    from app.core.config import settings

    monkeypatch.setattr(settings, "BACKUP_S3_BUCKET", "")
    monkeypatch.setattr(system_service, "_last_health_check", None)
    h = _system_admin(make_member, grant_permission)
    body = client.get("/api/v1/system/backups", headers=h).json()
    assert body["storage"]["configured"] is False and body["database"]["available"] is False
    events = client.get("/api/v1/system/events", params={"resolved": "false"}, headers=h).json()[
        "items"
    ]
    assert not any("Stockage" in e["message"] for e in events)
    metrics = client.get("/api/v1/system/metrics", headers=h).json()["backups"]
    assert metrics["storage_configured"] is False and metrics["storage_reachable"] is None

    # En production (l'auth mock ne fonctionne plus : on appelle le chien de garde direct).
    from app.core.db import SessionLocal

    monkeypatch.setattr(settings, "APP_ENV", "production")
    with SessionLocal() as session:
        emitted = system_service.check_backup_health(session, force=True)
    assert "Stockage des sauvegardes non configuré" in emitted


def test_foreign_objects_are_shown_but_never_touched(
    s3, client, make_member, grant_permission, monkeypatch
):
    s3.store["db/eticmembers_20260101-030000.dump.enc"] = (b"ancien rangement", datetime.now(UTC))
    seed_db(s3, f"eticmembers_{TS}.dump")
    monkeypatch.setattr(backup, "_retention", lambda key: 1)
    assert backup.prune(s3, "eticmembers", 1) == []
    assert "db/eticmembers_20260101-030000.dump.enc" in s3.store
    h = _system_admin(make_member, grant_permission)
    st = client.get("/api/v1/system/backups", headers=h).json()["storage"]
    assert [o["key"] for o in st["foreign"]] == ["db/eticmembers_20260101-030000.dump.enc"]


def test_bucket_layout_is_one_folder_per_database():
    """Chaque base a son dossier, nommé comme elle ; un objet rangé ailleurs est étranger."""
    assert storage.db_object_names("eticmembers_20260830-030000.dump") == (
        "eticmembers/eticmembers_20260830-030000.dump.enc",
        "eticmembers/eticmembers_20260830-030000.dump.manifest",
    )
    assert storage.db_object_names("globals_20260830-030000.sql")[0].startswith("globals/")
    assert storage.describe("eticdocs/eticdocs_20260830-030000.dump.enc")["target"] == "eticdocs"
    assert storage.describe("media/20260830-030000.tar.gz.enc")["target"] == "media"
    assert storage.describe("db/eticmembers_20260830-030000.dump.enc") is None  # ancien rangement
    assert storage.describe("eticdocs/eticmembers_20260830-030000.dump.enc") is None
    assert storage.describe("_probe/x") is None
    with pytest.raises(ValueError):
        storage.db_object_names("notes.txt")


def test_check_probes_read_write_delete(s3, capsys):
    seed_db(s3, f"eticmembers_{TS}.dump")
    assert backup.main(["check"]) == backup.EXIT_OK
    out = capsys.readouterr().out
    assert out.startswith("OK") and "etic-data-backups" in out and "1 sauvegarde(s)" in out
    assert not any(k.startswith("_probe/") for k in s3.store)  # la sonde est effacée
    assert backup.main(["list", "--plain"]) == backup.EXIT_OK
    assert f"eticmembers\teticmembers_{TS}.dump\t{TS}\tyes" in capsys.readouterr().out


def test_runs_are_recorded_per_base_and_the_button_reflects_the_aggregate(
    client, make_member, grant_permission
):
    """Une ligne backup_runs PAR base ; le bouton ne reflète que le bilan AGRÉGÉ du cycle
    (sinon un « globals : ok » écrit en dernier masquerait l'échec d'une autre base)."""
    h = _system_admin(make_member, grant_permission)
    schedule.record(
        "database",
        "success",
        "Dump vérifié.",
        database_name="eticmembers",
        size_bytes=12345,
        duration_seconds=3.5,
    )
    schedule.record(
        "database",
        "failed",
        "pg_dump a échoué pour la base eticdocs.",
        database_name="eticdocs",
        duration_seconds=1.0,
    )
    assert client.get("/api/v1/system/backups", headers=h).json()["database"]["last_run"] is None
    schedule.record("database", "failed", "eticmembers: ok; eticdocs: ÉCHEC")
    last_run = client.get("/api/v1/system/backups", headers=h).json()["database"]["last_run"]
    assert last_run["database_name"] is None and last_run["status"] == "failed"

    runs = _runs()
    assert runs[("database", "eticmembers")] == ("success", "Dump vérifié.", 12345)
    events = client.get(
        "/api/v1/system/events", headers=h, params={"source": "backup", "resolved": "false"}
    ).json()["items"]
    assert any("eticdocs" in e["message"] for e in events), events
    assert not any("eticmembers" in e["message"] for e in events), events


def test_bootstrap_takes_the_missing_backups_at_once(s3, monkeypatch):
    """Un déploiement neuf ne doit pas attendre le premier tick hebdomadaire."""
    _fake_pg(monkeypatch, {"eticmembers": b"PGDMP" * 10})
    monkeypatch.setattr(backup, "_reap_orphans", lambda: None)
    _fill_media(s3.media_root, {"photos/a.bin": b"x"})
    backup._bootstrap()
    cat = storage.catalogue(force=True)
    assert cat.newest_complete("eticmembers") and cat.newest_complete("globals")
    assert cat.newest_complete("media")
    # Tout est là : un second démarrage ne refait rien.
    before = dict(s3.store)
    backup._bootstrap()
    assert s3.store == before


def test_read_manifest_is_cached_per_object(s3):
    seed_media(s3, TS, {"photos/a.bin": b"x"})
    art = storage.catalogue(force=True).newest_complete("media")
    reads_before = len(s3.of("get"))
    assert storage.read_manifest(art)["file_count"] == "1"
    assert storage.read_manifest(art)["file_count"] == "1"
    # Un manifeste est immuable : la seconde lecture ne retourne pas chez l'hébergeur.
    assert len(s3.of("get")) == reads_before + 1
    time.sleep(0)


def test_page_reads_each_manifest_once_on_one_client(
    s3, monkeypatch, client, make_member, grant_permission
):
    """Garde-fou de temps de chargement : la page « Sauvegardes » coûte un listage et un
    manifeste par archive média, sur UN client — pas un client et un aller-retour chacun.

    Le manifeste d'une archive donne son nombre de fichiers ; les lire en série, chacun
    derrière un ``boto3.client`` neuf (donc une poignée de main TLS), était l'essentiel du
    temps de chargement de la page.
    """
    for ts in (TS, OLDER, OLDEST):
        seed_media(s3, ts, {"photos/a.bin": b"x"})
    seed_db(s3, f"eticmembers_{TS}.dump")
    h = _system_admin(make_member, grant_permission)

    storage.invalidate_cache()
    s3.calls.clear()
    s3.built = 0
    media = client.get("/api/v1/system/backups", headers=h).json()["media"]
    assert [a["file_count"] for a in media["archives"]] == [1, 1, 1]
    assert s3.built == 1, s3.built  # un seul client construit, partagé par tous les lecteurs
    assert len(s3.of("get")) == 3, s3.calls  # un manifeste par archive, jamais deux fois

    # Rechargement : le listage (60 s) comme les manifestes (immuables) sont servis du cache.
    s3.calls.clear()
    s3.built = 0
    client.get("/api/v1/system/backups", headers=h)
    assert s3.built == 0 and s3.of("get") == [], s3.calls
