"""Positions ("postes") business logic (cahier §17).

A position is an official association function. It belongs to exactly one pole
(``positions.pole_id``) and carries RBAC weight: the groups attached to it are granted to
whoever holds it on the current mandate (see :func:`app.services.rbac.effective_group_ids`).
A position is *critical* when — and only while — it grants at least one critical group
(``Position.is_critical``, derived). Both attaching and detaching such a group are
privilege-escalation vectors and require the system-override authority, the same guard used
when attaching a system permission to a group.
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Iterable

from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.core.constants import MANDATE_TYPE_LABELS
from app.core.errors import AppError, conflict, forbidden, not_found
from app.models import Group, Mandate, Member, Position, PositionGroup
from app.models.position import compute_is_board
from app.services import audit
from app.services.groups import get_group_by_code_or_404
from app.services.poles import resolve_pole
from app.services.rbac import require_authority_over_groups

_CODE_RE = re.compile(r"^[a-z0-9_]+$")


def list_positions(db: Session) -> list[Position]:
    return list(db.execute(select(Position).order_by(Position.name)).scalars().all())


def load_by_ids(db: Session, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, Position]:
    """Les postes désignés en une requête, avec ce que l'écriture d'un mandat lit derrière.

    L'eager-loading n'est pas une micro-optimisation : ``create_mandate`` lit
    ``position.groups`` (garde RBAC, et ses permissions) et ``position.pole`` (entrée
    d'audit) pour *chaque* mandat écrit — sans cela, deux allers-retours de plus par ligne.
    Partagé par la passation et l'import de membres, qui écrivent leurs mandats par le même
    ``create_mandate`` et dépendent donc exactement des mêmes relations.
    """
    wanted = set(ids)
    if not wanted:
        return {}
    rows = (
        db.execute(
            select(Position)
            .where(Position.id.in_(wanted))
            .options(
                selectinload(Position.pole),
                selectinload(Position.groups).selectinload(Group.permissions),
            )
        )
        .scalars()
        .all()
    )
    return {position.id: position for position in rows}


def _validate_category(category: str) -> str:
    if category not in MANDATE_TYPE_LABELS:
        raise AppError(
            "validation_error",
            "Catégorie de poste inconnue.",
            422,
            {"field": "category", "category": category, "allowed": list(MANDATE_TYPE_LABELS)},
        )
    return category


def _resolve_groups(db: Session, group_codes: list[str]) -> list[Group]:
    """Resolve group codes to groups, rejecting unknown ones."""
    return [get_group_by_code_or_404(db, code) for code in dict.fromkeys(group_codes)]


def _guard_group_change(
    db: Session, actor: Member, before: list[Group], after: list[Group]
) -> None:
    """Attaching *or* detaching a critical group needs the system-override authority.

    Guarding the symmetric difference — not just ``after`` — is what makes the derived
    ``Position.is_critical`` sound: without it, an actor holding only ``settings.manage``
    could strip a critical position of its groups (silently revoking the rights of whoever
    holds it), watch the position declassify itself, then delete it."""
    by_id = {g.id: g for g in before} | {g.id: g for g in after}
    kept = {g.id for g in before} & {g.id for g in after}
    require_authority_over_groups(db, actor, [g for gid, g in by_id.items() if gid not in kept])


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

    groups = _resolve_groups(db, group_codes)
    _guard_group_change(db, actor, before=[], after=groups)

    position = Position(
        code=code,
        name=name,
        description=description,
        category=category,
        pole_id=pole.id,
        is_board=compute_is_board(category),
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

    groups = _resolve_groups(db, group_codes)
    _guard_group_change(db, actor, before=list(position.groups), after=groups)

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

    # Criticality is derived: a position stops being critical as soon as its last critical
    # group is detached. That detachment needs the system-override authority, so an actor who
    # cannot manage critical rights cannot unlock this deletion either.
    if position.is_critical:
        raise forbidden(
            "Ce poste est critique (il accorde un groupe critique) et ne peut pas être supprimé.",
            code=code,
            reason="is_critical",
            critical_groups=sorted(g.code for g in position.groups if g.is_system),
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
