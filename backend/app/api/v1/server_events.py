"""Server-events router — read-only listing + resolve, for monitoring server-side
incidents (unhandled exceptions, backup failures, background-task errors) from the
admin UI.

The network prefix is "/system-events" (rather than "/errors"/"/logs") to avoid
ad-blocker / privacy filters that block those path substrings; the UI route and
label stay "Erreurs serveur".
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.db import get_db
from app.core.errors import not_found
from app.models import Member, ServerEvent
from app.schemas.common import Paginated
from app.schemas.server_events import ServerEventOut

router = APIRouter(prefix="/system-events", tags=["server-events"])


def _member_label(m: Member) -> str:
    if m.account_type == "functional":
        return m.role or m.email
    full_name = f"{m.first_name or ''} {m.last_name or ''}".strip()
    return full_name or m.email


@router.get("", response_model=Paginated[ServerEventOut])
def list_server_events(
    level: str | None = Query(None, description="Filter by severity (warning/error/critical)."),
    source: str | None = Query(None, description="Filter by source (exception/backup/…)."),
    resolved: bool | None = Query(None, description="Filter by resolved status."),
    date_from: datetime | None = Query(None, description="Only entries created on/after."),
    date_to: datetime | None = Query(None, description="Only entries created on/before."),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("logs.read")),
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
            event_out.resolved_by_label = _member_label(resolvers[e.resolved_by_member_id])
        out_items.append(event_out)

    return Paginated[ServerEventOut](items=out_items, total=total, limit=limit, offset=offset)


@router.patch("/{event_id}/resolve", response_model=ServerEventOut)
def resolve_server_event(
    event_id: uuid.UUID,
    resolved: bool = Query(True, description="Set to false to re-open the incident."),
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("logs.read")),
) -> ServerEventOut:
    event = db.get(ServerEvent, event_id)
    if event is None:
        raise not_found("Événement introuvable.")

    event.resolved = resolved
    if resolved:
        event.resolved_at = datetime.now(timezone.utc)
        event.resolved_by_member_id = current.id
    else:
        event.resolved_at = None
        event.resolved_by_member_id = None
    db.flush()

    out = ServerEventOut.model_validate(event)
    if resolved:
        out.resolved_by_label = _member_label(current)
    return out
