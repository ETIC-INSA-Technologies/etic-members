"""Pole business logic (cahier §17.1). Poles are business entities distinct from
permission groups: they organise members and have no direct impact on permission
computation.

A pole is referenced by the *positions* it contains (``positions.pole_id``, ON DELETE
RESTRICT). Deleting a pole that still holds positions is therefore refused outright — the
database would reject it anyway, and silently detaching positions from their pole would lose
the pole of every historical mandate served through them. Move or delete the positions first.
"""

from __future__ import annotations

import re
import uuid

from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import AppError, conflict, not_found
from app.models import Pole, Position
from app.services import audit

_CODE_RE = re.compile(r"^[a-z0-9_]+$")


def list_poles(db: Session) -> list[Pole]:
    return list(db.execute(select(Pole).order_by(Pole.name)).scalars().all())


def resolve_pole(db: Session, code: str) -> Pole:
    """Look up a pole by code, raising a 422 ``validation_error`` when it is unknown.

    Shared by the position service (a position must name an existing pole) and by any caller
    that accepts a pole code from a request body.
    """
    pole = db.execute(select(Pole).where(Pole.code == code)).scalar_one_or_none()
    if pole is None:
        raise AppError(
            "validation_error", "Pôle inconnu.", 422, {"field": "pole", "pole": code}
        )
    return pole


def create_pole(
    db: Session,
    *,
    code: str,
    name: str,
    description: str | None,
    actor_member_id: uuid.UUID,
    request: Request | None = None,
) -> Pole:
    code = code.strip().lower()
    if not _CODE_RE.match(code):
        raise AppError(
            "validation_error",
            "Le code du pôle doit être en snake_case (minuscules, chiffres, underscores).",
            422,
            {"field": "code"},
        )

    existing = db.execute(select(Pole).where(Pole.code == code)).scalar_one_or_none()
    if existing is not None:
        raise conflict("Un pôle avec ce code existe déjà.", code=code)

    pole = Pole(code=code, name=name, description=description, is_system=False)
    db.add(pole)
    db.flush()

    audit.record(
        db,
        actor_member_id=actor_member_id,
        action="pole.created",
        resource_type="pole",
        resource_id=pole.id,
        new_value={"code": code, "name": name, "description": description},
        request=request,
    )
    return pole


def update_pole(
    db: Session,
    *,
    code: str,
    name: str,
    description: str | None,
    actor_member_id: uuid.UUID,
    request: Request | None = None,
) -> Pole:
    pole = db.execute(select(Pole).where(Pole.code == code)).scalar_one_or_none()
    if pole is None:
        raise not_found("Pôle introuvable.", code=code)

    old_value = {"name": pole.name, "description": pole.description}
    pole.name = name
    pole.description = description
    db.flush()

    audit.record(
        db,
        actor_member_id=actor_member_id,
        action="pole.updated",
        resource_type="pole",
        resource_id=pole.id,
        old_value=old_value,
        new_value={"name": name, "description": description},
        request=request,
    )
    return pole


def delete_pole(
    db: Session,
    *,
    code: str,
    actor_member_id: uuid.UUID,
    request: Request | None = None,
) -> None:
    pole = db.execute(select(Pole).where(Pole.code == code)).scalar_one_or_none()
    if pole is None:
        raise not_found("Pôle introuvable.", code=code)

    if pole.is_system:
        raise conflict(
            "Ce pôle est un pôle système et ne peut pas être supprimé.",
            code=code,
            is_system=True,
        )

    # A position always references a valid pole (FK, ON DELETE RESTRICT). Refuse the deletion
    # while any position — and therefore any mandate served through it — still points here.
    usage_count = db.execute(
        select(func.count()).select_from(Position).where(Position.pole_id == pole.id)
    ).scalar_one()
    if usage_count:
        raise conflict(
            "Ce pôle est utilisé par des postes ; suppression impossible.",
            code=code,
            positions_count=usage_count,
        )

    pole_id = pole.id
    old_value = {"code": pole.code, "name": pole.name, "description": pole.description}
    db.delete(pole)
    db.flush()

    audit.record(
        db,
        actor_member_id=actor_member_id,
        action="pole.deleted",
        resource_type="pole",
        resource_id=pole_id,
        old_value=old_value,
        request=request,
    )
