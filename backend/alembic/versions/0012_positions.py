"""introduce ``positions`` ("postes") and point mandates at them

Creates the ``positions`` and ``position_groups`` tables, backfills a position per distinct
``(type, role)`` pair found in ``mandates``, repoints every mandate to its position via a new
``position_id`` FK, then drops the now-redundant ``mandates.type`` / ``mandates.role`` columns.
The controlled category (formerly ``mandates.type``) lives on ``positions.category`` and drives
the derived ``positions.is_board`` flag.

Revision ID: 0012_positions
Revises: 0011_app_settings
Create Date: 2026-07-08 00:00:00.000000
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0012_positions"
down_revision: str | None = "0011_app_settings"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Categories whose holder sits on the board (mirror of app.core.constants.BOARD_CATEGORIES).
_BOARD_CATEGORIES = {"president", "secretary_general", "treasurer", "board"}

# Canonical codes for the controlled categories, matching the seed (seeds/seed_rbac.py) so a
# later re-seed reuses these rows instead of creating duplicates.
_CANONICAL_CODE = {
    "president": "president",
    "treasurer": "tresorier",
    "secretary_general": "secretaire_general",
    "board": "conseil_administration",
    "member": "membre",
}


def _slug(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", (text or "").lower()).strip("_")
    return slug or "poste"


def upgrade() -> None:
    op.create_table(
        "positions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("code", sa.String(length=100), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("category", sa.String(length=50), nullable=False),
        sa.Column("is_board", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("is_system", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_positions_code"), "positions", ["code"], unique=True)
    op.create_index(op.f("ix_positions_category"), "positions", ["category"], unique=False)

    op.create_table(
        "position_groups",
        sa.Column("position_id", sa.Uuid(), nullable=False),
        sa.Column("group_id", sa.Uuid(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["position_id"], ["positions.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["group_id"], ["groups.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["created_by"], ["members.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("position_id", "group_id"),
    )

    conn = op.get_bind()

    # Backfill one position per distinct (type, role) pair from existing mandates.
    pairs = conn.execute(
        sa.text("SELECT DISTINCT type, role FROM mandates")
    ).fetchall()

    used_codes: set[str] = set()
    mapping: dict[tuple[str, str], str] = {}
    for type_, role in pairs:
        preferred = _CANONICAL_CODE.get(type_) or _slug(role)
        code = preferred
        i = 2
        while code in used_codes:
            code = f"{preferred}_{i}"
            i += 1
        used_codes.add(code)
        position_id = str(uuid.uuid4())
        mapping[(type_, role)] = position_id
        conn.execute(
            sa.text(
                "INSERT INTO positions (id, code, name, category, is_board, is_system) "
                "VALUES (:id, :code, :name, :category, :is_board, false)"
            ),
            {
                "id": position_id,
                "code": code,
                "name": role,
                "category": type_,
                "is_board": type_ in _BOARD_CATEGORIES,
            },
        )

    # Add position_id (nullable first), point each mandate at its position, then lock down.
    op.add_column("mandates", sa.Column("position_id", sa.Uuid(), nullable=True))
    for (type_, role), position_id in mapping.items():
        conn.execute(
            sa.text(
                "UPDATE mandates SET position_id = :pid WHERE type = :t AND role = :r"
            ),
            {"pid": position_id, "t": type_, "r": role},
        )

    op.alter_column("mandates", "position_id", existing_type=sa.Uuid(), nullable=False)
    op.create_index(op.f("ix_mandates_position_id"), "mandates", ["position_id"], unique=False)
    op.create_foreign_key(
        "fk_mandates_position_id",
        "mandates",
        "positions",
        ["position_id"],
        ["id"],
        ondelete="RESTRICT",
    )

    # Swap the uniqueness constraint from (member, role, pole, year) to (member, position,…).
    op.drop_constraint("uq_mandate_member_role_pole_year", "mandates", type_="unique")
    op.create_unique_constraint(
        "uq_mandate_member_position_pole_year",
        "mandates",
        ["member_id", "position_id", "pole", "school_year"],
    )

    # Drop the now-redundant columns that moved onto the position.
    op.drop_index("ix_mandates_type", table_name="mandates")
    op.drop_column("mandates", "type")
    op.drop_column("mandates", "role")


def downgrade() -> None:
    op.add_column(
        "mandates",
        sa.Column("type", sa.String(length=50), nullable=False, server_default="other"),
    )
    op.add_column(
        "mandates",
        sa.Column("role", sa.String(length=255), nullable=False, server_default=""),
    )
    conn = op.get_bind()
    conn.execute(
        sa.text(
            "UPDATE mandates SET type = p.category, role = p.name "
            "FROM positions p WHERE mandates.position_id = p.id"
        )
    )
    op.create_index("ix_mandates_type", "mandates", ["type"], unique=False)
    op.alter_column("mandates", "type", server_default=None)
    op.alter_column("mandates", "role", server_default=None)

    op.drop_constraint("uq_mandate_member_position_pole_year", "mandates", type_="unique")
    op.create_unique_constraint(
        "uq_mandate_member_role_pole_year",
        "mandates",
        ["member_id", "role", "pole", "school_year"],
    )

    op.drop_constraint("fk_mandates_position_id", "mandates", type_="foreignkey")
    op.drop_index(op.f("ix_mandates_position_id"), table_name="mandates")
    op.drop_column("mandates", "position_id")

    op.drop_table("position_groups")
    op.drop_index(op.f("ix_positions_category"), table_name="positions")
    op.drop_index(op.f("ix_positions_code"), table_name="positions")
    op.drop_table("positions")
