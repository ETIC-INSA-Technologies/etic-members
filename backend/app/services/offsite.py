"""Copie HORS SITE des sauvegardes — Object Storage S3 (OVH, bucket « ETIC Data »).

Jusqu'ici, l'instance ETIC Data et les volumes ``db_backups``/``media_backups`` vivaient
sur le même hôte : perdre l'hôte, c'était perdre les données ET leurs sauvegardes (risque
« accepté » d'ARCHITECTURE.md §3.1). Cette brique le ferme : après chaque cycle, les
services backup/media-backup poussent chaque artefact VÉRIFIÉ dans un bucket S3 chez un
tiers, chiffré côté client (``core/backup_crypto.py``) — l'hébergeur ne voit jamais un
octet en clair, comme l'exige le cahier §21.4.

Ce module est la partie commune, sans état :

- configuration et client S3 (``boto3``) ;
- disposition des clés dans le bucket ;
- listage (avec cache court : la page « Sauvegardes » scrute l'aperçu toutes les 3 s
  pendant une sauvegarde forcée, un bucket n'a pas à être listé à ce rythme) ;
- l'inventaire que la page « Gestion serveur » affiche, et le verdict « en retard »
  qu'exploite le chien de garde (``services/system.check_backup_health``).

L'envoi lui-même (chiffrement, upload, élagage) vit dans ``maintenance/offsite.py`` : il
tourne dans les conteneurs de sauvegarde, jamais dans l'API — qui n'a d'ailleurs ni la
clé de chiffrement en usage ni les volumes en écriture.

Disposition du bucket (sous ``BACKUP_S3_PREFIX``, vide par défaut) :

    <base>/<base>_<ts>.dump.enc        dump chiffré d'UNE base (pg_dump -Fc) — un
    <base>/<base>_<ts>.dump.manifest   « dossier » par base, nommé comme elle
    globals/globals_<ts>.sql.enc       rôles/GRANTs de l'instance, idem
    globals/globals_<ts>.sql.manifest
    media/<ts>.tar.gz.enc              un snapshot média = une archive chiffrée
    media/<ts>.manifest                manifeste du snapshot + empreinte de l'archive

Le préfixe d'un dump est le nom de sa base : une base ajoutée à l'instance (et à
``BACKUP_DATABASES``) obtient son dossier au premier envoi, sans rien configurer ici.

Comme sur les volumes, **le manifeste est écrit en dernier** : un objet sans manifeste est
un envoi interrompu, pas une copie. Et l'API, qui ne peut pas déchiffrer, contrôle ce
qu'elle peut : présence du manifeste et taille EXACTE du chiffré, déterministe à partir de
la taille du clair (``backup_crypto.encrypted_size``).
"""

from __future__ import annotations

import re
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from app.core.backup_crypto import encrypted_size
from app.core.config import settings
from app.core.logging import get_logger

logger = get_logger("app.offsite")

MEDIA_PREFIX = "media/"
ENC_SUFFIX = ".enc"
MANIFEST_SUFFIX = ".manifest"
MEDIA_ARCHIVE_SUFFIX = ".tar.gz"

# Pseudo-cible sous laquelle l'inventaire range les snapshots média (à côté des bases).
MEDIA_TARGET = "media"

# Même tolérance que pour la fraîcheur locale (services/system._OVERDUE_GRACE) : un
# artefact local plus jeune que ça et pas encore dans le bucket est un envoi en cours,
# pas un retard.
_LAG_GRACE = timedelta(hours=2)

# Durée de vie du listage en cache. L'API ne fait que lire ; les services de sauvegarde
# passent par ``list_objects(force=True)`` après un envoi pour ne pas relire un cache périmé.
_LISTING_TTL = 60.0

