"""move ``mandates.pole`` onto ``positions.pole_id``

The pole a person serves in is a property of the *function* they hold, not of the
person-year that fills it. This drops ``mandates.pole`` (a bare pole *code* string) and adds
``positions.pole_id``, a real FK to ``poles`` — so a mandate now reaches its pole through the
position it references.

Because the pole used to vary per mandate, a single position could be held in several poles
(the seeded generic "Membre" typically is). Such a position is **split into one position per
pole** (``membre_marketing``, ``membre_si``…), inheriting the original's category, board flag
and mandatory groups; its mandates are repointed and the original row is dropped. This is the
same backfill shape as ``0012_positions`` splitting mandates per ``(type, role)`` pair.

Positions with no mandate at all have no pole to infer. They fall back to ``_SEED_POLE`` when
their code is one of the seeded system positions, and otherwise to the first pole by name.

Revision ID: 0014_position_pole
Revises: 0013_rename_school_year
Create Date: 2026-07-09 00:00:00.000000
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0014_position_pole"
down_revision: str | None = "0013_rename_school_year"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Pole of the seeded system positions, for rows that carry no mandate to infer it from.
# Mirrors seeds/seed_rbac.POSITIONS so a later re-seed updates these rows instead of
# fighting them.
_SEED_POLE: dict[str, str] = {
    "president": "presidence",
    "secretaire_general": "presidence",
    "conseil_administration": "presidence",
    "tresorier": "tresorerie",
    "responsable_dsi": "si",
    "charge_si": "si",
    "responsable_commercial": "commercial",
}

# Pole-agnostic seeded positions: they exist in every pole rather than in one. Always split
# across the full pole list, even when current mandates only exercise some of them.
_SPLIT_ACROSS_ALL_POLES = frozenset({"membre"})


def _fetch_poles(conn: sa.Connection) -> list[tuple[str, str, str]]:
    """``[(id, code, name), …]`` ordered by name."""
    rows = conn.execute(sa.text("SELECT id, code, name FROM poles ORDER BY name")).fetchall()
    return [(str(r[0]), r[1], r[2]) for r in rows]


def upgrade() -> None:
    conn = op.get_bind()

    op.add_column("positions", sa.Column("pole_id", sa.Uuid(), nullable=True))

    positions = conn.execute(
        sa.text("SELECT id, code, name, description, category, is_board, is_system FROM positions")
    ).fetchall()

    if positions:
        poles = _fetch_poles(conn)
        if not poles:
            raise RuntimeError(
                "Cannot move mandates.pole onto positions: the `poles` table is empty while "
                "`positions` is not. Seed the poles first (python -m seeds.seed_rbac)."
            )
        pole_id_by_code = {code: pid for pid, code, _ in poles}
        pole_name_by_code = {code: name for _, code, name in poles}
        default_pole_id = poles[0][0]
        used_codes = {row[1] for row in positions}

        for pos_id, code, name, description, category, is_board, is_system in positions:
            pos_id = str(pos_id)
            used = [
                r[0]
                for r in conn.execute(
                    sa.text(
                        "SELECT DISTINCT pole FROM mandates WHERE position_id = :pid "
                        "ORDER BY pole"
                    ),
                    {"pid": pos_id},
                ).fetchall()
            ]
            # A mandate may reference a pole code that was deleted from `poles` (the old
            # delete_pole(force=true) allowed it). Such a pole cannot be restored: skip it.
            used = [c for c in used if c in pole_id_by_code]

            if code in _SPLIT_ACROSS_ALL_POLES:
                targets = [c for _, c, _ in poles]
            elif len(used) > 1:
                targets = used
            else:
                pole_code = used[0] if used else _SEED_POLE.get(code)
                conn.execute(
                    sa.text("UPDATE positions SET pole_id = :pole WHERE id = :pid"),
                    {"pole": pole_id_by_code.get(pole_code, default_pole_id), "pid": pos_id},
                )
                continue

            # Split: one position per target pole, inheriting everything but the pole.
            created_ids: list[str] = []
            for pole_code in targets:
                new_code = f"{code}_{pole_code}"
                i = 2
                while new_code in used_codes:
                    new_code = f"{code}_{pole_code}_{i}"
                    i += 1
                used_codes.add(new_code)
                new_id = str(uuid.uuid4())
                created_ids.append(new_id)
                conn.execute(
                    sa.text(
                        "INSERT INTO positions "
                        "(id, code, name, description, category, pole_id, is_board, is_system) "
                        "VALUES (:id, :code, :name, :desc, :cat, :pole, :board, :sys)"
                    ),
                    {
                        "id": new_id,
                        "code": new_code,
                        "name": f"{name} {pole_name_by_code[pole_code]}",
                        "desc": description,
                        "cat": category,
                        "pole": pole_id_by_code[pole_code],
                        "board": is_board,
                        "sys": is_system,
                    },
                )
                conn.execute(
                    sa.text(
                        "INSERT INTO position_groups (position_id, group_id, created_by) "
                        "SELECT :new_id, group_id, created_by FROM position_groups "
                        "WHERE position_id = :old_id"
                    ),
                    {"new_id": new_id, "old_id": pos_id},
                )
                conn.execute(
                    sa.text(
                        "UPDATE mandates SET position_id = :new_id "
                        "WHERE position_id = :old_id AND pole = :pole"
                    ),
                    {"new_id": new_id, "old_id": pos_id, "pole": pole_code},
                )

            # Mandates whose pole no longer exists in `poles` keep pointing at the original
            # position; park them on the first split target so the row can be dropped.
            conn.execute(
                sa.text("UPDATE mandates SET position_id = :new_id WHERE position_id = :old_id"),
                {"new_id": created_ids[0], "old_id": pos_id},
            )
            conn.execute(
                sa.text("DELETE FROM position_groups WHERE position_id = :pid"), {"pid": pos_id}
            )
            conn.execute(sa.text("DELETE FROM positions WHERE id = :pid"), {"pid": pos_id})

    op.alter_column("positions", "pole_id", existing_type=sa.Uuid(), nullable=False)
    op.create_index(op.f("ix_positions_pole_id"), "positions", ["pole_id"], unique=False)
    op.create_foreign_key(
        "fk_positions_pole_id", "positions", "poles", ["pole_id"], ["id"], ondelete="RESTRICT"
    )

    # The pole no longer discriminates a mandate: it is implied by the position.
    op.drop_constraint("uq_mandate_member_position_pole_year", "mandates", type_="unique")
    op.create_unique_constraint(
        "uq_mandate_member_position_year",
        "mandates",
        ["member_id", "position_id", "mandate_year"],
    )
    op.drop_column("mandates", "pole")


def downgrade() -> None:
    op.add_column(
        "mandates", sa.Column("pole", sa.String(length=100), nullable=False, server_default="")
    )
    op.get_bind().execute(
        sa.text(
            "UPDATE mandates SET pole = p.code FROM positions pos JOIN poles p "
            "ON p.id = pos.pole_id WHERE mandates.position_id = pos.id"
        )
    )
    op.alter_column("mandates", "pole", server_default=None)

    op.drop_constraint("uq_mandate_member_position_year", "mandates", type_="unique")
    op.create_unique_constraint(
        "uq_mandate_member_position_pole_year",
        "mandates",
        ["member_id", "position_id", "pole", "mandate_year"],
    )

    # The per-pole split is not undone: the duplicated positions stay, minus their pole.
    op.drop_constraint("fk_positions_pole_id", "positions", type_="foreignkey")
    op.drop_index(op.f("ix_positions_pole_id"), table_name="positions")
    op.drop_column("positions", "pole_id")
