"""Schemas for the server-events (server error monitoring) endpoints."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict


class ServerEventOut(BaseModel):
    id: uuid.UUID
    level: str
    source: str
    message: str
    detail: str | None = None
    context: dict[str, Any] | None = None
    http_method: str | None = None
    path: str | None = None
    status_code: int | None = None
    resolved: bool
    resolved_at: datetime | None = None
    resolved_by_member_id: uuid.UUID | None = None
    resolved_by_label: str | None = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)
