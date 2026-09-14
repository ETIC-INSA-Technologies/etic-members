"""``applications`` table (cahier §8.8).

Deviation from cahier §8: ``secret_hash`` (and the ``previous_secret_*`` pair) are added to
support backend-to-backend satellite authentication (cahier §16.1.1 requires an application
auth mechanism, but §8.8 does not list a secret field). Verification lives in
``auth/satellite.py``.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, uuid_pk


class Application(Base, TimestampMixin):
    __tablename__ = "applications"

    id: Mapped[uuid.UUID] = uuid_pk()
    code: Mapped[str] = mapped_column(String(100), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    base_url: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    # SHA-256 hex digest of the app's shared secret.
    secret_hash: Mapped[str | None] = mapped_column(String(64))
    # Rotation with overlap: the secret replaced by the last rotation, still accepted until
    # ``previous_secret_expires_at`` (services/applications.rotate_secret). One at a time —
    # a new rotation overwrites it; revocation clears it.
    previous_secret_hash: Mapped[str | None] = mapped_column(String(64))
    previous_secret_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # SSO: whether this application may send users through the /authorize flow. A pure
    # API-consumer app keeps it off; it is not implied by having a secret.
    sso_enabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Whitelisted SSO callback URIs, one per line, compared EXACTLY (no prefix match —
    # see services/sso.py). ``base_url`` stays documentary and plays no role in SSO.
    redirect_uris: Mapped[str | None] = mapped_column(Text)

    permission_links: Mapped[list[ApplicationPermission]] = relationship(  # noqa: F821
        back_populates="application", cascade="all, delete-orphan"
    )

    @property
    def redirect_uri_list(self) -> list[str]:
        """The whitelisted SSO callback URIs as a list."""
        if not self.redirect_uris:
            return []
        return [line.strip() for line in self.redirect_uris.splitlines() if line.strip()]
