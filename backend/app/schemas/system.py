"""Schemas for the server-management endpoints (/system/*): error events,
health metrics, backups inventory and internal media storage."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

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


class HostDiskMetrics(DiskMetrics):
    """Un disque distinct du serveur, avec ce qu'il porte : ``system`` (``/`` du conteneur)
    et/ou ``media`` (photos, bulletins). Les deux quand ils partagent le même disque."""

    roles: list[Literal["system", "media"]]


class SystemHostMetrics(BaseModel):
    cpu_count: int | None = None
    load_1m: float | None = None
    load_5m: float | None = None
    load_15m: float | None = None
    memory: MemoryMetrics
    disks: list[HostDiskMetrics]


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
    # Le bucket S3 est le SEUL lieu des sauvegardes : non configuré = aucune sauvegarde.
    storage_configured: bool = False
    # None = non configuré ; False = bucket injoignable ou configuration inopérante.
    storage_reachable: bool | None = None
    last_db_backup_at: datetime | None = None
    # None = unknown (no backup yet, bucket unreachable, or an unparsable cadence); True = the
    # schedule expected a more recent COMPLETE backup than the newest one in the bucket.
    db_backup_overdue: bool | None = None
    last_media_backup_at: datetime | None = None
    media_backup_overdue: bool | None = None


class SystemMetricsOut(BaseModel):
    generated_at: datetime
    app: AppMetrics
    system: SystemHostMetrics
    database: DatabaseMetrics
    incidents: IncidentMetrics
    backups: BackupFreshness


class CpuHistoryPoint(BaseModel):
    """Une tranche de l'historique : charge rapportée au nombre de cœurs (1.0 = 100 %)."""

    at: datetime  # début de la tranche
    avg: float
    max: float


class CpuHistoryOut(BaseModel):
    """Charge processeur des dernières heures, relevée par l'API (en mémoire)."""

    sample_seconds: int
    bucket_seconds: int  # durée d'une tranche (moyenne et pic de ses relevés)
    # Vide après un démarrage de l'API (historique en mémoire) ou sur une plateforme sans
    # charge moyenne.
    points: list[CpuHistoryPoint]


class BackupArtifactOut(BaseModel):
    """Une sauvegarde de base dans le bucket (dump d'une base, ou globals)."""

    name: str  # « eticmembers_20260830-030000.dump », « globals_20260830-030000.sql »
    # Base de l'instance ETIC Data couverte ("eticmembers", "eticdocs", "globals" pour les
    # rôles/GRANTs).
    database: str
    taken_at: datetime  # l'instant du dump (horodatage porté par le nom)
    uploaded_at: datetime
    size_bytes: int  # taille CHIFFRÉE, telle qu'occupée dans le bucket
    # Manifeste présent — déposé par le service backup APRÈS `pg_restore --list` et relecture
    # de l'objet envoyé. Un objet sans manifeste est un envoi interrompu : non vide, daté de
    # frais, mais il ne restaurera rien. C'est ce champ qui permet à la page de le dire.
    complete: bool


class DbDatabaseBackupsOut(BaseModel):
    """Fraîcheur d'UNE base de l'instance ETIC Data (ou de la pseudo-base "globals")."""

    name: str
    count: int  # artefacts dans le bucket, complets ou non
    total_size_bytes: int
    last_size_bytes: int | None = None
    last_backup_at: datetime | None = None  # dernière sauvegarde COMPLÈTE
    # Même sémantique que ``DbBackupsOut.overdue``, mais pour cette base seule.
    overdue: bool | None = None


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
    # Taille de l'artefact produit (en clair), quand le run en a produit un.
    size_bytes: int | None = None
    requested_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
    message: str | None = None


class BackupRunIn(BaseModel):
    target: str  # "database" | "media"


class DbBackupsOut(BaseModel):
    # False : bucket non configuré, inopérant ou injoignable (voir ``storage``).
    available: bool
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
    # "bucket" (repli : instance injoignable, on surveille les bases connues du bucket).
    databases: list[DbDatabaseBackupsOut]
    databases_source: str | None = None
    last_run: BackupRunOut | None = None
    backups: list[BackupArtifactOut]


class MediaArchiveOut(BaseModel):
    """Une archive média du bucket : image COMPLÈTE de MEDIA_ROOT à un instant (tar.gz
    chiffré) — un point de restauration à elle seule."""

    name: str  # YYYYMMDD-HHMMSS
    taken_at: datetime
    uploaded_at: datetime
    size_bytes: int  # taille chiffrée dans le bucket
    file_count: int | None = None  # d'après le manifeste (None : archive incomplète)
    complete: bool


class MediaBackupsOut(BaseModel):
    available: bool
    cron: str
    next_run_at: datetime | None = None
    max_count: int
    count: int
    total_size_bytes: int
    last_backup_at: datetime | None = None
    overdue: bool | None = None
    last_run: BackupRunOut | None = None
    archives: list[MediaArchiveOut]


class ForeignObjectOut(BaseModel):
    """Un objet du bucket étranger à la disposition (posé à la main, ancien rangement) :
    montré à l'opérateur, jamais compté ni élagué."""

    key: str
    size_bytes: int
    last_modified: datetime


class BackupStorageOut(BaseModel):
    """Le stockage des sauvegardes — Object Storage S3 (OVH), artefacts chiffrés. Le seul."""

    configured: bool
    # Pourquoi le stockage ne peut pas fonctionner tel que configuré (clé absente…), ou None.
    problem: str | None = None
    endpoint_url: str | None = None
    bucket: str | None = None
    prefix: str | None = None
    # Toujours vrai : rien ne part en clair (cahier §21.4). Exposé pour que l'UI le dise.
    encrypted: bool = True
    reachable: bool
    error: str | None = None
    checked_at: datetime | None = None
    artifact_count: int  # sauvegardes complètes (bases + globals + médias)
    incomplete_count: int  # envois interrompus encore présents
    total_size_bytes: int
    last_upload_at: datetime | None = None
    foreign: list[ForeignObjectOut]


class BackupsOverviewOut(BaseModel):
    generated_at: datetime
    storage: BackupStorageOut
    database: DbBackupsOut
    media: MediaBackupsOut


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
