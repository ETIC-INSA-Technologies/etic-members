"""CLI de la copie HORS SITE des sauvegardes (bucket S3 OVH « ETIC Data »).

Exécuté par les services de sauvegarde à la fin de chaque cycle — jamais par l'API :

    python -m app.maintenance.offsite sync database   # scripts/backup.sh
    python -m app.maintenance.offsite sync media      # scripts/media_backup.sh
    python -m app.maintenance.offsite check           # sonde : identifiants, bucket, clé
    python -m app.maintenance.offsite list            # inventaire du bucket
    python -m app.maintenance.offsite pull eticmembers_20260830-030000.dump --dest /backups
    python -m app.maintenance.offsite pull media/20260830-030000 --dest /backups/snapshots

``sync`` est **idempotent et rattrapant** : il parcourt TOUS les artefacts locaux vérifiés
(manifeste concordant — jamais un fichier que la chaîne locale n'a pas validé), envoie
ceux qui manquent au bucket ou dont la copie est incomplète, puis — seulement si aucun
envoi n'a échoué — élague le bucket à la même rétention que le volume local
(``db_backup_max_count`` par base, ``media_backup_max_count`` snapshots). Un envoi raté
n'est donc jamais définitif : le cycle suivant le refait ; et un élagage ne suit jamais
un échec, pour ne pas retirer une vieille copie alors que la nouvelle n'est pas arrivée.

Chaque artefact est **chiffré** avant de partir (``core/backup_crypto``), envoyé, puis
relu par ``HEAD`` (taille identique) ; le manifeste — celui du volume, complété de
l'empreinte du chiffré — n'est déposé **qu'après** : comme sur le volume, pas de
manifeste = pas de copie. ``pull`` fait l'inverse : télécharge, déchiffre, AUTHENTIFIE,
contrôle le sha256 du manifeste, et ne laisse un fichier sur le disque qu'à cette
condition — après quoi ``scripts/restore.sh`` le voit comme n'importe quel artefact local.

Codes de sortie : 0 ok · 1 échec (au moins un envoi raté, bucket injoignable, clé
absente…) · 3 copie hors site non configurée (``BACKUP_S3_BUCKET`` vide — les scripts
sautent l'étape en silence, c'est le cas du dev local).

Ce qui est journalisé part sur stderr ; stdout ne porte que le résumé d'un ``sync`` (une
ligne, reprise par les scripts dans le bilan du cycle) ou la sortie de ``list``.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import re
import shutil
import sys
import tarfile
import tempfile
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from app.core.backup_crypto import (
    BackupCryptoError,
    decrypt_file,
    encrypt_file,
    encrypted_size,
    parse_key,
)
from app.core.config import settings
from app.core.logging import configure_logging, get_logger
from app.services import offsite

logger = get_logger("maintenance.offsite")

EXIT_OK = 0
EXIT_FAILED = 1
EXIT_DISABLED = 3

_TS_RE = re.compile(r"^\d{8}-\d{6}$")


class OffsiteError(RuntimeError):
    pass


@dataclass
class SyncResult:
    uploaded: list[str] = field(default_factory=list)
    skipped: int = 0
    failed: list[str] = field(default_factory=list)
    pruned: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.failed

    def summary(self) -> str:
        parts = [f"{len(self.uploaded)} envoyé(s)", f"{self.skipped} déjà à jour"]
        if self.pruned:
            parts.append(f"{len(self.pruned)} élagué(s)")
        if self.failed:
            parts.append(f"{len(self.failed)} ÉCHEC(S) : " + " | ".join(self.failed))
        return ", ".join(parts)


def _require_configured() -> None:
    if not offsite.is_enabled():
        raise SystemExit(EXIT_DISABLED)
    problem = offsite.configuration_problem()
    if problem:
        raise OffsiteError(f"copie hors site inopérante : {problem}")


def _key() -> bytes:
    return parse_key(settings.BACKUP_S3_ENCRYPTION_KEY)


def _staging() -> Path:
    """Répertoire de travail pour les fichiers chiffrés/archives en transit.

    ``BACKUP_S3_STAGING_DIR`` (les scripts le placent sur le volume de sauvegarde, qui a la
    place) sinon le tmp du conteneur. Toujours nettoyé, même en cas d'échec.
    """
    root = os.environ.get("BACKUP_S3_STAGING_DIR") or tempfile.gettempdir()
    d = Path(root) / f"offsite-{os.getpid()}"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        while chunk := fh.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


def _upload_verified(s3, local: Path, name: str, *, metadata: dict[str, str]) -> None:
    """Envoie ``local`` sous ``name`` puis relit la taille : un envoi coupé n'est pas une copie."""
    key = offsite.full_key(name)
    size = local.stat().st_size
    s3.upload_file(
        str(local),
        offsite.bucket(),
        key,
        ExtraArgs={"ContentType": "application/octet-stream", "Metadata": metadata},
    )
    head = s3.head_object(Bucket=offsite.bucket(), Key=key)
    if int(head.get("ContentLength", -1)) != size:
        s3.delete_object(Bucket=offsite.bucket(), Key=key)
        raise OffsiteError(
            f"{name} : taille relue {head.get('ContentLength')} ≠ {size} envoyée — objet supprimé"
        )


