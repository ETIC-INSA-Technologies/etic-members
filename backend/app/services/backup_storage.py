"""Le stockage des sauvegardes : le bucket S3 « ETIC Data » (OVH), et rien d'autre.

Depuis la bascule « S3 seul », **aucune sauvegarde ne vit sur l'hôte** : plus de volume
``db_backups``, plus de miroir ni de snapshots média. Le service backup (un seul conteneur,
``app.maintenance.backup``) produit chaque artefact dans un répertoire de travail éphémère,
le vérifie, le chiffre côté client (``core/backup_crypto.py``) et l'envoie ici ; l'hébergeur
ne voit jamais un octet en clair (cahier §21.4). La page « Gestion serveur » et le chien de
garde (``services/system.py``) lisent le bucket, et c'est depuis le bucket que l'on restaure
(``app.maintenance.restore``).

Ce module est la partie commune, sans état durable :

- configuration et client S3 (``boto3``), dont le client partagé du chemin de lecture ;
- disposition des clés dans le bucket, et lecture inverse (``describe``) ;
- listage avec cache court (la page scrute l'aperçu toutes les 3 s pendant une sauvegarde
  forcée : un bucket n'a pas à être listé à ce rythme) ;
- lecture des manifestes : en cache (un manifeste est immuable) et par lots parallèles,
  parce que la page en lit un par archive média et qu'elle en attend le total ;
- le **catalogue** : les artefacts présents, par cible, complets ou non — la seule source de
  vérité sur « ce qu'on peut restaurer ».

Disposition du bucket (sous ``BACKUP_S3_PREFIX``, vide par défaut) :

    <base>/<base>_<ts>.dump.enc        dump chiffré d'UNE base (pg_dump -Fc) — un
    <base>/<base>_<ts>.dump.manifest   « dossier » par base, nommé comme elle
    globals/globals_<ts>.sql.enc       rôles/GRANTs de l'instance, idem
    globals/globals_<ts>.sql.manifest
    media/<ts>.tar.gz.enc              une archive complète des médias (photos, bulletins)
    media/<ts>.manifest                manifeste de l'archive (empreinte du contenu)

Le préfixe d'un dump est le nom de sa base : une base ajoutée à l'instance obtient son dossier
au premier envoi, sans rien configurer ici.

**Le manifeste est déposé en dernier** : un objet sans manifeste est un envoi interrompu,
pas une sauvegarde — jamais proposé à la restauration, jamais compté comme « à jour ».
Le manifeste porte l'empreinte du clair (sha256) ET du chiffré : ``pull`` les contrôle toutes
les deux avant de laisser un fichier sur le disque.
"""

from __future__ import annotations

import hashlib
import re
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from app.core.config import settings
from app.core.logging import get_logger

logger = get_logger("app.backup_storage")

MEDIA_PREFIX = "media/"
ENC_SUFFIX = ".enc"
MANIFEST_SUFFIX = ".manifest"
MEDIA_ARCHIVE_SUFFIX = ".tar.gz"

# Cibles qui ne sont pas des bases : le dump des rôles/GRANTs de l'instance, et les médias.
GLOBALS_TARGET = "globals"
MEDIA_TARGET = "media"

# Durée de vie du listage en cache. L'API ne fait que lire ; le service backup passe par
# ``list_objects(force=True)`` après un envoi pour ne pas relire un cache périmé.
_LISTING_TTL = 60.0

# `<base>/<base>_<ts>.dump.enc` : le dossier DOIT porter le nom de la base du fichier — un
# objet rangé ailleurs est étranger à la disposition (jamais compté, jamais élagué).
_DB_OBJECT_RE = re.compile(
    r"^(?P<base>[A-Za-z0-9][A-Za-z0-9_-]*)/(?P<file>(?P=base)_(?P<ts>\d{8}-\d{6})\.(?:dump|sql))"
    r"(?P<suffix>\.enc|\.manifest)$"
)
# Nom d'un artefact de base -> sa base (« globals » pour globals_<ts>.sql).
_ARTIFACT_NAME_RE = re.compile(r"^(?P<base>[A-Za-z0-9][A-Za-z0-9_-]*)_\d{8}-\d{6}\.(?:dump|sql)$")
_MEDIA_OBJECT_RE = re.compile(r"^media/(?P<ts>\d{8}-\d{6})(?P<suffix>\.tar\.gz\.enc|\.manifest)$")
TS_RE = re.compile(r"^\d{8}-\d{6}$")


