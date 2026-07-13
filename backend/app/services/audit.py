"""Append-only audit writer (cahier §8.10, §19). Redacts secrets/tokens; never exposes
a delete/update path via the API."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.logging import redact_structure
from app.models import Log

# Recurring events (permission denials, file reads) repeat on every page load / refetch and
# would drown the journal in near-identical rows. ``record_deduped`` keeps the first one and
# drops the repeats for this long: enough to collapse a browsing session, short enough that a
# recurring behaviour still leaves a dated trail.
DEDUP_WINDOW = timedelta(minutes=30)


def _client_ip(request: Request | None) -> str | None:
    if request is None or request.client is None:
        return None
    return request.client.host


def record(
    db: Session,
    *,
    actor_member_id: uuid.UUID | None,
    action: str,
    resource_type: str,
    resource_id: uuid.UUID | None = None,
    old_value: dict[str, Any] | None = None,
    new_value: dict[str, Any] | None = None,
    request: Request | None = None,
    application_id: uuid.UUID | None = None,
) -> Log:
    """Insert an audit entry. Flushes (does not commit) so it joins the caller's
    transaction; the request-scoped ``get_db`` commits at the end.

    Values are redacted before storage. IP / user-agent are captured from ``request``.
    """
    user_agent = request.headers.get("user-agent") if request is not None else None

    entry = Log(
        actor_member_id=actor_member_id,
        application_id=application_id,
        action=action,
        resource_type=resource_type,
        resource_id=resource_id,
        old_value=redact_structure(old_value) if old_value is not None else None,
        new_value=redact_structure(new_value) if new_value is not None else None,
        ip_address=_client_ip(request),
        user_agent=user_agent,
    )
    db.add(entry)
    db.flush()
    return entry


def record_deduped(
    db: Session,
    *,
    actor_member_id: uuid.UUID | None,
    action: str,
    resource_type: str,
    resource_id: uuid.UUID | None = None,
    new_value: dict[str, Any] | None = None,
    request: Request | None = None,
    application_id: uuid.UUID | None = None,
    window: timedelta = DEDUP_WINDOW,
) -> Log | None:
    """Insert an audit entry unless the same actor already produced an identical one within
    ``window``; returns ``None`` when the entry was collapsed into the earlier row.

    For read-type events that a client repeats on its own (a denied page the UI keeps
    polling, a photo re-fetched on every render): the journal keeps *that it happened*, not
    one row per HTTP call. Never use it for mutations — each of those must be traceable.
    """
    payload = redact_structure(new_value) if new_value is not None else None
    stmt = (
        select(Log)
        .where(
            Log.actor_member_id == actor_member_id,
            Log.action == action,
            Log.resource_type == resource_type,
            Log.resource_id == resource_id,
            Log.created_at >= datetime.now(UTC) - window,
        )
        .order_by(Log.created_at.desc())
        .limit(10)
    )
    # ``new_value`` is JSON: compared in Python rather than in SQL, whose JSON equality is
    # backend-specific (JSONB on PostgreSQL, serialized text on the SQLite test database).
    for recent in db.execute(stmt).scalars():
        if recent.new_value == payload:
            return None

    return record(
        db,
        actor_member_id=actor_member_id,
        action=action,
        resource_type=resource_type,
        resource_id=resource_id,
        new_value=new_value,
        request=request,
        application_id=application_id,
    )
