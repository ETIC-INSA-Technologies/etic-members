"""Server-management router (/system/*): error events, health metrics, backups
inventory and internal media storage for the admin "Gestion serveur" page.

Every endpoint requires ``eticmembers.system.manage`` — deliberately the same permission
as the audit-log page, so a single right governs the whole system area (consultation and
actions alike; there is no separate ``system.read``).

Deux exceptions, appliquées dans le service (``services/system.py``) parce qu'elles
dépendent du fichier visé, pas de la route : lire OU supprimer un **bulletin d'adhésion**
depuis l'onglet « Stockage » exige EN PLUS ``eticmembers.members.manage``.
``system.manage`` est un droit d'infrastructure — il ne doit pas ouvrir l'accès à des
documents nominatifs signés.

The network prefix is "/system" (rather than "/errors"/"/logs") to avoid
ad-blocker / privacy filters that block those path substrings.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import FileResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.db import get_db
from app.core.errors import AppError, not_found
from app.models import Member, ServerEvent
from app.schemas.common import Paginated
from app.schemas.system import (
    BackupRunIn,
    BackupRunOut,
    BackupsOverviewOut,
    CpuHistoryOut,
    ServerEventBulkResolveIn,
    ServerEventBulkResolveOut,
    ServerEventOut,
    StorageBulkDeleteIn,
    StorageBulkDeleteOut,
    StorageFileDeletedOut,
    StorageOverviewOut,
    SystemMetricsOut,
)
from app.services import backup_runs as backup_runs_service
from app.services import cpu_history
from app.services import system as system_service

router = APIRouter(prefix="/system", tags=["system"])


@router.get("/metrics", response_model=SystemMetricsOut)
def get_system_metrics(
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.system.manage")),
) -> SystemMetricsOut:
    return SystemMetricsOut.model_validate(system_service.collect_metrics(db))


@router.get("/metrics/cpu-history", response_model=CpuHistoryOut)
def get_cpu_history(
    hours: int = Query(24, ge=1, le=cpu_history.RETENTION_HOURS),
    current: Member = Depends(require_permission("eticmembers.system.manage")),
) -> CpuHistoryOut:
    return CpuHistoryOut.model_validate(cpu_history.history(hours))


@router.get("/backups", response_model=BackupsOverviewOut)
def get_backups_overview(
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.system.manage")),
) -> BackupsOverviewOut:
    return BackupsOverviewOut.model_validate(system_service.backups_overview(db))


@router.post("/backups/run", response_model=BackupRunOut, status_code=202)
def run_backup_now(
    payload: BackupRunIn,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.system.manage")),
) -> BackupRunOut:
    """Force a backup of ``target`` ("database" | "media") without waiting for its CRON.

    202, not 200: the dump/snapshot is taken by the backup service, not by the API (which
    only mounts the backup volumes read-only). This queues the run — the service claims it
    on its next poll, a few seconds later — and the page polls ``GET /system/backups``
    until ``last_run.status`` becomes ``success``/``failed``. A target already running
    answers 409.
    """
    run = backup_runs_service.request_run(db, target=payload.target, actor=current, request=request)
    return BackupRunOut.model_validate(backup_runs_service.run_summary(run))


@router.get("/storage", response_model=StorageOverviewOut)
def get_storage_overview(
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.system.manage")),
) -> StorageOverviewOut:
    return StorageOverviewOut.model_validate(system_service.storage_inventory(db))


@router.get("/storage/file")
def get_storage_file(
    request: Request,
    kind: str = Query(..., description="photo | membership_form"),
    member_id: uuid.UUID = Query(..., description="Owner id (also the on-disk file stem)."),
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.system.manage")),
) -> FileResponse:
    """Stream a stored media file for inline preview in the storage tab.

    Un ``membership_form`` exige en plus ``eticmembers.members.manage`` (403 sinon).
    """
    path, content_type, filename = system_service.storage_file(
        db, kind=kind, member_id=member_id, actor=current, request=request
    )
    return FileResponse(
        path,
        media_type=content_type,
        filename=filename,
        content_disposition_type="inline",
    )


@router.delete("/storage/file", response_model=StorageFileDeletedOut)
def delete_storage_file(
    request: Request,
    kind: str = Query(..., description="photo | membership_form"),
    member_id: uuid.UUID = Query(..., description="Owner id (also the on-disk file stem)."),
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.system.manage")),
) -> StorageFileDeletedOut:
    """Permanently delete a stored media file. Deleting a file still referenced by a
    member also requires ``eticmembers.members.manage`` (enforced in the service)."""
    return system_service.delete_storage_file(
        db, kind=kind, member_id=member_id, actor=current, request=request
    )


@router.post("/storage/delete", response_model=StorageBulkDeleteOut)
def bulk_delete_storage_files(
    payload: StorageBulkDeleteIn,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.system.manage")),
) -> StorageBulkDeleteOut:
    """Delete several stored files in one request, reusing the single-file logic (same
    per-file permission checks and journalising). Files that are already gone (a stale
    selection) are skipped rather than failing the whole batch."""
    deleted = 0
    for ref in payload.files:
        try:
            system_service.delete_storage_file(
                db, kind=ref.kind, member_id=ref.member_id, actor=current, request=request
            )
            deleted += 1
        except AppError as exc:
            if exc.code == "not_found":
                continue
            raise
    return StorageBulkDeleteOut(deleted=deleted)


@router.get("/events", response_model=Paginated[ServerEventOut])
def list_server_events(
    level: str | None = Query(None, description="Filter by severity (warning/error/critical)."),
    source: str | None = Query(None, description="Filter by source (exception/backup/…)."),
    resolved: bool | None = Query(None, description="Filter by resolved status."),
    date_from: datetime | None = Query(None, description="Only entries created on/after."),
    date_to: datetime | None = Query(None, description="Only entries created on/before."),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.system.manage")),
) -> Paginated[ServerEventOut]:
    stmt = select(ServerEvent)
    if level:
        stmt = stmt.where(ServerEvent.level == level)
    if source:
        stmt = stmt.where(ServerEvent.source == source)
    if resolved is not None:
        stmt = stmt.where(ServerEvent.resolved == resolved)
    if date_from:
        stmt = stmt.where(ServerEvent.created_at >= date_from)
    if date_to:
        stmt = stmt.where(ServerEvent.created_at <= date_to)

    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()

    items = (
        db.execute(stmt.order_by(ServerEvent.created_at.desc()).limit(limit).offset(offset))
        .scalars()
        .all()
    )

    # Batch-resolve the "resolved by" member labels.
    resolver_ids = {e.resolved_by_member_id for e in items if e.resolved_by_member_id}
    resolvers = (
        {m.id: m for m in db.execute(select(Member).where(Member.id.in_(resolver_ids))).scalars()}
        if resolver_ids
        else {}
    )

    out_items = []
    for e in items:
        event_out = ServerEventOut.model_validate(e)
        if e.resolved_by_member_id and e.resolved_by_member_id in resolvers:
            event_out.resolved_by_label = resolvers[e.resolved_by_member_id].display_label
        out_items.append(event_out)

    return Paginated[ServerEventOut](items=out_items, total=total, limit=limit, offset=offset)


@router.patch("/events/{event_id}/resolve", response_model=ServerEventOut)
def resolve_server_event(
    event_id: uuid.UUID,
    resolved: bool = Query(True, description="Set to false to re-open the incident."),
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.system.manage")),
) -> ServerEventOut:
    event = db.get(ServerEvent, event_id)
    if event is None:
        raise not_found("Événement introuvable.")

    event.resolved = resolved
    if resolved:
        event.resolved_at = datetime.now(UTC)
        event.resolved_by_member_id = current.id
    else:
        event.resolved_at = None
        event.resolved_by_member_id = None
    db.flush()

    out = ServerEventOut.model_validate(event)
    if resolved:
        out.resolved_by_label = current.display_label
    return out


@router.post("/events/resolve", response_model=ServerEventBulkResolveOut)
def bulk_resolve_server_events(
    payload: ServerEventBulkResolveIn,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.system.manage")),
) -> ServerEventBulkResolveOut:
    """Resolve (or re-open) several incidents in one request. Only rows whose
    ``resolved`` state actually changes are counted in ``updated``; unknown ids are
    ignored so a partially stale selection still succeeds."""
    if not payload.ids:
        return ServerEventBulkResolveOut(updated=0)

    events = db.execute(select(ServerEvent).where(ServerEvent.id.in_(payload.ids))).scalars().all()
    now = datetime.now(UTC)
    updated = 0
    for event in events:
        if event.resolved == payload.resolved:
            continue
        event.resolved = payload.resolved
        if payload.resolved:
            event.resolved_at = now
            event.resolved_by_member_id = current.id
        else:
            event.resolved_at = None
            event.resolved_by_member_id = None
        updated += 1
    db.flush()
    return ServerEventBulkResolveOut(updated=updated)
