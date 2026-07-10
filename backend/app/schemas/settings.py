"""Schemas for the application-settings endpoints (``/settings``).

The values mirror ``app.services.app_settings.REGISTRY``. ``SettingsOut`` exposes both
the effective values and their ``.env`` defaults so the admin UI can show "défaut : …"
next to each field. ``SettingsUpdate`` is a partial update — every field optional.
"""

from __future__ import annotations

from pydantic import BaseModel, Field

from app.core.constants import MAX_MANDATE_YEAR, MIN_MANDATE_YEAR


class SettingsValues(BaseModel):
    db_backup_max_count: int = Field(..., ge=1)
    media_backup_max_count: int = Field(..., ge=1)
    db_backup_cron: str
    media_backup_cron: str
    # Mandate changeover day (MM-DD): the date a new mandate year starts.
    mandate_changeover: str
    # First mandate year offered in the dropdown, as its starting year (e.g. 2010).
    mandate_start_year: int = Field(..., ge=MIN_MANDATE_YEAR, le=MAX_MANDATE_YEAR)
    # Upload caps, in bytes. The per-file caps must stay <= max_request_body_bytes,
    # which the ASGI middleware enforces before any per-file check runs.
    max_photo_size_bytes: int = Field(..., ge=1024)
    max_membership_form_size_bytes: int = Field(..., ge=1024)
    max_request_body_bytes: int = Field(..., ge=1024)


class SettingsOut(SettingsValues):
    # The .env defaults for the same fields, so the UI can display them as hints.
    defaults: SettingsValues


class SettingsUpdate(BaseModel):
    db_backup_max_count: int | None = Field(None, ge=1)
    media_backup_max_count: int | None = Field(None, ge=1)
    db_backup_cron: str | None = None
    media_backup_cron: str | None = None
    mandate_changeover: str | None = None
    mandate_start_year: int | None = Field(None, ge=MIN_MANDATE_YEAR, le=MAX_MANDATE_YEAR)
    max_photo_size_bytes: int | None = Field(None, ge=1024)
    max_membership_form_size_bytes: int | None = Field(None, ge=1024)
    max_request_body_bytes: int | None = Field(None, ge=1024)