@dataclass(frozen=True)
class S3Object:
    key: str  # clé complète dans le bucket (préfixe compris)
    name: str  # clé relative au préfixe : « eticmembers/eticmembers_….dump.enc »
    size: int
    last_modified: datetime


@dataclass(frozen=True)
class Artifact:
    """Une sauvegarde du bucket : un objet chiffré, complet s'il a son manifeste."""

    target: str  # base de l'instance, « globals » ou « media »
    name: str  # « eticmembers_<ts>.dump », « globals_<ts>.sql » ou « <ts> » (média)
    timestamp: str  # YYYYMMDD-HHMMSS (UTC), porté par le nom
    key: str  # clé relative de l'objet chiffré
    manifest_key: str  # clé relative de son manifeste
    size_bytes: int  # taille CHIFFRÉE (ce que le bucket contient)
    uploaded_at: datetime
    complete: bool  # manifeste présent : envoi terminé, sauvegarde restaurable

    @property
    def taken_at(self) -> datetime:
        """L'instant de la sauvegarde — celui du dump, pas de l'envoi."""
        return timestamp_to_datetime(self.timestamp)


def timestamp_to_datetime(ts: str) -> datetime:
    return datetime.strptime(ts, "%Y%m%d-%H%M%S").replace(tzinfo=UTC)


def is_configured() -> bool:
    return settings.backup_storage_configured


def configuration_problem() -> str | None:
    return settings.backup_storage_problem()


def prefix() -> str:
    p = settings.BACKUP_S3_PREFIX.strip().strip("/")
    return f"{p}/" if p else ""


def full_key(name: str) -> str:
    return prefix() + name


def artifact_database(filename: str) -> str | None:
    """Base couverte par un artefact de base (``globals`` pour les globals), ou None."""
    m = _ARTIFACT_NAME_RE.match(filename)
    return m.group("base") if m else None


def db_object_names(filename: str) -> tuple[str, str]:
    """(objet chiffré, manifeste) d'un artefact de base, rangé sous le dossier de sa base :
    ``eticmembers/eticmembers_<ts>.dump.enc``."""
    base = artifact_database(filename)
    if base is None:
        raise ValueError(f"nom d'artefact hors convention : {filename}")
    return f"{base}/{filename}{ENC_SUFFIX}", f"{base}/{filename}{MANIFEST_SUFFIX}"


def media_object_names(ts: str) -> tuple[str, str]:
    """(archive chiffrée, manifeste) d'une archive média ``YYYYMMDD-HHMMSS``."""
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
    """Un client S3 boto3 NEUF, configuré pour l'endpoint OVH (SigV4, adressage par chemin).

    Import paresseux : boto3 est lourd à charger et l'API ne le sollicite que sur la page
    « Gestion serveur ». Délais courts — la page ne doit pas rester suspendue sur un
    hébergeur qui ne répond pas.

    Chaque appel reconstruit tout (modèle de service boto3, pool de connexions) : le chemin
    de lecture passe par :func:`shared_client`, et seuls les traitements par lots (service
    backup, restauration) en construisent un à eux.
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


_shared_client: Any = None


def shared_client():
    """Le client du chemin de LECTURE (page « Sauvegardes », chien de garde), construit une
    seule fois par processus.

    ``client()`` n'est pas gratuit : boto3 relit le modèle de service S3 à chaque appel
    (quelques centaines de millisecondes) et repart d'un pool de connexions vide, donc d'une
    poignée de main TLS par appel. En le construisant une fois, la page paie un aller-retour
    réseau par objet lu, et non une reconstruction plus une poignée de main par objet.

    Un client boto3 s'utilise depuis plusieurs fils d'exécution (:func:`read_manifests`) ;
    seules les *ressources* ne le supportent pas. ``invalidate_cache`` le relâche : le
    service backup, qui l'appelle après chaque envoi, repart d'une connexion neuve, et les
    tests ne se passent jamais un client d'un cas à l'autre.
    """
    global _shared_client
    if _shared_client is None:
        _shared_client = client()
    return _shared_client


def _list_all(s3) -> list[S3Object]:
    base = prefix()
    out: list[S3Object] = []
    paginator = s3.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=bucket(), Prefix=base):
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
                    key=key, name=key[len(base) :], size=int(item.get("Size", 0)), last_modified=lm
                )
            )
    return out


_listing_cache: tuple[float, list[S3Object]] | None = None


def list_objects(*, force: bool = False, s3=None) -> list[S3Object]:
    """Tous les objets sous le préfixe (cache ``_LISTING_TTL``)."""
    global _listing_cache
    now = time.monotonic()
    if not force and _listing_cache is not None and now - _listing_cache[0] < _LISTING_TTL:
        return _listing_cache[1]
    objects = _list_all(s3 or shared_client())
    _listing_cache = (now, objects)
    return objects


def invalidate_cache() -> None:
    global _listing_cache, _shared_client
    _listing_cache = None
    _shared_client = None
    _manifest_cache.clear()


def error_text(exc: BaseException) -> str:
    """Message court, sans DSN ni clé : le nom de l'exception et son message tronqué."""
    text = str(exc).strip() or exc.__class__.__name__
    return f"{exc.__class__.__name__}: {text[:200]}"


