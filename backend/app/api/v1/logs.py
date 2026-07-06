"""Logs router (cahier §18.2, §22.7) — read-only, paginated, filterable.

Append-only: there is no update/delete endpoint. Values are already redacted at write
time by ``services/audit.record`` (app/services/audit.py, owned by Agent A).
"""

from __future__ import annotations

import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.db import get_db
from app.models import Log, Member
from app.schemas.logs import LogOut
from app.schemas.common import Paginated

# NB: network path stays "/audit-logs" (not "/logs") to avoid ad-blocker / privacy
# filters that block request paths containing "/logs". The UI page route and label
# remain "Logs"; only this backend prefix and the frontend fetch path differ.
router = APIRouter(prefix="/audit-logs", tags=["logs"])


@router.get("", response_model=Paginated[LogOut])
def list_logs(
    action: str | None = Query(None, description="Filter by exact action code."),
    resource_type: str | None = Query(None, description="Filter by resource type."),
    actor_member_id: uuid.UUID | None = Query(None, description="Filter by acting member."),
    date_from: datetime | None = Query(None, description="Only entries created on/after."),
    date_to: datetime | None = Query(None, description="Only entries created on/before."),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("logs.read")),
) -> Paginated[LogOut]:
    stmt = select(Log)
    if action:
        stmt = stmt.where(Log.action == action)
    if resource_type:
        stmt = stmt.where(Log.resource_type == resource_type)
    if actor_member_id:
        stmt = stmt.where(Log.actor_member_id == actor_member_id)
    if date_from:
        stmt = stmt.where(Log.created_at >= date_from)
    if date_to:
        stmt = stmt.where(Log.created_at <= date_to)

    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()

    items = (
        db.execute(stmt.order_by(Log.created_at.desc()).limit(limit).offset(offset))
        .scalars()
        .all()
    )

    return Paginated[LogOut](
        items=[LogOut.model_validate(i) for i in items],
        total=total,
        limit=limit,
        offset=offset,
    )
