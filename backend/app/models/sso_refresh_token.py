"""``sso_refresh_tokens`` table — the stateful half of a satellite session.

The access token handed out by ``POST /api/ext/v1/sso/token`` stays a stateless one-hour
JWT (auth/app_tokens.py): introspection is its revocation point and that property is kept.
What this table adds is the **duration** half of OAuth2: an opaque refresh token, stored
hashed (SHA-256 via ``satellite.hash_secret``, never the plaintext), whose only purpose is
to obtain a new access token server-to-server, without sending the user back through the
browser every hour.

One row per refresh token, chained by rotation:

- ``family_id`` is shared by every token descended from one code exchange. Revoking a
  family (``revoked_at``) kills the whole chain at once.
- ``used_at`` / ``replaced_by_id`` record a rotation: a used token is kept (not deleted)
  until the family expires, so that re-presenting it later can be recognised as a replay
  (services/sso.py: reuse outside the grace window revokes the family).
- ``token_version`` snapshots ``members.token_version`` at issuance: a logout or a
  disablement (which bump it) makes every refresh of the family fail.
- ``expires_at`` is the family's ABSOLUTE expiry (inherited across rotations): a satellite
  session never outlives ``SSO_REFRESH_TOKEN_TTL_SECONDS`` from the initial login.

Expired and long-revoked rows are swept by the periodic purge (services/sso.py
``purge_stale``, run from the hourly maintenance task), like the authorization codes —
hence the indexes on ``expires_at`` / ``revoked_at``; ``replaced_by_id`` is indexed for the
rotation chain walk (grace-window replay).
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, uuid_pk


class SsoRefreshToken(Base):
    __tablename__ = "sso_refresh_tokens"

    id: Mapped[uuid.UUID] = uuid_pk()
    # SHA-256 hex of the plaintext token handed to the satellite; the plaintext is never stored.
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    application_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("applications.id", ondelete="CASCADE"), nullable=False, index=True
    )
    member_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("members.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # Shared by the whole rotation chain born from one code exchange.
    family_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, index=True)
    # ``members.token_version`` at issuance; a mismatch at refresh time means "logged out".
    token_version: Mapped[int] = mapped_column(Integer, nullable=False)
    issued_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    # Absolute expiry of the family (not extended by rotation).
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, index=True
    )
    # Set when the token was consumed by a refresh; the successor is ``replaced_by_id``.
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    replaced_by_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("sso_refresh_tokens.id", ondelete="SET NULL"), index=True
    )
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
