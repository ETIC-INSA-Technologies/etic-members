"""Schemas for the poles admin endpoints (cahier §17.1)."""

from __future__ import annotations

import re
import uuid

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.common import DESCRIPTION_MAX_LENGTH

_CODE_RE = re.compile(r"^[a-z0-9_]+$")


class PoleOut(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    description: str | None = None
    is_system: bool

    model_config = ConfigDict(from_attributes=True)


class PoleListResponse(BaseModel):
    items: list[PoleOut]


class PoleCreate(BaseModel):
    code: str = Field(..., min_length=1, max_length=100)
    name: str = Field(..., min_length=1, max_length=255)
    description: str | None = Field(None, max_length=DESCRIPTION_MAX_LENGTH)

    @field_validator("code")
    @classmethod
    def validate_code(cls, v: str) -> str:
        v = v.strip().lower()
        if not _CODE_RE.match(v):
            raise ValueError(
                "Le code du pôle doit être en snake_case (minuscules, chiffres, underscores)."
            )
        return v


class PoleUpdate(BaseModel):
    """Only the label (``name``) and description can be edited; ``code`` is immutable."""

    name: str = Field(..., min_length=1, max_length=255)
    description: str | None = Field(None, max_length=DESCRIPTION_MAX_LENGTH)
