"""SSO hardening: PKCE + session generation on authorization codes, purge indexes

``sso_authorization_codes`` gains:

- ``token_version`` (NOT NULL, ``server_default='1'``): ``members.token_version`` at
  issuance, refused at the exchange once a logout has bumped the member's column — a code
  minted before the logout can no longer open a satellite session (S12). Existing rows get 1,
  the default generation, exactly as the refresh-token rows do.
- ``code_challenge`` (NULL): PKCE S256 (RFC 7636), optional in this phase — a row without a
  challenge exchanges as before (S14). No method column: S256 is the only method accepted
  (validated by ``GET /authorize``), a stored challenge implies it.

``sso_refresh_tokens`` gains the indexes the periodic purge and the rotation chain walk on:
``expires_at``, ``revoked_at``, ``replaced_by_id`` (P1).

Revision ID: 0032_sso_hardening
Revises: 0031_member_hubspot_id_unique
Create Date: 2026-09-14 00:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0032_sso_hardening"
down_revision: str | Sequence[str] | None = "0031_member_hubspot_id_unique"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_REFRESH_INDEXES = ("expires_at", "revoked_at", "replaced_by_id")


def upgrade() -> None:
    op.add_column(
        "sso_authorization_codes",
        sa.Column("token_version", sa.Integer(), nullable=False, server_default="1"),
    )
    op.add_column(
        "sso_authorization_codes",
        sa.Column("code_challenge", sa.String(length=128), nullable=True),
    )
    for column in _REFRESH_INDEXES:
        op.create_index(
            op.f(f"ix_sso_refresh_tokens_{column}"), "sso_refresh_tokens", [column], unique=False
        )


def downgrade() -> None:
    for column in reversed(_REFRESH_INDEXES):
        op.drop_index(op.f(f"ix_sso_refresh_tokens_{column}"), table_name="sso_refresh_tokens")
    op.drop_column("sso_authorization_codes", "code_challenge")
    op.drop_column("sso_authorization_codes", "token_version")
