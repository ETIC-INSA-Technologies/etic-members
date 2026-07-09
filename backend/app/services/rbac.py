"""RBAC computation: a member's effective permissions are the union of the permissions
of all their *effective* groups (cahier §10.1).

Effective groups = groups assigned directly (``member_groups``) **plus** the groups a
position mandatorily grants, but only while the member holds that position on the mandate
of the **current** mandate year (cahier §17). A group inherited from a past mandate is not
effective — someone who was president in 2024-2025 but is not today keeps none of the
president position's groups."""

from __future__ import annotations

import uuid
from collections.abc import Iterable

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.constants import WILDCARD_PERMISSION
from app.core.errors import AppError
from app.models import GroupPermission, Mandate, Member, MemberGroup, Permission, PositionGroup

# Special authorization required to touch is_system groups/permissions. Not part of the
# cahier's minimal permission list (§10.4) but required to satisfy §13.3/§14.3/§18.3
# ("modifiables uniquement par des administrateurs explicitement autorisés") without
# hardcoding a group name. Must be granted (e.g. to `administrateur_application`) in
# Agent A's seed script — see integration note in the task report.
SYSTEM_OVERRIDE_PERMISSION = "eticmembers.system.manage"


def _inherited_group_ids_subquery(db: Session, member_ids: Iterable[uuid.UUID] | None):
    """SELECT of group ids inherited from positions held on the *current* mandate.

    Scoped to ``member_ids`` when given (batch case); otherwise unscoped so the caller can
    add its own ``member_id`` filter. ``current_mandate_year`` is imported lazily to avoid a
    circular import (``mandates`` depends on ``app_settings``/``audit``, not on ``rbac``)."""
    from app.services.mandates import current_mandate_year

    current = current_mandate_year(db)
    stmt = (
        select(PositionGroup.group_id, Mandate.member_id)
        .join(Mandate, Mandate.position_id == PositionGroup.position_id)
        .where(Mandate.mandate_year == current)
    )
    if member_ids is not None:
        stmt = stmt.where(Mandate.member_id.in_(list(member_ids)))
    return stmt


def effective_group_ids(db: Session, member_id: uuid.UUID) -> set[uuid.UUID]:
    """Group ids the member effectively belongs to: directly assigned + inherited from the
    position(s) held on the current mandate."""
    explicit = (
        db.execute(select(MemberGroup.group_id).where(MemberGroup.member_id == member_id))
        .scalars()
        .all()
    )
    inherited = db.execute(
        _inherited_group_ids_subquery(db, None).where(Mandate.member_id == member_id)
    ).all()
    return set(explicit) | {group_id for group_id, _member_id in inherited}


def effective_permissions(db: Session, member_id: uuid.UUID) -> set[str]:
    """Return the set of permission codes the member holds via their effective groups.

    A *superadministrateur* holds the wildcard code ``*``; it is kept as-is in the set so
    callers can detect the role, while :func:`has_permission` treats it as "holds everything".
    """
    group_ids = effective_group_ids(db, member_id)
    if not group_ids:
        return set()
    stmt = (
        select(Permission.code)
        .join(GroupPermission, GroupPermission.permission_id == Permission.id)
        .where(GroupPermission.group_id.in_(group_ids))
    )
    return {code for (code,) in db.execute(stmt).all()}


def has_permission(db: Session, member_id: uuid.UUID, code: str) -> bool:
    """Cheap single-permission check. A superadministrateur (wildcard ``*``) holds every
    permission, so any check succeeds for them."""
    group_ids = effective_group_ids(db, member_id)
    if not group_ids:
        return False
    stmt = (
        select(Permission.id)
        .join(GroupPermission, GroupPermission.permission_id == Permission.id)
        .where(
            GroupPermission.group_id.in_(group_ids),
            Permission.code.in_((code, WILDCARD_PERMISSION)),
        )
        .limit(1)
    )
    return db.execute(stmt).first() is not None


def require_system_authority(db: Session, actor: Member) -> None:
    """Raise 403 unless ``actor`` holds the special system-override permission."""
    if not has_permission(db, actor.id, SYSTEM_OVERRIDE_PERMISSION):
        raise AppError(
            "forbidden",
            "Cette action nécessite une autorisation d'administration système.",
            403,
            {"required_permission": SYSTEM_OVERRIDE_PERMISSION},
        )


def is_superadmin(db: Session, member_id: uuid.UUID) -> bool:
    """True when the member holds the wildcard permission (``superadministrateur``)."""
    group_ids = effective_group_ids(db, member_id)
    if not group_ids:
        return False
    stmt = (
        select(Permission.id)
        .join(GroupPermission, GroupPermission.permission_id == Permission.id)
        .where(
            GroupPermission.group_id.in_(group_ids),
            Permission.code == WILDCARD_PERMISSION,
        )
        .limit(1)
    )
    return db.execute(stmt).first() is not None


def superadmin_member_ids(db: Session, member_ids: Iterable[uuid.UUID]) -> set[uuid.UUID]:
    """Of the given member ids, return those that are super administrators (hold ``*``).

    Considers both directly assigned groups and groups inherited from the current mandate's
    position. Two queries for the whole page instead of a per-row check."""
    ids = list(member_ids)
    if not ids:
        return set()

    explicit = (
        select(MemberGroup.member_id)
        .join(GroupPermission, GroupPermission.group_id == MemberGroup.group_id)
        .join(Permission, Permission.id == GroupPermission.permission_id)
        .where(
            MemberGroup.member_id.in_(ids),
            Permission.code == WILDCARD_PERMISSION,
        )
    )
    inherited_groups = _inherited_group_ids_subquery(db, ids).subquery()
    inherited = (
        select(inherited_groups.c.member_id)
        .join(
            GroupPermission,
            GroupPermission.group_id == inherited_groups.c.group_id,
        )
        .join(Permission, Permission.id == GroupPermission.permission_id)
        .where(Permission.code == WILDCARD_PERMISSION)
    )
    result = {mid for (mid,) in db.execute(explicit).all()}
    result |= {mid for (mid,) in db.execute(inherited).all()}
    return result
