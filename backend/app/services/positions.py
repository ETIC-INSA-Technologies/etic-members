"""Positions ("postes") business logic (cahier §17).

A position is an official association function. It belongs to exactly one pole
(``positions.pole_id``) and carries RBAC weight: the groups attached to it are granted to
whoever holds it on the current mandate (see :func:`app.services.rbac.effective_group_ids`).
Because attaching a *system* group to a position is a privilege-escalation vector, doing so
requires the system-override authority — the same guard used when attaching a system
permission to a group.
"""

from __future__ import annotations

import re
import uuid

from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.constants import MANDATE_TYPE_LABELS
from app.core.errors import AppError, conflict, forbidden, not_found
from app.models import Group, Mandate, Member, Position, PositionGroup
from app.models.position import compute_is_board
from app.services import audit
from app.services.groups import get_group_by_code_or_404
from app.services.poles import resolve_pole
from app.services.rbac import require_system_authority

_CODE_RE = re.compile(r"^[a-z0-9_]+$")


def list_positions(db: Session) -> list[Position]:
    return list(db.execute(select(Position).order_by(Position.name)).scalars().all())


def _validate_category(category: str) -> str:
    if category not in MANDATE_TYPE_LABELS:
        raise AppError(
            "validation_error",
            "Catégorie de poste inconnue.",
            422,
            {"field": "category", "category": category, "allowed": list(MANDATE_TYPE_LABELS)},
        )
    return category


def _resolve_groups(db: Session, actor: Member, group_codes: list[str]) -> list[Group]:
    """Resolve group codes to groups, rejecting unknown ones. Attaching a system group needs
    the system-override authority (anti-escalation, cahier §18.3)."""
    groups: list[Group] = []
    for code in dict.fromkeys(group_codes):  # de-dup, keep order
        group = get_group_by_code_or_404(db, code)
        if group.is_system:
            require_system_authority(db, actor)
        groups.append(group)
    return groups


def _set_position_groups(
    db: Session, position: Position, groups: list[Group], actor_id: uuid.UUID
) -> None:
    """Replace the position's mandatory groups with ``groups``."""
    position.group_links.clear()
    db.flush()
    for group in groups:
        db.add(PositionGroup(position_id=position.id, group_id=group.id, created_by=actor_id))
    db.flush()
    # ``groups`` is a separate view-only relationship; expire it so it reflects the new links.
    db.expire(position, ["groups"])


def create_position(
    db: Session,
    *,
    code: str,
    name: str,
    description: str | None,
    category: str,
    pole_code: str,
    group_codes: list[str],
    actor: Member,
    request: Request | None = None,
) -> Position:
    code = code.strip().lower()
    if not _CODE_RE.match(code):
        raise AppError(
            "validation_error",
            "Le code du poste doit être en snake_case (minuscules, chiffres, underscores).",
            422,
            {"field": "code"},
        )
    _validate_category(category)
    pole = resolve_pole(db, pole_code)

    existing = db.execute(select(Position).where(Position.code == code)).scalar_one_or_none()
    if existing is not None:
        raise conflict("Un poste avec ce code existe déjà.", code=code)

    groups = _resolve_groups(db, actor, group_codes)

    position = Position(
        code=code,
        name=name,
        description=description,
        category=category,
        pole_id=pole.id,
        is_board=compute_is_board(category),
        is_system=False,
    )
    db.add(position)
    db.flush()
    _set_position_groups(db, position, groups, actor.id)

    audit.record(
        db,
        actor_member_id=actor.id,
        action="position.created",
        resource_type="position",
        resource_id=position.id,
        new_value={
            "code": code,
            "name": name,
            "category": category,
            "pole": pole.code,
            "is_board": position.is_board,
            "groups": [g.code for g in groups],
        },
        request=request,
    )
    return position


def update_position(
    db: Session,
    *,
    code: str,
    name: str,
    description: str | None,
    category: str,
    pole_code: str,
    group_codes: list[str],
    actor: Member,
    request: Request | None = None,
) -> Position:
    position = db.execute(select(Position).where(Position.code == code)).scalar_one_or_none()
    if position is None:
        raise not_found("Poste introuvable.", code=code)
    _validate_category(category)
    pole = resolve_pole(db, pole_code)

    groups = _resolve_groups(db, actor, group_codes)

    old_value = {
        "name": position.name,
        "description": position.description,
        "category": position.category,
        "pole": position.pole.code,
        "is_board": position.is_board,
        "groups": sorted(g.code for g in position.groups),
    }

    position.name = name
    position.description = description
    position.category = category
    # Assign the relationship, not just the FK: ``old_value`` above loaded ``position.pole``,
    # and a stale identity would be echoed back by the response serializer.
    position.pole = pole
    position.is_board = compute_is_board(category)
    _set_position_groups(db, position, groups, actor.id)

    audit.record(
        db,
        actor_member_id=actor.id,
        action="position.updated",
        resource_type="position",
        resource_id=position.id,
        old_value=old_value,
        new_value={
            "name": name,
            "description": description,
            "category": category,
            "pole": pole.code,
            "is_board": position.is_board,
            "groups": [g.code for g in groups],
        },
        request=request,
    )
    return position


def delete_position(
    db: Session,
    *,
    code: str,
    actor: Member,
    request: Request | None = None,
) -> None:
    position = db.execute(select(Position).where(Position.code == code)).scalar_one_or_none()
    if position is None:
        raise not_found("Poste introuvable.", code=code)

    if position.is_system:
        raise forbidden(
            "Ce poste est un poste système et ne peut pas être supprimé.",
            code=code,
            reason="is_system",
        )

    # A mandate always references a valid position (FK, ON DELETE RESTRICT). Refuse the
    # deletion while any mandate — current or historical — still points to it.
    usage_count = db.execute(
        select(func.count()).select_from(Mandate).where(Mandate.position_id == position.id)
    ).scalar_one()
    if usage_count:
        raise conflict(
            "Ce poste est utilisé par des mandats ; suppression impossible.",
            code=code,
            mandates_count=usage_count,
        )

    position_id = position.id
    old_value = {
        "code": position.code,
        "name": position.name,
        "category": position.category,
        "pole": position.pole.code,
    }
    db.delete(position)
    db.flush()

    audit.record(
        db,
        actor_member_id=actor.id,
        action="position.deleted",
        resource_type="position",
        resource_id=position_id,
        old_value=old_value,
        request=request,
    )
