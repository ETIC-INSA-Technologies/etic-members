"""Audit-logs router (cahier §18.2, §22.7) — read-only, paginated, filterable.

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
from app.models import AuditLog, Member
from app.schemas.audit import AuditLogOut
from app.schemas.common import Paginated

router = APIRouter(prefix="/audit-logs", tags=["audit"])


@router.get("", response_model=Paginated[AuditLogOut])
def list_audit_logs(
    action: str | None = Query(None, description="Filter by exact action code."),
    resource_type: str | None = Query(None, description="Filter by resource type."),
    actor_member_id: uuid.UUID | None = Query(None, description="Filter by acting member."),
    date_from: datetime | None = Query(None, description="Only entries created on/after."),
    date_to: datetime | None = Query(None, description="Only entries created on/before."),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("audit.read")),
) -> Paginated[AuditLogOut]:
    stmt = select(AuditLog)
    if action:
        stmt = stmt.where(AuditLog.action == action)
    if resource_type:
        stmt = stmt.where(AuditLog.resource_type == resource_type)
    if actor_member_id:
        stmt = stmt.where(AuditLog.actor_member_id == actor_member_id)
    if date_from:
        stmt = stmt.where(AuditLog.created_at >= date_from)
    if date_to:
        stmt = stmt.where(AuditLog.created_at <= date_to)

    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()

    items = (
        db.execute(stmt.order_by(AuditLog.created_at.desc()).limit(limit).offset(offset))
        .scalars()
        .all()
    )

    return Paginated[AuditLogOut](
        items=[AuditLogOut.model_validate(i) for i in items],
        total=total,
        limit=limit,
        offset=offset,
    )