# `<base>/<base>_<ts>.dump.enc` : le dossier DOIT porter le nom de la base du fichier — un
# objet rangé ailleurs est étranger à la disposition (jamais compté, jamais élagué).
_DB_OBJECT_RE = re.compile(
    r"^(?P<base>[A-Za-z0-9][A-Za-z0-9_-]*)/(?P<file>(?P=base)_(?P<ts>\d{8}-\d{6})\.(?:dump|sql))"
    r"(?P<suffix>\.enc|\.manifest)$"
)
# Nom d'un artefact du volume db_backups -> sa base (même convention que services/system).
_ARTIFACT_NAME_RE = re.compile(r"^(?P<base>[A-Za-z0-9][A-Za-z0-9_-]*)_\d{8}-\d{6}\.(?:dump|sql)$")
_MEDIA_OBJECT_RE = re.compile(r"^media/(?P<ts>\d{8}-\d{6})(?P<suffix>\.tar\.gz\.enc|\.manifest)$")


@dataclass(frozen=True)
class S3Object:
    key: str  # clé complète dans le bucket (préfixe compris)
    name: str  # clé relative au préfixe : « db/eticmembers_….dump.enc »
    size: int
    last_modified: datetime


def is_enabled() -> bool:
    return settings.offsite_backup_enabled


def configuration_problem() -> str | None:
    return settings.offsite_backup_problem()


def prefix() -> str:
    p = settings.BACKUP_S3_PREFIX.strip().strip("/")
    return f"{p}/" if p else ""


def full_key(name: str) -> str:
    return prefix() + name


def artifact_database(filename: str) -> str | None:
    """Base couverte par un artefact du volume (``globals`` pour les globals), ou None."""
    m = _ARTIFACT_NAME_RE.match(filename)
    return m.group("base") if m else None


def db_object_names(filename: str) -> tuple[str, str]:
    """(objet chiffré, manifeste) pour un artefact du volume db_backups, rangé sous le
    dossier de sa base : ``eticmembers/eticmembers_<ts>.dump.enc``."""
    base = artifact_database(filename)
    if base is None:
        raise ValueError(f"nom d'artefact hors convention : {filename}")
    return f"{base}/{filename}{ENC_SUFFIX}", f"{base}/{filename}{MANIFEST_SUFFIX}"


def media_object_names(ts: str) -> tuple[str, str]:
    """(archive chiffrée, manifeste) pour un snapshot média ``YYYYMMDD-HHMMSS``."""
    return (
        f"{MEDIA_PREFIX}{ts}{MEDIA_ARCHIVE_SUFFIX}{ENC_SUFFIX}",
        f"{MEDIA_PREFIX}{ts}{MANIFEST_SUFFIX}",
    )


def describe(name: str) -> dict[str, Any] | None:
    """Décrit une clé relative : cible (base / « media »), horodatage, manifeste ou non.

    ``None`` pour une clé étrangère à la disposition (objet posé à la main, sonde du
    ``check``…) — jamais élaguée, jamais comptée.
    """
    if m := _MEDIA_OBJECT_RE.match(name):
        return {
            "target": MEDIA_TARGET,
            "timestamp": m.group("ts"),
            "artifact": m.group("ts"),
            "manifest": m.group("suffix") == MANIFEST_SUFFIX,
        }
    if m := _DB_OBJECT_RE.match(name):
        return {
            "target": m.group("base"),
            "timestamp": m.group("ts"),
            "artifact": m.group("file"),
            "manifest": m.group("suffix") == MANIFEST_SUFFIX,
        }
    return None


def client():
    """Client S3 boto3 configuré pour l'endpoint OVH (SigV4, adressage par chemin).

    Import paresseux : boto3 est lourd à charger et l'API ne le sollicite que sur la page
    « Gestion serveur ». Délais courts — la page ne doit pas rester suspendue sur un
    hébergeur qui ne répond pas.
    """
    import boto3
    from botocore.config import Config

    return boto3.client(
        "s3",
        endpoint_url=settings.BACKUP_S3_ENDPOINT_URL.strip(),
        region_name=settings.BACKUP_S3_REGION.strip() or None,
        aws_access_key_id=settings.BACKUP_S3_ACCESS_KEY_ID.strip(),
        aws_secret_access_key=settings.BACKUP_S3_SECRET_ACCESS_KEY.strip(),
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            connect_timeout=10,
            read_timeout=120,
            retries={"max_attempts": 4, "mode": "standard"},
        ),
    )


def bucket() -> str:
    return settings.BACKUP_S3_BUCKET.strip()


