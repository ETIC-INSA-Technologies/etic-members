"""Append-only audit writer (cahier §8.10, §19). Redacts secrets/tokens; never exposes
a delete/update path via the API."""

from __future__ import annotations

import time
import uuid
from collections.abc import Hashable
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import Request
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.core.logging import redact_structure
from app.models import Log

# Recurring events (permission denials, file reads) repeat on every page load / refetch and
# would drown the journal in near-identical rows. ``record_deduped`` keeps the first one and
# drops the repeats for this long: enough to collapse a browsing session, short enough that a
# recurring behaviour still leaves a dated trail.
DEDUP_WINDOW = timedelta(minutes=30)

# Routine traces of satellite traffic (rights reads, directory reads, token refreshes) are
# written at most once per key and per ``THROTTLE_WINDOW``: the journal keeps « this app
# used this member's session / read this today », not a request rate.
THROTTLE_WINDOW = timedelta(hours=24)

# throttle key -> ``time.monotonic()`` of the last row COMMITTED for it by THIS process.
# Beyond this many keys, expired ones are swept on the next write (bounded by members x
# applications in practice, the sweep only guards against an unexpected key explosion).
_throttled_at: dict[Hashable, float] = {}
_THROTTLE_SWEEP_THRESHOLD = 10_000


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


def record_throttled(
    db: Session,
    *,
    throttle_key: Hashable,
    window: timedelta = THROTTLE_WINDOW,
    actor_member_id: uuid.UUID | None,
    action: str,
    resource_type: str,
    resource_id: uuid.UUID | None = None,
    new_value: dict[str, Any] | None = None,
    request: Request | None = None,
    application_id: uuid.UUID | None = None,
) -> Log | None:
    """Insert an audit entry unless this process already committed one for ``throttle_key``
    within ``window``; returns ``None`` when throttled.

    For the hot satellite paths (authz, directory, refresh) where :func:`record_deduped`
    does not fit: it SELECTs ``logs`` on every call and only compares the payload of the
    last 10 matching rows, so once more than 10 members (or token families) share the same
    SQL key within the window it stops collapsing anything. Here the key is exact and
    nothing is read. Per process and lost on restart: at worst one more row, never one
    fewer. ``throttle_key`` must identify the trace completely (action included).

    Stamped once the row is COMMITTED: a request that fails later rolls its row back, and
    stamping up front would silence the trace for a whole window without a single row.
    """
    now = time.monotonic()
    seconds = window.total_seconds()
    last = _throttled_at.get(throttle_key)
    if last is not None and now - last < seconds:
        return None

    if len(_throttled_at) > _THROTTLE_SWEEP_THRESHOLD:
        for key, stamped in list(_throttled_at.items()):
            if now - stamped >= seconds:
                _throttled_at.pop(key, None)

    def _stamp(_session: Session) -> None:
        _throttled_at[throttle_key] = time.monotonic()

    event.listen(db, "after_commit", _stamp, once=True)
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


def reset_throttle() -> None:
    """Forget every throttle stamp (tests: the state is process-global)."""
    _throttled_at.clear()