# ── Catalogue ───────────────────────────────────────────────────────────────────────────


@dataclass
class Catalogue:
    """Ce que le bucket contient, lu d'un seul listage. ``reachable`` False = rien de fiable
    (bucket injoignable, ou stockage non configuré) : ``artifacts`` est alors vide."""

    reachable: bool = False
    error: str | None = None
    checked_at: datetime | None = None
    artifacts: list[Artifact] = field(default_factory=list)  # du plus récent au plus ancien
    # Objets sous le préfixe qui ne suivent pas la disposition (posés à la main, ancien
    # rangement…) : montrés à l'opérateur, jamais touchés.
    foreign: list[S3Object] = field(default_factory=list)

    def for_target(self, name: str) -> list[Artifact]:
        return [a for a in self.artifacts if a.target == name]

    def complete(self, name: str) -> list[Artifact]:
        return [a for a in self.artifacts if a.target == name and a.complete]

    def newest_complete(self, name: str) -> Artifact | None:
        arts = self.complete(name)
        return arts[0] if arts else None

    def databases(self) -> list[str]:
        """Les bases (hors globals/média) dont le bucket porte au moins un artefact."""
        return sorted(
            {a.target for a in self.artifacts if a.target not in (GLOBALS_TARGET, MEDIA_TARGET)}
        )

    def find(self, name: str) -> Artifact | None:
        """Un artefact par son nom (« eticmembers_<ts>.dump », « <ts> » pour un média)."""
        return next((a for a in self.artifacts if a.name == name), None)


def build_catalogue(objects: list[S3Object]) -> Catalogue:
    """Apparie objets chiffrés et manifestes ; un objet sans manifeste est incomplet."""
    described = [(o, describe(o.name)) for o in objects]
    manifests = {(d["target"], d["artifact"]): o for o, d in described if d and d["manifest"]}
    artifacts: list[Artifact] = []
    for o, d in described:
        if d is None or d["manifest"]:
            continue
        ident = (d["target"], d["artifact"])
        manifest_key = (
            media_object_names(d["artifact"])[1]
            if d["target"] == MEDIA_TARGET
            else db_object_names(d["artifact"])[1]
        )
        artifacts.append(
            Artifact(
                target=d["target"],
                name=d["artifact"],
                timestamp=d["timestamp"],
                key=o.name,
                manifest_key=manifest_key,
                size_bytes=o.size,
                uploaded_at=o.last_modified,
                complete=ident in manifests,
            )
        )
    artifacts.sort(key=lambda a: (a.timestamp, a.name), reverse=True)
    foreign = [o for o, d in described if d is None and not o.name.startswith("_probe/")]
    return Catalogue(
        reachable=True, checked_at=datetime.now(UTC), artifacts=artifacts, foreign=foreign
    )


def catalogue(*, force: bool = False, s3=None) -> Catalogue:
    """Le catalogue du bucket. Ne lève jamais : dégrade en ``reachable=False``."""
    if not is_configured() or configuration_problem():
        return Catalogue()
    try:
        objects = list_objects(force=force, s3=s3)
    except Exception as exc:  # noqa: BLE001 - l'inventaire dégrade, il ne casse pas la page
        logger.warning("stockage des sauvegardes : bucket injoignable (%s)", error_text(exc))
        return Catalogue(error=error_text(exc))
    return build_catalogue(objects)