def _list_all(s3, *, sub_prefix: str = "") -> list[S3Object]:
    base = prefix()
    out: list[S3Object] = []
    paginator = s3.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=bucket(), Prefix=base + sub_prefix):
        for item in page.get("Contents", []) or []:
            key = item["Key"]
            if not key.startswith(base):
                continue
            lm = item.get("LastModified")
            if isinstance(lm, datetime):
                lm = lm.astimezone(UTC) if lm.tzinfo else lm.replace(tzinfo=UTC)
            else:
                lm = datetime.now(UTC)
            out.append(
                S3Object(
                    key=key,
                    name=key[len(base) :],
                    size=int(item.get("Size", 0)),
                    last_modified=lm,
                )
            )
    return out


_listing_cache: tuple[float, list[S3Object]] | None = None


def list_objects(*, force: bool = False, s3=None) -> list[S3Object]:
    """Tous les objets sous le préfixe, du plus récent au plus ancien (cache ``_LISTING_TTL``)."""
    global _listing_cache
    now = time.monotonic()
    if not force and _listing_cache is not None and now - _listing_cache[0] < _LISTING_TTL:
        return _listing_cache[1]
    objects = _list_all(s3 or client())
    objects.sort(key=lambda o: o.last_modified, reverse=True)
    _listing_cache = (now, objects)
    return objects


def invalidate_cache() -> None:
    global _listing_cache
    _listing_cache = None


def _error_text(exc: BaseException) -> str:
    """Message court, sans DSN ni clé : le nom de l'exception et son message tronqué."""
    text = str(exc).strip() or exc.__class__.__name__
    return f"{exc.__class__.__name__}: {text[:200]}"


def _target_status(
    name: str,
    objects: list[S3Object],
    *,
    local_newest_name: str | None,
    local_newest_at: datetime | None,
    expected_size: int | None,
) -> dict[str, Any]:
    """Statut d'une cible (base de l'instance, globals, ou média) dans le bucket.

    ``in_sync`` : l'artefact local le plus récent (et valide) a sa copie complète dans le
    bucket — objet chiffré de la taille attendue ET manifeste présent. ``overdue`` : cet
    artefact local est plus vieux que la tolérance et n'a toujours pas sa copie. ``None``
    quand il n'y a rien à copier (aucun artefact local valide).
    """
    mine = [(o, d) for o in objects if (d := describe(o.name)) and d["target"] == name]
    payloads = [o for o, d in mine if not d["manifest"]]
    manifests = {d["artifact"]: o for o, d in mine if d["manifest"]}
    count = len(payloads)
    total = sum(o.size for o in payloads)
    last = payloads[0] if payloads else None

    in_sync: bool | None = None
    overdue: bool | None = None
    if local_newest_name is not None:
        copy = next(
            (o for o, d in mine if not d["manifest"] and d["artifact"] == local_newest_name),
            None,
        )
        complete = (
            copy is not None
            and local_newest_name in manifests
            and (expected_size is None or copy.size == expected_size)
            and copy.size > 0
        )
        in_sync = bool(complete)
        if complete:
            overdue = False
        elif local_newest_at is not None:
            overdue = datetime.now(UTC) - local_newest_at > _LAG_GRACE
        else:
            overdue = False
    return {
        "name": name,
        "count": count,
        "total_size_bytes": total,
        "last_upload_at": last.last_modified if last else None,
        "last_object": last.name if last else None,
        "local_newest": local_newest_name,
        "in_sync": in_sync,
        "overdue": overdue,
    }


# Statut hors site d'UN artefact local — ce que la page affiche à côté de chaque fichier.
COPIED = "copied"  # objet chiffré de la taille attendue + manifeste : la copie est complète
INCOMPLETE = (
    "incomplete"  # objet présent mais sans manifeste ou de mauvaise taille : envoi interrompu
)
ABSENT = "absent"  # rien dans le bucket (envoi à venir, ou en échec)


