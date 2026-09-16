"""Pydantic schemas for group endpoints (cahier §13, §14.5, §14.6, §17.1)."""

from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.common import DESCRIPTION_MAX_LENGTH

# snake_case, must start with a letter (cahier §13.2: "préférer le snake_case").
CODE_PATTERN = r"^[a-z][a-z0-9_]*$"


class GroupCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str = Field(..., min_length=2, max_length=100, pattern=CODE_PATTERN)
    name: str = Field(..., min_length=1, max_length=255)
    description: str | None = Field(None, max_length=DESCRIPTION_MAX_LENGTH)


class GroupUpdate(BaseModel):
    """``code`` is immutable after creation (cahier §13.3) — intentionally absent from this
    schema. ``extra="forbid"`` rejects any attempt to send it (or any other unknown field)
    with a 422 rather than silently ignoring it.

    ``is_system`` may only actually be changed by an actor holding the special
    ``eticmembers.critical.manage`` authorization (cahier §13.3, §18.3) — enforced in
    ``services/groups.py``.
    """

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(None, min_length=1, max_length=255)
    description: str | None = Field(None, max_length=DESCRIPTION_MAX_LENGTH)
    is_system: bool | None = None


class GroupResponse(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    description: str | None = None
    is_system: bool
    # Groupe indispensable à l'application (constants.CORE_GROUP_CODES, i.e. le groupe
    # superadministrateur) : jamais supprimable, tag critique inamovible, permission `*`
    # indétachable — même pour un superadministrateur.
    is_core: bool = False
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class GroupListResponse(BaseModel):
    items: list[GroupResponse]


class GroupDeleteResponse(BaseModel):
    id: uuid.UUID
    deleted: bool = True


class GroupPermissionAttach(BaseModel):
    model_config = ConfigDict(extra="forbid")

    permission_code: str = Field(..., min_length=1, max_length=100)


class GroupPermissionAssignResponse(BaseModel):
    group_id: uuid.UUID
    permission_code: str
    assigned: bool = True


class GroupPermissionRemoveResponse(BaseModel):
    group_id: uuid.UUID
    permission_code: str
    removed: bool = True


class MemberBrief(BaseModel):
    """Minimal member projection for admin group-member views (cahier §17.1). Defined here
    (rather than reused from schemas/member.py, owned by Agent B) to keep this router
    self-contained regardless of the other agent's schedule."""

    id: uuid.UUID
    email: str
    first_name: str | None = None
    last_name: str | None = None
    status: str

    model_config = ConfigDict(from_attributes=True)


class GroupMembersResponse(BaseModel):
    items: list[MemberBrief]


class PermissionBrief(BaseModel):
    id: uuid.UUID
    code: str
    name: str

    model_config = ConfigDict(from_attributes=True)


class GroupPermissionsResponse(BaseModel):
    items: list[PermissionBrief]
