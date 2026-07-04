"""Append-only audit writer (cahier §8.10, §19). Redacts secrets/tokens; never exposes
a delete/update path via the API."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import Request
from sqlalchemy.orm import Session

from app.models import AuditLog

# Keys whose values must be masked inside old_value / new_value payloads.
_SENSITIVE_KEYS = {
    "secret",
    "secret_hash",
    "client_secret",
    "password",
    "token",
    "id_token",
    "access_token",
    "refresh_token",
    "authorization",
    "session_secret",
    "internal_jwt_secret",
    "api_key",
    "apikey",
}
_REDACTED = "[REDACTED]"


def _redact(value: Any) -> Any:
    """Recursively mask sensitive keys in dict/list structures."""
    if isinstance(value, dict):
        return {
            k: (_REDACTED if k.lower() in _SENSITIVE_KEYS else _redact(v)) for k, v in value.items()
        }
    if isinstance(value, list):
        return [_redact(v) for v in value]
    return value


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
) -> AuditLog:
    """Insert an audit entry. Flushes (does not commit) so it joins the caller's
    transaction; the request-scoped ``get_db`` commits at the end.

    Values are redacted before storage. IP / user-agent are captured from ``request``.
    """
    user_agent = request.headers.get("user-agent") if request is not None else None

    entry = AuditLog(
        actor_member_id=actor_member_id,
        application_id=application_id,
        action=action,
        resource_type=resource_type,
        resource_id=resource_id,
        old_value=_redact(old_value) if old_value is not None else None,
        new_value=_redact(new_value) if new_value is not None else None,
        ip_address=_client_ip(request),
        user_agent=user_agent,
    )
    db.add(entry)
    db.flush()
    return entry
