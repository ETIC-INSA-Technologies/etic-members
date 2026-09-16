"""Schemas for the positions ("postes") admin endpoints (cahier §17)."""

from __future__ import annotations

import re
import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.constants import MANDATE_TYPE_LABELS
from app.schemas.common import DESCRIPTION_MAX_LENGTH

_CODE_RE = re.compile(r"^[a-z0-9_]+$")


def _validate_category(v: str) -> str:
    if v not in MANDATE_TYPE_LABELS:
        raise ValueError(
            f"Catégorie inconnue. Valeurs autorisées : {', '.join(MANDATE_TYPE_LABELS)}."
        )
    return v


class PositionOut(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    description: str | None = None
    category: str
    # Code of the pole this position belongs to (moved here from the mandate).
    pole: str
    # Derived from ``category`` (hidden field, exposed read-only for the UI badge).
    is_board: bool
    # Derived, read-only: true while the position grants at least one critical group.
    is_critical: bool
    # Codes of the groups this position mandatorily grants to its holder.
    groups: list[str] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class PositionListResponse(BaseModel):
    items: list[PositionOut]


class PositionCreate(BaseModel):
    code: str = Field(..., min_length=1, max_length=100)
    name: str = Field(..., min_length=1, max_length=255)
    description: str | None = Field(None, max_length=DESCRIPTION_MAX_LENGTH)
    category: str = Field(..., min_length=1, max_length=50)
    pole: str = Field(..., min_length=1, max_length=100)
    groups: list[str] = Field(default_factory=list)

    @field_validator("code")
    @classmethod
    def validate_code(cls, v: str) -> str:
        v = v.strip().lower()
        if not _CODE_RE.match(v):
            raise ValueError(
                "Le code du poste doit être en snake_case (minuscules, chiffres, underscores)."
            )
        return v

    @field_validator("category")
    @classmethod
    def validate_category(cls, v: str) -> str:
        return _validate_category(v)


class PositionUpdate(BaseModel):
    """The ``code`` is immutable; every other field replaces the position's value. ``groups``
    replaces the full set of mandatory groups."""

    name: str = Field(..., min_length=1, max_length=255)
    description: str | None = Field(None, max_length=DESCRIPTION_MAX_LENGTH)
    category: str = Field(..., min_length=1, max_length=50)
    pole: str = Field(..., min_length=1, max_length=100)
    groups: list[str] = Field(default_factory=list)

    @field_validator("category")
    @classmethod
    def validate_category(cls, v: str) -> str:
        return _validate_category(v)
