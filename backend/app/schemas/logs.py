"""Schemas for the logs read endpoint (cahier §8.10, §18.2, §22.7)."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, field_validator


class LogOut(BaseModel):
    id: uuid.UUID
    actor_member_id: uuid.UUID | None = None
    application_id: uuid.UUID | None = None
    action: str
    resource_type: str
    resource_id: uuid.UUID | None = None
    old_value: dict[str, Any] | None = None
    new_value: dict[str, Any] | None = None
    ip_address: str | None = None
    user_agent: str | None = None
    created_at: datetime
    # Human-readable labels resolved server-side (name/role of the actor, name of the
    # resource). The raw ids above stay available for the log detail view.
    actor_label: str | None = None
    resource_label: str | None = None

    model_config = ConfigDict(from_attributes=True)

    @field_validator("ip_address", mode="before")
    @classmethod
    def _ip_to_str(cls, v: Any) -> Any:
        """Coerce Postgres INET values (IPv4Address/IPv6Address) to plain strings."""
        return str(v) if v is not None else v


class LogFacets(BaseModel):
    """Distinct values present in the log table, for filter autocomplete."""

    actions: list[str]
    resource_types: list[str]
