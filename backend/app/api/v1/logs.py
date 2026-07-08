"""Logs router (cahier §18.2, §22.7) — read-only, paginated, filterable.

Append-only: there is no update/delete endpoint. Values are already redacted at write
time by ``services/audit.record`` (app/services/audit.py, owned by Agent A).
"""

from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.db import get_db
from app.models import Application, Group, Log, Mandate, Member, Permission, Pole
from app.schemas.common import Paginated
from app.schemas.logs import LogFacets, LogOut

# NB: network path stays "/audit-logs" (not "/logs") to avoid ad-blocker / privacy
# filters that block request paths containing "/logs". The UI page route and label
# remain "Logs"; only this backend prefix and the frontend fetch path differ.
router = APIRouter(prefix="/audit-logs", tags=["logs"])


def _member_label(m: Member) -> str:
    """Display name for a member: "Prénom Nom" for a person, the role for a
    functional account, falling back to the email when nothing else is set."""
    if m.account_type == "functional":
        return m.role or m.email
    full_name = f"{m.first_name or ''} {m.last_name or ''}".strip()
    return full_name or m.email


# resource_type -> (model, function building a label from a row).
_RESOURCE_LABELERS: dict[str, tuple[type, Any]] = {
    "member": (Member, _member_label),
    "group": (Group, lambda g: g.name),
    "permission": (Permission, lambda p: p.name),
    "pole": (Pole, lambda p: p.name),
    "application": (Application, lambda a: a.name),
    "mandate": (Mandate, lambda m: f"{m.position.name} ({m.mandate_year})"),
}


def _resolve_labels(db: Session, logs: list[Log]) -> tuple[dict, dict]:
    """Batch-resolve actor and resource ids to human-readable labels for a page of
    logs. Returns (actor_labels, resource_labels) keyed by (kind/type, id)."""
    # Actors: members and applications acting on their own behalf.
    member_ids = {log.actor_member_id for log in logs if log.actor_member_id}
    app_ids = {log.application_id for log in logs if log.application_id}

    # Resources: group ids to fetch per resource_type.
    ids_by_type: dict[str, set] = defaultdict(set)
    for log in logs:
        if log.resource_id and log.resource_type in _RESOURCE_LABELERS:
            ids_by_type[log.resource_type].add(log.resource_id)
    # Members/applications referenced as resources can reuse the actor batch.
    member_ids |= ids_by_type.get("member", set())
    app_ids |= ids_by_type.get("application", set())

    members = (
        {m.id: m for m in db.execute(select(Member).where(Member.id.in_(member_ids))).scalars()}
        if member_ids
        else {}
    )
    apps = (
        {
            a.id: a
            for a in db.execute(select(Application).where(Application.id.in_(app_ids))).scalars()
        }
        if app_ids
        else {}
    )

    actor_labels: dict = {}
    for mid, m in members.items():
        actor_labels[("member", mid)] = _member_label(m)
    for aid, a in apps.items():
        actor_labels[("application", aid)] = a.name

    resource_labels: dict = {}
    for rtype, ids in ids_by_type.items():
        model, labeler = _RESOURCE_LABELERS[rtype]
        if rtype == "member":
            rows = members
        elif rtype == "application":
            rows = apps
        else:
            rows = {r.id: r for r in db.execute(select(model).where(model.id.in_(ids))).scalars()}
        for rid in ids:
            row = rows.get(rid)
            if row is not None:
                resource_labels[(rtype, rid)] = labeler(row)

    return actor_labels, resource_labels


@router.get("/facets", response_model=LogFacets)
def log_facets(
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.logs.read")),
) -> LogFacets:
    """Distinct action codes and resource types actually present in the log table,
    used to power the autocomplete suggestions on the logs filters."""
    actions = (
        db.execute(select(Log.action).distinct().order_by(Log.action)).scalars().all()
    )
    resource_types = (
        db.execute(select(Log.resource_type).distinct().order_by(Log.resource_type))
        .scalars()
        .all()
    )
    return LogFacets(actions=list(actions), resource_types=list(resource_types))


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
    current: Member = Depends(require_permission("eticmembers.logs.read")),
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

    actor_labels, resource_labels = _resolve_labels(db, list(items))

    out_items = []
    for i in items:
        log_out = LogOut.model_validate(i)
        if i.actor_member_id and ("member", i.actor_member_id) in actor_labels:
            log_out.actor_label = actor_labels[("member", i.actor_member_id)]
        elif i.application_id:
            log_out.actor_label = actor_labels.get(("application", i.application_id))
        if i.resource_id:
            log_out.resource_label = resource_labels.get((i.resource_type, i.resource_id))
        out_items.append(log_out)

    return Paginated[LogOut](
        items=out_items,
        total=total,
        limit=limit,
        offset=offset,
    )