def _push(
    s3, key: bytes, staging: Path, plain: Path, manifest_text: str, obj_name: str, man_name: str
) -> int:
    """Chiffre, envoie, vérifie, puis dépose le manifeste. Retourne la taille chiffrée."""
    enc = staging / (plain.name + ".enc")
    try:
        enc_size = encrypt_file(plain, enc, key)
        enc_sha = _sha256(enc)
        _upload_verified(
            s3,
            enc,
            obj_name,
            metadata={"encryption": "ETICBKP1-aes256gcm", "sha256-encrypted": enc_sha},
        )
    finally:
        enc.unlink(missing_ok=True)
    manifest = manifest_text.rstrip("\n") + (
        f"\nencrypted_file={obj_name.rsplit('/', 1)[-1]}"
        f"\nencrypted_size_bytes={enc_size}"
        f"\nencrypted_sha256={enc_sha}"
        "\nencryption=ETICBKP1-aes256gcm"
        f"\nuploaded_at_utc={datetime.now(UTC):%Y%m%d-%H%M%S}\n"
    )
    s3.put_object(
        Bucket=offsite.bucket(),
        Key=offsite.full_key(man_name),
        Body=manifest.encode(),
        ContentType="text/plain",
    )
    return enc_size


def _index(s3) -> dict[str, offsite.S3Object]:
    return {o.name: o for o in offsite.list_objects(force=True, s3=s3)}


def _prune(s3, *, keep: int, targets: set[str], result: SyncResult) -> None:
    """Ne garde que les ``keep`` artefacts COMPLETS les plus récents de chaque cible ;
    supprime aussi les envois incomplets (objet sans manifeste, ou l'inverse) — une fois
    ici, ils ne peuvent plus être en cours : ce sync vient de tout (re)tenter sans échec.
    Les cibles inconnues (base disparue de l'instance, objets étrangers) ne sont
    jamais touchées."""
    if keep < 1:
        logger.warning("rétention hors site illisible (%r) — élagage annulé", keep)
        return
    by_target: dict[str, dict[str, dict[str, offsite.S3Object]]] = {}
    for o in offsite.list_objects(force=True, s3=s3):
        d = offsite.describe(o.name)
        if d is None or d["target"] not in targets:
            continue
        by_target.setdefault(d["target"], {}).setdefault(d["artifact"], {})[
            "manifest" if d["manifest"] else "payload"
        ] = o
    to_delete: list[offsite.S3Object] = []
    for _target, artifacts in by_target.items():
        ordered = sorted(artifacts.items(), key=lambda kv: kv[0], reverse=True)  # ts dans le nom
        complete = [
            (a, parts) for a, parts in ordered if "payload" in parts and "manifest" in parts
        ]
        for _a, parts in complete[keep:]:
            to_delete.extend(parts.values())
        for _a, parts in ordered:
            if not ("payload" in parts and "manifest" in parts):
                to_delete.extend(parts.values())
    for o in to_delete:
        s3.delete_object(Bucket=offsite.bucket(), Key=o.key)
        result.pruned.append(o.name)
        logger.info("élagage hors site : %s", o.name)
    if to_delete:
        offsite.invalidate_cache()


