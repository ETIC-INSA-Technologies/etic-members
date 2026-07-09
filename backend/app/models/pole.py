"""``poles`` table — admin-manageable controlled list of poles (ARCHITECTURE.md §7).

Poles organise members and are distinct from permission groups (cahier §17.1). Initial
values: marketing, SI, commercial, trésorerie, présidence, performance.

A pole is referenced by the *positions* it contains (``positions.pole_id``); a mandate
reaches its pole through the position it points at, never directly.
"""

from __future__ import annotations

import uuid

from sqlalchemy import Boolean, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, uuid_pk


class Pole(Base, TimestampMixin):
    __tablename__ = "poles"

    id: Mapped[uuid.UUID] = uuid_pk()
    # Stable snake_case code, exposed by the API and shown in the admin UI.
    code: Mapped[str] = mapped_column(String(100), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    is_system: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
