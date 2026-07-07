"""Pole business logic (cahier §17.1). Poles are business entities distinct from
permission groups: they organise members and have no direct impact on permission
computation. ``mandates.pole`` stores the pole *code* as a plain string (not a FK), so
deleting a pole never orphans a foreign key — only the "in use" business check below
guards against silently losing the link between historical mandates and a pole."""

from __future__ import annotations

import re
import uuid

from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.models import Mandate, Pole
from app.services import audit

_CODE_RE = re.compile(r"^[a-z0-9_]+$")


def list_poles(db: Session) -> list[Pole]:
    return list(db.execute(select(Pole).order_by(Pole.name)).scalars().all())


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
        raise AppError("conflict", "Un pôle avec ce code existe déjà.", 409, {"code": code})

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
        raise AppError("not_found", "Pôle introuvable.", 404, {"code": code})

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
    force: bool,
    actor_member_id: uuid.UUID,
    request: Request | None = None,
) -> None:
    pole = db.execute(select(Pole).where(Pole.code == code)).scalar_one_or_none()
    if pole is None:
        raise AppError("not_found", "Pôle introuvable.", 404, {"code": code})

    if pole.is_system:
        raise AppError(
            "conflict",
            "Ce pôle est un pôle système et ne peut pas être supprimé.",
            409,
            {"code": code, "is_system": True},
        )

    usage_count = db.execute(
        select(func.count()).select_from(Mandate).where(Mandate.pole == code)
    ).scalar_one()
    if usage_count and not force:
        raise AppError(
            "conflict",
            "Ce pôle est utilisé par des mandats ; suppression refusée sans confirmation "
            "(force=true).",
            409,
            {"code": code, "mandates_count": usage_count},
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