# ── Manifestes ──────────────────────────────────────────────────────────────────────────

# Un manifeste est immuable une fois déposé : on le lit une fois par clé et par taille.
_manifest_cache: dict[tuple[str, int], dict[str, str]] = {}


def manifest_values(text: str) -> dict[str, str]:
    """Lignes ``clé=valeur`` d'un manifeste. Première occurrence gagnante : « sha256= » (clair)
    précède « encrypted_sha256= »."""
    out: dict[str, str] = {}
    for line in text.splitlines():
        k, sep, v = line.partition("=")
        if sep and k.strip() not in out:
            out[k.strip()] = v.strip()
    return out


def read_manifest(artifact: Artifact, *, s3=None) -> dict[str, str]:
    """Le manifeste d'un artefact complet (vide s'il est absent ou illisible)."""
    if not artifact.complete:
        return {}
    cache_key = (artifact.manifest_key, artifact.size_bytes)
    cached = _manifest_cache.get(cache_key)
    if cached is not None:
        return cached
    try:
        body = (s3 or shared_client()).get_object(
            Bucket=bucket(), Key=full_key(artifact.manifest_key)
        )
        values = manifest_values(body["Body"].read().decode())
    except Exception as exc:  # noqa: BLE001 - un manifeste illisible n'est pas une panne de page
        logger.warning("manifeste %s illisible (%s)", artifact.manifest_key, error_text(exc))
        values = {}
    if len(_manifest_cache) > 512:
        _manifest_cache.clear()
    _manifest_cache[cache_key] = values
    return values


# La page « Sauvegardes » lit le manifeste de CHAQUE archive média (elle en affiche le nombre
# de fichiers). En série, chacun coûte un aller-retour chez l'hébergeur et la page attend la
# somme ; lancés ensemble sur un client partagé, ils en coûtent un seul. Le plafond vaut pour
# le cas dégénéré d'un bucket jamais élagué — en régime normal il y a au plus
# ``media_backup_max_count`` archives.
_MANIFEST_FETCH_WORKERS = 8


def read_manifests(artifacts: list[Artifact], *, s3=None) -> dict[str, dict[str, str]]:
    """Les manifestes de plusieurs artefacts, indexés par nom d'artefact.

    Même contrat que :func:`read_manifest` — artefact incomplet ou manifeste illisible donne
    un dictionnaire vide — mais ceux qui manquent au cache sont lus EN PARALLÈLE sur un seul
    client : la page attend un aller-retour réseau, pas autant qu'il y a d'archives.
    """
    values: dict[str, dict[str, str]] = {}
    missing: list[Artifact] = []
    for a in artifacts:
        if not a.complete:
            values[a.name] = {}
            continue
        cached = _manifest_cache.get((a.manifest_key, a.size_bytes))
        if cached is None:
            missing.append(a)
        else:
            values[a.name] = cached
    if not missing:
        return values
    shared = s3 or shared_client()
    if len(missing) == 1:  # pas de fil d'exécution pour un seul objet
        values[missing[0].name] = read_manifest(missing[0], s3=shared)
        return values
    with ThreadPoolExecutor(max_workers=min(_MANIFEST_FETCH_WORKERS, len(missing))) as pool:
        read = pool.map(lambda a: read_manifest(a, s3=shared), missing)
        for artifact, manifest in zip(missing, read, strict=True):
            values[artifact.name] = manifest
    return values


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        while chunk := fh.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


def content_sha256(root: Path) -> str:
    """Empreinte du CONTENU d'une arborescence média (chemin + sha256 de chaque fichier, triés).

    Reproduit à l'identique ce que l'ancien ``scripts/media_backup.sh`` écrivait dans ses
    manifestes (``find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum``) : les
    archives déjà dans le bucket restent vérifiables.
    """
    files = sorted(
        (p for p in root.rglob("*") if p.is_file()),
        key=lambda p: ("./" + p.relative_to(root).as_posix()).encode(),
    )
    lines = hashlib.sha256()
    for p in files:
        lines.update(f"{sha256_file(p)}  ./{p.relative_to(root).as_posix()}\n".encode())
    return lines.hexdigest()