def _retention(key: str) -> int:
    from app.maintenance.schedule import effective

    try:
        return int(effective(key))
    except (TypeError, ValueError):
        return 0


def _db_targets() -> set[str]:
    """Cibles élagables dans le bucket : les bases supervisées (découvertes dans le
    catalogue, ou liste explicite ; repli sur le volume si l'instance ne répond pas) + les
    globals. Une base disparue de l'instance garde ses copies : on n'élague jamais ce
    qu'on ne supervise plus."""
    from app.core.db import SessionLocal
    from app.services import system as system_service

    with SessionLocal() as db:
        databases, _source = system_service.supervised_databases(db)
    return set(databases) | {system_service.GLOBALS_NAME}


def sync_database(s3=None) -> SyncResult:
    """Copie hors site de tous les artefacts ETIC Data vérifiés du volume db_backups."""
    from app.services import system as system_service

    _require_configured()
    key = _key()
    s3 = s3 or offsite.client()
    result = SyncResult()
    staging = _staging()
    try:
        index = _index(s3)
        for path in system_service._dump_files():
            if system_service._artifact_database(path) is None:
                continue  # fichier étranger à la convention : jamais copié
            if not system_service._dump_is_valid(path):
                logger.warning("hors site : %s ignoré (manifeste absent/discordant)", path.name)
                continue
            obj_name, man_name = offsite.db_object_names(path.name)
            expected = encrypted_size(path.stat().st_size)
            copy = index.get(obj_name)
            if copy is not None and copy.size == expected and man_name in index:
                result.skipped += 1
                continue
            try:
                manifest_text = Path(f"{path}.manifest").read_text()
                size = _push(s3, key, staging, path, manifest_text, obj_name, man_name)
                result.uploaded.append(path.name)
                logger.info("hors site : %s envoyé (%d octets chiffrés)", path.name, size)
            except Exception as exc:  # noqa: BLE001 - on continue avec les autres artefacts
                result.failed.append(f"{path.name}: {offsite._error_text(exc)}")
                logger.error("hors site : ÉCHEC de l'envoi de %s (%s)", path.name, exc)
        if result.ok:
            _prune(s3, keep=_retention("db_backup_max_count"), targets=_db_targets(), result=result)
    finally:
        shutil.rmtree(staging, ignore_errors=True)
        offsite.invalidate_cache()
    return result


def _snapshot_dirs() -> list[Path]:
    snap_dir = Path(settings.MEDIA_BACKUPS_DIR) / "snapshots"
    try:
        return sorted(
            (p for p in snap_dir.iterdir() if p.is_dir() and _TS_RE.match(p.name)), reverse=True
        )
    except OSError:
        return []


def _archive_snapshot(snapshot: Path, staging: Path) -> Path:
    """Un snapshot = une archive (tar.gz) : S3 n'a ni répertoires ni liens durs."""
    archive = staging / f"{snapshot.name}{offsite.MEDIA_ARCHIVE_SUFFIX}"
    with tarfile.open(archive, "w:gz") as tar:
        tar.add(snapshot, arcname=".")
    return archive


def sync_media(s3=None) -> SyncResult:
    """Copie hors site de chaque snapshot média porteur d'un manifeste."""
    _require_configured()
    key = _key()
    s3 = s3 or offsite.client()
    result = SyncResult()
    staging = _staging()
    try:
        index = _index(s3)
        for snapshot in _snapshot_dirs():
            manifest_path = snapshot.parent / f"{snapshot.name}.manifest"
            if not manifest_path.is_file():
                logger.warning("hors site : snapshot %s sans manifeste, ignoré", snapshot.name)
                continue
            obj_name, man_name = offsite.media_object_names(snapshot.name)
            copy = index.get(obj_name)
            if copy is not None and copy.size > 0 and man_name in index:
                result.skipped += 1
                continue
            archive: Path | None = None
            try:
                archive = _archive_snapshot(snapshot, staging)
                size = _push(
                    s3, key, staging, archive, manifest_path.read_text(), obj_name, man_name
                )
                result.uploaded.append(snapshot.name)
                logger.info(
                    "hors site : snapshot %s envoyé (%d octets chiffrés)", snapshot.name, size
                )
            except Exception as exc:  # noqa: BLE001
                result.failed.append(f"{snapshot.name}: {offsite._error_text(exc)}")
                logger.error("hors site : ÉCHEC de l'envoi du snapshot %s (%s)", snapshot.name, exc)
            finally:
                if archive is not None:
                    archive.unlink(missing_ok=True)
        if result.ok:
            _prune(
                s3,
                keep=_retention("media_backup_max_count"),
                targets={offsite.MEDIA_TARGET},
                result=result,
            )
    finally:
        shutil.rmtree(staging, ignore_errors=True)
        offsite.invalidate_cache()
    return result


