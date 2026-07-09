"""Append-only audit writer (cahier §8.10, §19). Redacts secrets/tokens; never exposes
a delete/update path via the API."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import Request
from sqlalchemy.orm import Session

from app.core.logging import redact_structure
from app.models import Log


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