def artifact_status(
    inv: dict[str, Any], target: str, artifact: str, expected_size: int | None
) -> str | None:
    """``COPIED`` / ``INCOMPLETE`` / ``ABSENT`` pour un artefact local, ou None quand le
    bucket n'est pas consultable (copie désactivée, mal configurée, injoignable)."""
    index = inv.get("_index")
    if index is None:
        return None
    entry = index.get((target, artifact))
    if entry is None:
        return ABSENT
    size_ok = entry["size"] == expected_size if expected_size is not None else entry["size"] > 0
    return COPIED if entry["has_manifest"] and size_ok else INCOMPLETE


def inventory(
    *,
    local_db_newest: dict[str, Path | None],
    local_media_newest_ts: str | None,
    local_media_newest_at: datetime | None,
) -> dict[str, Any]:
    """Ce que la page « Gestion serveur » montre de la copie hors site.

    ``local_db_newest`` : par base supervisée (BACKUP_DATABASES + globals), le chemin de
    l'artefact local VALIDE le plus récent (ou None). ``local_media_newest_ts`` : le
    snapshot média le plus récent. L'API n'a pas la clé : elle vérifie la présence des
    copies, leur manifeste et leur taille chiffrée attendue — pas leur contenu.
    """
    info: dict[str, Any] = {
        "enabled": is_enabled(),
        "problem": configuration_problem(),
        "endpoint_url": settings.BACKUP_S3_ENDPOINT_URL.strip() or None,
        "bucket": bucket() or None,
        "prefix": prefix() or None,
        "encrypted": True,
        "reachable": False,
        "error": None,
        "checked_at": None,
        "object_count": 0,
        "total_size_bytes": 0,
        "last_upload_at": None,
        "overdue": None,
        "targets": [],
        "objects": [],
    }
    if not info["enabled"] or info["problem"]:
        return info

    try:
        objects = list_objects()
    except Exception as exc:  # noqa: BLE001 - l'inventaire dégrade, il ne casse pas la page
        logger.warning("copie hors site : bucket injoignable (%s)", _error_text(exc))
        info["error"] = _error_text(exc)
        return info

    info["reachable"] = True
    info["checked_at"] = datetime.now(UTC)
    described = [(o, describe(o.name)) for o in objects]
    payloads = [o for o, d in described if d and not d["manifest"]]
    info["object_count"] = len(payloads)
    info["total_size_bytes"] = sum(o.size for o in payloads)
    info["last_upload_at"] = payloads[0].last_modified if payloads else None

    targets: list[dict[str, Any]] = []
    for name, path in local_db_newest.items():
        expected = None
        newest_name = None
        newest_at = None
        if path is not None:
            try:
                st = path.stat()
                expected = encrypted_size(st.st_size)
                newest_name = path.name
                newest_at = datetime.fromtimestamp(st.st_mtime, tz=UTC)
            except OSError:
                pass
        targets.append(
            _target_status(
                name,
                objects,
                local_newest_name=newest_name,
                local_newest_at=newest_at,
                expected_size=expected,
            )
        )
    targets.append(
        _target_status(
            MEDIA_TARGET,
            objects,
            local_newest_name=local_media_newest_ts,
            local_newest_at=local_media_newest_at,
            expected_size=None,  # l'archive est construite côté service : taille inconnue ici
        )
    )
    info["targets"] = targets

    verdicts = [t["overdue"] for t in targets]
    if any(v is True for v in verdicts):
        info["overdue"] = True
    elif all(v is None for v in verdicts):
        info["overdue"] = None
    else:
        info["overdue"] = False

    manifested = {(d["target"], d["artifact"]) for _, d in described if d and d["manifest"]}
    # Index privé (cible, artefact) -> objet, pour le statut PAR ARTEFACT local
    # (``artifact_status``) ; jamais sérialisé (clé absente du schéma).
    info["_index"] = {
        (d["target"], d["artifact"]): {
            "size": o.size,
            "has_manifest": (d["target"], d["artifact"]) in manifested,
        }
        for o, d in described
        if d and not d["manifest"]
    }
    info["objects"] = [
        {
            "key": o.name,
            "target": d["target"] if d else None,
            "timestamp": d["timestamp"] if d else None,
            "size_bytes": o.size,
            "last_modified": o.last_modified,
            "has_manifest": bool(d) and (d["target"], d["artifact"]) in manifested,
        }
        for o, d in described
        if not (d and d["manifest"])
    ]
    return info