# ── Restauration : ramener une copie sur le volume ─────────────────────────────────────


def _manifest_values(text: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in text.splitlines():
        k, sep, v = line.partition("=")
        # Première occurrence : « sha256= » (clair) avant « encrypted_sha256= ».
        if sep and k.strip() not in out:
            out[k.strip()] = v.strip()
    return out


def _download(s3, name: str, dest: Path) -> None:
    s3.download_file(offsite.bucket(), offsite.full_key(name), str(dest))


def _read_object(s3, name: str) -> bytes:
    return s3.get_object(Bucket=offsite.bucket(), Key=offsite.full_key(name))["Body"].read()


def _content_sha256(root: Path) -> str:
    """Rejoue l'empreinte de scripts/media_backup.sh :
    ``find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum``."""
    files = sorted(
        (p for p in root.rglob("*") if p.is_file()),
        key=lambda p: ("./" + p.relative_to(root).as_posix()).encode(),
    )
    lines = hashlib.sha256()
    for p in files:
        lines.update(f"{_sha256(p)}  ./{p.relative_to(root).as_posix()}\n".encode())
    return lines.hexdigest()


def pull(name: str, dest: Path, *, force: bool = False, s3=None) -> Path:
    """Ramène un artefact de base (``eticmembers_<ts>.dump``, avec ou sans son dossier
    ``eticmembers/``) ou ``media/<ts>`` du bucket dans ``dest``, déchiffré et vérifié."""
    _require_configured()
    key = _key()
    s3 = s3 or offsite.client()
    dest.mkdir(parents=True, exist_ok=True)
    staging = _staging()
    try:
        artifact = name.rsplit("/", 1)[-1].removesuffix(offsite.ENC_SUFFIX)
        if not name.startswith(offsite.MEDIA_PREFIX) and offsite.artifact_database(artifact):
            obj_name, man_name = offsite.db_object_names(artifact)
            if "/" in name and name.split("/", 1)[0] != offsite.artifact_database(artifact):
                raise OffsiteError(f"{name} : le dossier ne correspond pas à la base du fichier")
            target = dest / artifact
            if target.exists() and not force:
                raise OffsiteError(f"{target} existe déjà (--force pour écraser)")
            manifest_text = _read_object(s3, man_name).decode()
            values = _manifest_values(manifest_text)
            enc = staging / f"{artifact}.enc"
            _download(s3, obj_name, enc)
            if (exp := values.get("encrypted_sha256")) and exp != _sha256(enc):
                raise OffsiteError(f"{obj_name} : sha256 du chiffré ≠ manifeste (objet altéré)")
            partial = dest / f".{artifact}.partial"
            decrypt_file(enc, partial, key)
            if (exp := values.get("sha256")) and exp != _sha256(partial):
                partial.unlink(missing_ok=True)
                raise OffsiteError(f"{artifact} : sha256 du clair ≠ manifeste")
            partial.replace(target)
            Path(f"{target}.manifest").write_text(manifest_text)
            logger.info("hors site : %s ramené dans %s (vérifié)", artifact, dest)
            return target

        if name.startswith(offsite.MEDIA_PREFIX):
            ts = name[len(offsite.MEDIA_PREFIX) :]
            ts = ts.removesuffix(offsite.ENC_SUFFIX).removesuffix(offsite.MEDIA_ARCHIVE_SUFFIX)
            if not _TS_RE.match(ts):
                raise OffsiteError(f"horodatage de snapshot illisible : {ts}")
            obj_name, man_name = offsite.media_object_names(ts)
            target = dest / ts
            if target.exists() and not force:
                raise OffsiteError(f"{target} existe déjà (--force pour écraser)")
            manifest_text = _read_object(s3, man_name).decode()
            values = _manifest_values(manifest_text)
            enc = staging / f"{ts}.tar.gz.enc"
            _download(s3, obj_name, enc)
            if (exp := values.get("encrypted_sha256")) and exp != _sha256(enc):
                raise OffsiteError(f"{obj_name} : sha256 du chiffré ≠ manifeste (objet altéré)")
            archive = staging / f"{ts}.tar.gz"
            decrypt_file(enc, archive, key)
            extracted = dest / f".{ts}.partial"
            shutil.rmtree(extracted, ignore_errors=True)
            extracted.mkdir()
            with tarfile.open(archive) as tar:
                tar.extractall(extracted, filter="data")
            if (exp := values.get("content_sha256")) and exp != _content_sha256(extracted):
                shutil.rmtree(extracted, ignore_errors=True)
                raise OffsiteError(f"snapshot {ts} : empreinte du contenu ≠ manifeste")
            if target.exists():
                shutil.rmtree(target)
            extracted.replace(target)
            (dest / f"{ts}.manifest").write_text(manifest_text)
            logger.info("hors site : snapshot %s ramené dans %s (vérifié)", ts, dest)
            return target

        raise OffsiteError(
            f"nom inconnu : {name} (attendu <base>_<ts>.dump, globals_<ts>.sql ou media/<ts>)"
        )
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def check(s3=None) -> str:
    """Sonde de bout en bout : identifiants, bucket, droits d'écriture, clé de chiffrement."""
    _require_configured()
    _key()
    s3 = s3 or offsite.client()
    objects = offsite.list_objects(force=True, s3=s3)
    probe = offsite.full_key(f"_probe/{uuid.uuid4()}")
    s3.put_object(Bucket=offsite.bucket(), Key=probe, Body=b"etic-members offsite probe\n")
    try:
        body = s3.get_object(Bucket=offsite.bucket(), Key=probe)["Body"].read()
        if body != b"etic-members offsite probe\n":
            raise OffsiteError("la sonde relue diffère de la sonde écrite")
    finally:
        s3.delete_object(Bucket=offsite.bucket(), Key=probe)
    payloads = [o for o in objects if (d := offsite.describe(o.name)) and not d["manifest"]]
    return (
        f"OK — bucket {offsite.bucket()} ({settings.BACKUP_S3_ENDPOINT_URL.strip()}) : "
        f"lecture/écriture/suppression vérifiées, clé de chiffrement valide, "
        f"{len(payloads)} artefact(s) présent(s)."
    )


def _cmd_list(s3=None) -> None:
    _require_configured()
    s3 = s3 or offsite.client()
    for o in offsite.list_objects(force=True, s3=s3):
        d = offsite.describe(o.name)
        kind = "manifeste" if d and d["manifest"] else (d["target"] if d else "?")
        print(f"{o.last_modified:%Y-%m-%d %H:%M:%S}  {o.size:>12}  {kind:<12}  {o.name}")


def main(argv: list[str]) -> int:
    configure_logging()
    parser = argparse.ArgumentParser(prog="python -m app.maintenance.offsite", description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    p_sync = sub.add_parser("sync")
    p_sync.add_argument("target", choices=["database", "media"])
    sub.add_parser("check")
    sub.add_parser("list")
    p_pull = sub.add_parser("pull")
    p_pull.add_argument("name")
    p_pull.add_argument("--dest", required=True)
    p_pull.add_argument("--force", action="store_true")
    args = parser.parse_args(argv)

    try:
        if args.command == "sync":
            result = sync_database() if args.target == "database" else sync_media()
            print(result.summary())
            return EXIT_OK if result.ok else EXIT_FAILED
        if args.command == "check":
            print(check())
        elif args.command == "list":
            _cmd_list()
        else:
            pull(args.name, Path(args.dest), force=args.force)
        return EXIT_OK
    except SystemExit:
        raise
    except (OffsiteError, BackupCryptoError) as exc:
        logger.error("hors site : %s", exc)
        print(f"ÉCHEC : {exc}")
        return EXIT_FAILED
    except Exception as exc:  # noqa: BLE001 - boto3 lève une famille d'exceptions ouverte
        logger.error("hors site : %s", offsite._error_text(exc))
        print(f"ÉCHEC : {offsite._error_text(exc)}")
        return EXIT_FAILED


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
