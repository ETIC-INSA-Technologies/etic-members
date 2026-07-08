"""Schemas for the application-settings endpoints (``/settings``).

The values mirror ``app.services.app_settings.REGISTRY``. ``SettingsOut`` exposes both
the effective values and their ``.env`` defaults so the admin UI can show "défaut : …"
next to each field. ``SettingsUpdate`` is a partial update — every field optional.
"""

from __future__ import annotations

from pydantic import BaseModel, Field


class SettingsValues(BaseModel):
    db_backup_max_count: int = Field(..., ge=1)
    media_backup_max_count: int = Field(..., ge=1)
    db_backup_cron: str
    media_backup_cron: str
    # Mandate changeover day (MM-DD): the date a new mandate year starts.
    mandate_changeover: str


class SettingsOut(SettingsValues):
    # The .env defaults for the same fields, so the UI can display them as hints.
    defaults: SettingsValues


class SettingsUpdate(BaseModel):
    db_backup_max_count: int | None = Field(None, ge=1)
    media_backup_max_count: int | None = Field(None, ge=1)
    db_backup_cron: str | None = None
    media_backup_cron: str | None = None
    mandate_changeover: str | None = None
