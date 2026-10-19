"""``app_settings`` table — admin-overridable application settings (key/value).

Holds the *live* value of settings an administrator can change from the "Paramètres"
page (permission ``eticmembers.settings.manage``) without a redeploy: backup retention
counts and CRON cadences (database and media), the mandate-year boundary date and first
mandate year, and upload size caps (``REGISTRY`` in ``app.services.app_settings``).
Only overridden keys are stored — a key absent from this table means "use the ``.env`` default" (see
``app.core.config.Settings`` and ``app.services.app_settings``). Values are stored as
plain strings and coerced to their real type by the settings registry.
"""

from __future__ import annotations

from sqlalchemy import String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin


class AppSetting(Base, TimestampMixin):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    value: Mapped[str] = mapped_column(Text, nullable=False)
