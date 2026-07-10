"""``sso_authorization_codes`` table — one-time codes bridging the SSO redirect.

A row is created by ``POST /api/v1/auth/sso/authorize`` (browser side, authenticated as a
member) and consumed once by ``POST /api/ext/v1/sso/token`` (satellite backend, authenticated
as an application). Only the SHA-256 of the code is stored: a DB read never yields a usable
code. Rows live ``SSO_CODE_TTL_SECONDS`` and are single-use — the exchange claims the row
atomically (``UPDATE … WHERE used_at IS NULL``) so two concurrent exchanges cannot both win,
whatever the number of API workers. Spent/expired rows are purged opportunistically at the
next exchange (see services/sso.py); no cron needed.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, Text, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, uuid_pk


class SsoAuthorizationCode(Base, TimestampMixin):
    __tablename__ = "sso_authorization_codes"

    id: Mapped[uuid.UUID] = uuid_pk()
    # SHA-256 hex of the plaintext code handed to the browser; the plaintext is never stored.
    code_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    application_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("applications.id", ondelete="CASCADE"), nullable=False, index=True
    )
    member_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("members.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # The exact redirect URI the code was issued for; the exchange must present the same one.
    redirect_uri: Mapped[str] = mapped_column(Text, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
