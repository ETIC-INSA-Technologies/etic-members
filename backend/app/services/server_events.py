"""Recorder for server-side incidents (unhandled exceptions, backup failures,
background-task errors).

Unlike the audit writer (``services/audit.py``), this records on its **own**
short-lived session and commits immediately. That matters because the most
common caller is the global exception handler: at that point the request's own
transaction is about to be rolled back, so writing the incident there would lose
it. An independent session sidesteps that, and its own try/except guarantees a
failure to persist the incident never masks the original error.

Sensitive substrings are redacted with the same rules as the logging filter.
"""

from __future__ import annotations

import uuid
from typing import Any

from app.core.db import SessionLocal
from app.core.logging import get_logger, redact, redact_structure
from app.models import ServerEvent
from app.models.server_event import SERVER_EVENT_LEVELS

logger = get_logger("app.server_events")


def record(
    *,
    source: str,
    message: str,
    level: str = "error",
    detail: str | None = None,
    context: dict[str, Any] | None = None,
    http_method: str | None = None,
    path: str | None = None,
    status_code: int | None = None,
) -> uuid.UUID | None:
    """Persist a server incident and return its id (or ``None`` if persistence
    itself failed — never raises).

    Callers: the global exception handlers, and any background job (e.g. a backup
    task) that wants an incident visible in the admin UI::

        server_events.record(
            level="critical", source="backup",
            message="Sauvegarde quotidienne échouée",
            detail=str(exc),
        )
    """
    if level not in SERVER_EVENT_LEVELS:
        level = "error"

    db = SessionLocal()
    try:
        event = ServerEvent(
            level=level,
            source=source,
            message=redact(message)[:500],
            detail=redact(detail) if detail is not None else None,
            context=redact_structure(context) if context is not None else None,
            http_method=http_method,
            path=path,
            status_code=status_code,
        )
        db.add(event)
        db.commit()
        return event.id
    except Exception:  # persisting the incident must never mask the real error
        db.rollback()
        logger.exception("Failed to persist server event (source=%s)", source)
        return None
    finally:
        db.close()
