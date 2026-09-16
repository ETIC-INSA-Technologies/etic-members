"""Pydantic schemas for permission endpoints (cahier §14)."""

from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.common import DESCRIPTION_MAX_LENGTH

# "{app}.ressource.action" convention (cahier §8.4, §14.2) : le premier segment est le
# code de l'application propriétaire (ex. "eticmembers.members.read", "eticdocs.read").
# Le préfixe est validé contre les applications déclarées dans services/permissions.py.
CODE_PATTERN = r"^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$"


class PermissionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str = Field(..., min_length=3, max_length=100, pattern=CODE_PATTERN)
    name: str = Field(..., min_length=1, max_length=255)
    description: str | None = Field(None, max_length=DESCRIPTION_MAX_LENGTH)
    scope: str | None = Field(None, max_length=100)


class PermissionUpdate(BaseModel):
    """``code`` is immutable after creation (cahier §14.3). ``is_system`` may only be
    actually changed by an actor holding the special ``eticmembers.critical.manage`` authorization
    (cahier §18.3) — enforced in ``services/permissions.py``."""

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(None, min_length=1, max_length=255)
    description: str | None = Field(None, max_length=DESCRIPTION_MAX_LENGTH)
    scope: str | None = Field(None, max_length=100)
    is_system: bool | None = None


class PermissionResponse(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    description: str | None = None
    scope: str | None = None
    is_system: bool
    # Permission câblée dans le code de l'application (constants.CORE_PERMISSION_CODES) :
    # jamais supprimable, tag critique inamovible — même pour un superadministrateur.
    is_core: bool = False
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class PermissionListResponse(BaseModel):
    items: list[PermissionResponse]
    total: int = 0
    limit: int = 0
    offset: int = 0


class PermissionDeleteResponse(BaseModel):
    id: uuid.UUID
    deleted: bool = True


class PermissionPrefixesResponse(BaseModel):
    """Préfixes d'application valides pour les codes de permission (eticmembers + codes
    des applications déclarées). Alimente le filtre par application côté admin."""

    items: list[str]
