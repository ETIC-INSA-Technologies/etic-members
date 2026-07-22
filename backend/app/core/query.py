"""Shared SQLAlchemy query helpers."""

from __future__ import annotations

from collections.abc import Iterable, Sequence

from sqlalchemy.sql import ColumnElement
from sqlalchemy.sql.elements import UnaryExpression


def order_by_nulls_lowest(
    columns: Iterable[ColumnElement], *, descending: bool
) -> list[UnaryExpression]:
    """Build ORDER BY clauses that treat NULL as the *lowest* value, everywhere.

    Postgres orders NULL as the largest value by default (NULLS FIRST on DESC), so a member
    who never logged in would sort as the *most recent* — the opposite of the « jamais »
    the UI shows. A NULL here means « no value / never », i.e. the oldest / smallest: it must
    land last when sorting most-recent-first and first when sorting oldest-first. That is
    NULLS LAST on descending and NULLS FIRST on ascending.
    """
    if descending:
        return [col.desc().nulls_last() for col in columns]
    return [col.asc().nulls_first() for col in columns]


__all__: Sequence[str] = ("order_by_nulls_lowest",)
