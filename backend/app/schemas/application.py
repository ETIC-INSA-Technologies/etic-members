"""Pydantic schemas for satellite application management (cahier §8.8, §8.9, §16.1.1)."""

from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.common import DESCRIPTION_MAX_LENGTH

CODE_PATTERN = r"^[a-z][a-z0-9_]*$"


class ApplicationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str = Field(..., min_length=2, max_length=100, pattern=CODE_PATTERN)
    name: str = Field(..., min_length=1, max_length=255)
    description: str | None = Field(None, max_length=DESCRIPTION_MAX_LENGTH)
    base_url: str | None = Field(None, max_length=2048)
    # SSO: whether the app may send users through /authorize, and the exact callback
    # URIs the codes may be sent to (validated in services/applications.py).
    sso_enabled: bool = False
    redirect_uris: list[str] = Field(default_factory=list, max_length=20)


class ApplicationUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(None, min_length=1, max_length=255)
    description: str | None = Field(None, max_length=DESCRIPTION_MAX_LENGTH)
    base_url: str | None = Field(None, max_length=2048)
    is_active: bool | None = None
    sso_enabled: bool | None = None
    redirect_uris: list[str] | None = Field(None, max_length=20)


class ApplicationResponse(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    description: str | None = None
    base_url: str | None = None
    is_active: bool
    sso_enabled: bool
    redirect_uris: list[str] = Field(default_factory=list)
    # End of the overlap window during which the secret replaced by the last rotation is
    # still accepted (in the past once expired; null before any rotation, after a
    # revocation of the application, and after POST /revoke-previous-secret). The secret
    # itself (or its hash) is never exposed — only the deadline.
    previous_secret_expires_at: datetime | None = None
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)

    @field_validator("redirect_uris", mode="before")
    @classmethod
    def _split_lines(cls, value: object) -> object:
        """The ORM stores the whitelist as one URI per line; expose it as a list."""
        if value is None:
            return []
        if isinstance(value, str):
            return [line.strip() for line in value.splitlines() if line.strip()]
        return value


class ApplicationCreatedResponse(ApplicationResponse):
    """Returned only right after creation or secret rotation: carries the plaintext
    secret ONCE. It is never retrievable again — only ``secret_hash`` is persisted."""

    secret: str


class ApplicationListResponse(BaseModel):
    items: list[ApplicationResponse]


class ApplicationPermissionAttach(BaseModel):
    model_config = ConfigDict(extra="forbid")

    permission_code: str = Field(..., min_length=1, max_length=100)


class ApplicationPermissionActionResponse(BaseModel):
    application_id: uuid.UUID
    permission_code: str
    assigned: bool | None = None
    removed: bool | None = None


class ApplicationPermissionItem(BaseModel):
    code: str
    name: str
    description: str | None = None
    is_system: bool

    model_config = ConfigDict(from_attributes=True)


class ApplicationPermissionsResponse(BaseModel):
    # Codes explicitly attached (``application_permissions``): the app's scopes beyond its
    # own prefix — M2M routes they open, and other-prefix codes it may see on its users.
    items: list[ApplicationPermissionItem]
    # Codes under the app's own prefix (``<code>.…``): visible to it without any link.
    own: list[ApplicationPermissionItem]
