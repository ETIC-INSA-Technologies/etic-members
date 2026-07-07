"""``server_events`` table — server-side error/incident tracking.

Distinct from ``logs`` (the audit trail of user actions): this table records
technical incidents — unhandled exceptions, failed backups, background-task
failures — so administrators can monitor the health of the platform from the UI.

Written by ``app.services.server_events.record`` on its own transaction so an
entry survives even when the request transaction that triggered it is rolled
back. Rows can be marked *resolved* but are never updated/deleted otherwise.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, JSONBType, uuid_pk

# Controlled severity levels, ordered from least to most severe.
SERVER_EVENT_LEVELS = ("warning", "error", "critical")


class ServerEvent(Base):
    __tablename__ = "server_events"

    id: Mapped[uuid.UUID] = uuid_pk()
    # Severity: "warning" | "error" | "critical".
    level: Mapped[str] = mapped_column(String(20), nullable=False, default="error", index=True)
    # Free-form origin, e.g. "exception", "backup", "task", "auth".
    source: Mapped[str] = mapped_column(String(50), nullable=False, index=True)
    # Short human-readable summary.
    message: Mapped[str] = mapped_column(String(500), nullable=False)
    # Long detail: traceback, stderr, etc. (already redacted at write time).
    detail: Mapped[str | None] = mapped_column(Text)
    # Structured context (request path params, job name, counts…).
    context: Mapped[dict[str, Any] | None] = mapped_column(JSONBType)
    # Request coordinates when the event came from an HTTP request.
    http_method: Mapped[str | None] = mapped_column(String(10))
    path: Mapped[str | None] = mapped_column(String(500))
    status_code: Mapped[int | None] = mapped_column(Integer)

    resolved: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resolved_by_member_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("members.id", ondelete="SET NULL")
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )
