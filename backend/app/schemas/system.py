"""Schemas for the server-management endpoints (/system/*): error events,
health metrics, backups inventory and internal media storage."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict


class ServerEventOut(BaseModel):
    id: uuid.UUID
    level: str
    source: str
    message: str
    detail: str | None = None
    context: dict[str, Any] | None = None
    http_method: str | None = None
    path: str | None = None
    status_code: int | None = None
    resolved: bool
    resolved_at: datetime | None = None
    resolved_by_member_id: uuid.UUID | None = None
    resolved_by_label: str | None = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class ServerEventBulkResolveIn(BaseModel):
    """Resolve (or re-open) several incidents at once."""

    ids: list[uuid.UUID]
    resolved: bool = True


class ServerEventBulkResolveOut(BaseModel):
    """How many of the requested incidents were actually updated."""

    updated: int


class AppMetrics(BaseModel):
    environment: str
    python_version: str
    uptime_seconds: int


class MemoryMetrics(BaseModel):
    total_bytes: int | None = None
    available_bytes: int | None = None


class DiskMetrics(BaseModel):
    total_bytes: int
    used_bytes: int
    free_bytes: int


class SystemHostMetrics(BaseModel):
    cpu_count: int | None = None
    load_1m: float | None = None
    load_5m: float | None = None
    load_15m: float | None = None
    memory: MemoryMetrics
    disk: DiskMetrics


class DatabaseMetrics(BaseModel):
    engine: str
    reachable: bool
    latency_ms: float | None = None
    size_bytes: int | None = None
    active_connections: int | None = None


class IncidentMetrics(BaseModel):
    open_critical: int
    open_error: int
    open_warning: int
    last_24h: int


class BackupFreshness(BaseModel):
    last_db_backup_at: datetime | None = None
    # None = unknown (no backup yet, or an unparsable cadence); True = the schedule
    # expected a more recent run than the newest backup on disk.
    db_backup_overdue: bool | None = None
    last_media_snapshot_at: datetime | None = None
    media_backup_overdue: bool | None = None
    # Copie hors site (bucket S3). ``offsite_backup_overdue`` : None = désactivée, injoignable
    # ou rien à copier ; True = un artefact local valide attend sa copie depuis trop longtemps.
    offsite_enabled: bool = False
    offsite_backup_overdue: bool | None = None
    last_offsite_upload_at: datetime | None = None


class SystemMetricsOut(BaseModel):
    generated_at: datetime
    app: AppMetrics
    system: SystemHostMetrics
    database: DatabaseMetrics
    incidents: IncidentMetrics
    backups: BackupFreshness


class BackupFileOut(BaseModel):
    filename: str
    size_bytes: int
    created_at: datetime
    # Intégrité de l'artefact : manifeste présent (écrit par le service backup APRÈS un
    # `pg_restore --list` réussi) et empreinte sha256 concordante. Un dump tronqué est non
    # vide, d'horodatage frais : rien ne le distingue à l'œil. C'est ce champ qui permet à la
    # page « Sauvegardes » de dire lequel ne restaurera rien.
    valid: bool
    # Base de l'instance ETIC Data couverte par l'artefact ("eticmembers", "eticdocs",
    # "globals" pour les rôles/GRANTs), ou None si le nom de fichier est illisible.
    database: str | None = None
    # Sa copie dans le bucket S3 : "copied" (objet chiffré de la taille attendue + manifeste),
    # "incomplete" (envoi interrompu), "absent" ; None si le bucket n'est pas consultable.
    offsite: str | None = None


class DbDatabaseBackupsOut(BaseModel):
    """Fraîcheur d'UNE base de l'instance ETIC Data (ou de la pseudo-base "globals")."""

    name: str
    count: int
    total_size_bytes: int
    last_size_bytes: int | None = None
    last_backup_at: datetime | None = None
    # Même sémantique que ``DbBackupsOut.overdue``, mais pour cette base seule.
    overdue: bool | None = None
    # Sa copie hors site : copies dans le bucket, dernier artefact valide copié ou non
    # (``in_sync``), et retard de copie. None quand le bucket n'est pas consultable.
    offsite_count: int | None = None
    offsite_in_sync: bool | None = None
    offsite_overdue: bool | None = None


class BackupRunOut(BaseModel):
    """A forced backup (« Sauvegarder maintenant »). Runs asynchronously: the API queues
    it and the backup service picks it up within a few seconds, so ``status`` walks
    pending -> running -> success | failed."""

    id: uuid.UUID
    target: str  # "database" | "media"
    status: str
    # Pour un run "database" : la base concernée ("eticmembers"/"eticdocs"/"globals"),
    # None pour un run agrégé (exécution forcée couvrant toute l'instance) ou média.
    database_name: str | None = None
    # Taille de l'artefact produit, quand le run en a produit un.
    size_bytes: int | None = None
    requested_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
    message: str | None = None


class BackupRunIn(BaseModel):
    target: str  # "database" | "media"


class DbBackupsOut(BaseModel):
    available: bool
    directory: str
    max_count: int
    # Live cadence from ``app_settings`` (5-field CRON, UTC) and the instant it next fires.
    cron: str
    next_run_at: datetime | None = None
    count: int
    total_size_bytes: int
    last_backup_at: datetime | None = None
    # Agrégat « ETIC Data » : au vert (False) seulement si TOUTES les bases sont à jour.
    overdue: bool | None = None
    # Statut par base supervisée (+ "globals"), et provenance de la liste : "instance"
    # (découverte dans le catalogue — mode auto), "env" (BACKUP_DATABASES explicite),
    # "volume" (repli : instance injoignable, on surveille les bases connues du volume).
    databases: list[DbDatabaseBackupsOut]
    databases_source: str | None = None
    last_run: BackupRunOut | None = None
    backups: list[BackupFileOut]


class MediaSnapshotOut(BaseModel):
    name: str
    created_at: datetime
    file_count: int
    size_bytes: int
    # Copie dans le bucket (archive chiffrée complète) : "copied" / "incomplete" / "absent".
    offsite: str | None = None


class MediaBackupsOut(BaseModel):
    available: bool
    directory: str
    cron: str
    next_run_at: datetime | None = None
    max_snapshots: int
    mirror_file_count: int
    mirror_size_bytes: int
    mirror_updated_at: datetime | None = None
    snapshots: list[MediaSnapshotOut]
    last_snapshot_at: datetime | None = None
    overdue: bool | None = None
    last_run: BackupRunOut | None = None
    # True bytes consumed (hardlinked snapshot files counted once).
    real_disk_usage_bytes: int
    # Copie hors site des snapshots (archives complètes dans le bucket, pas de liens durs).
    offsite_count: int | None = None
    offsite_in_sync: bool | None = None
    offsite_overdue: bool | None = None


class OffsiteTargetOut(BaseModel):
    """Une cible de la copie hors site : une base de l'instance, « globals », ou « media »."""

    name: str
    # Objets (artefacts chiffrés, manifestes exclus) présents dans le bucket pour cette cible.
    count: int
    total_size_bytes: int
    last_upload_at: datetime | None = None
    last_object: str | None = None
    # L'artefact local VALIDE le plus récent, celui dont on attend la copie (None : aucun).
    local_newest: str | None = None
    # True : cet artefact local a sa copie COMPLÈTE (objet chiffré de la taille attendue +
    # manifeste) dans le bucket. None : rien à copier.
    in_sync: bool | None = None
    # True : l'artefact local attend sa copie depuis plus longtemps que la tolérance.
    overdue: bool | None = None


