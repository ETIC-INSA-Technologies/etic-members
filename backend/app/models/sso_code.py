"""``sso_authorization_codes`` table — one-time codes bridging the SSO redirect.

A row is created by ``GET /api/v1/auth/sso/authorize`` (a browser navigation, the session
read from the SSO cookie) and consumed once by ``POST /api/ext/v1/sso/token`` (satellite
backend, authenticated as an application). Only the SHA-256 of the code is stored: a DB read
never yields a usable code. Rows live ``SSO_CODE_TTL_SECONDS`` and are single-use — the
exchange claims the row atomically (``UPDATE … WHERE used_at IS NULL``) so two concurrent
exchanges cannot both win, whatever the number of API workers.

Two things are frozen on the row at issuance and checked at the exchange:

- ``token_version``: the member's session generation. A logout between the redirect and
  the exchange bumps ``members.token_version``, and the code then no longer opens a
  satellite session — same rule as the refresh tokens.
- ``code_challenge`` (PKCE S256, RFC 7636, optional in this phase): when present, the
  exchange must carry the matching ``code_verifier``. A stolen code alone is worthless.

Spent/expired rows are swept by the periodic purge (services/sso.py ``purge_stale``).
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text, Uuid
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
    # ``members.token_version`` at issuance; a mismatch at the exchange means "logged out".
    token_version: Mapped[int] = mapped_column(Integer, nullable=False, server_default="1")
    # PKCE: base64url(SHA-256(code_verifier)) without padding. No method column: S256 is the
    # only one accepted (checked by GET /authorize), so a challenge on the row implies it.
    code_challenge: Mapped[str | None] = mapped_column(String(128))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