class OffsiteObjectOut(BaseModel):
    key: str  # relative au préfixe : « db/eticmembers_20260830-030000.dump.enc »
    target: str | None = None  # base, « globals », « media » — None : objet étranger
    timestamp: str | None = None  # YYYYMMDD-HHMMSS porté par le nom
    size_bytes: int
    last_modified: datetime
    # Manifeste déposé APRÈS l'objet : absent = envoi interrompu, pas une copie.
    has_manifest: bool


class OffsiteBackupsOut(BaseModel):
    """Copie hors site des sauvegardes — Object Storage S3 (OVH), artefacts chiffrés."""

    enabled: bool
    # Pourquoi la copie ne peut pas fonctionner telle que configurée (clé absente…), ou None.
    problem: str | None = None
    endpoint_url: str | None = None
    bucket: str | None = None
    prefix: str | None = None
    # Toujours vrai : rien ne part en clair (cahier §21.4). Exposé pour que l'UI le dise.
    encrypted: bool = True
    reachable: bool
    error: str | None = None
    checked_at: datetime | None = None
    object_count: int
    total_size_bytes: int
    last_upload_at: datetime | None = None
    # Agrégat : True dès qu'une cible attend sa copie au-delà de la tolérance.
    overdue: bool | None = None
    targets: list[OffsiteTargetOut]
    # Objets du bucket SANS contrepartie sur le volume (élagués localement, envoyés par une
    # autre source, ou étrangers à la disposition). Les artefacts locaux portent leur propre
    # statut ``offsite`` : ils ne sont pas répétés ici.
    bucket_only: list[OffsiteObjectOut]


class BackupsOverviewOut(BaseModel):
    generated_at: datetime
    database: DbBackupsOut
    media: MediaBackupsOut
    offsite: OffsiteBackupsOut
    disk: DiskMetrics


class StoredFileOut(BaseModel):
    kind: str  # "photo" | "membership_form"
    filename: str
    size_bytes: int
    modified_at: datetime
    content_type: str | None = None
    member_id: uuid.UUID | None = None
    member_label: str | None = None
    member_account_type: str | None = None  # "person" | "functional"
    # referenced = pointed at by a member row; orphan = will be reaped;
    # temp = in-progress atomic-write file.
    status: str


class StorageKindStats(BaseModel):
    count: int
    size_bytes: int


class StorageOverviewOut(BaseModel):
    generated_at: datetime
    available: bool
    directory: str
    total_count: int
    total_size_bytes: int
    photos: StorageKindStats
    membership_forms: StorageKindStats
    disk: DiskMetrics
    files: list[StoredFileOut]


class StorageFileRef(BaseModel):
    """Identifies one stored file: its kind plus the owning member id (the on-disk stem)."""

    kind: str
    member_id: uuid.UUID


class StorageFileDeletedOut(BaseModel):
    """Réponse de ``DELETE /system/storage/file``.

    Cette route était la SEULE de l'API sans ``response_model`` : son corps n'apparaissait donc
    pas dans l'OpenAPI, et échappait au contrat typé du frontend (généré depuis ce même OpenAPI).
    Un champ renommé ici serait passé inaperçu — exactement la classe de bug que la génération
    des types a supprimée partout ailleurs.

    ``was_referenced`` dit si le fichier était encore rattaché à une fiche membre : sa suppression
    exige alors ``members.manage`` en plus de ``system.manage``, et l'appelant a besoin de le
    savoir pour l'annoncer.
    """

    deleted: bool
    kind: str
    member_id: uuid.UUID
    was_referenced: bool


class StorageBulkDeleteIn(BaseModel):
    """Delete several stored files at once."""

    files: list[StorageFileRef]


class StorageBulkDeleteOut(BaseModel):
    """How many of the requested files were actually deleted (missing ones are skipped)."""

    deleted: int
