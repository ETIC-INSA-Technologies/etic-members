"""RBAC computation: a member's effective permissions are the union of the permissions
of all their groups (cahier §10.1)."""

from __future__ import annotations

import uuid
from collections.abc import Iterable

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.constants import WILDCARD_PERMISSION
from app.models import GroupPermission, MemberGroup, Permission


def effective_permissions(db: Session, member_id: uuid.UUID) -> set[str]:
    """Return the set of permission codes the member holds via their groups.

    A *superadministrateur* holds the wildcard code ``*``; it is kept as-is in the set so
    callers can detect the role, while :func:`has_permission` treats it as "holds everything".
    """
    stmt = (
        select(Permission.code)
        .join(GroupPermission, GroupPermission.permission_id == Permission.id)
        .join(MemberGroup, MemberGroup.group_id == GroupPermission.group_id)
        .where(MemberGroup.member_id == member_id)
    )
    return {code for (code,) in db.execute(stmt).all()}


def has_permission(db: Session, member_id: uuid.UUID, code: str) -> bool:
    """Cheap single-permission check. A superadministrateur (wildcard ``*``) holds every
    permission, so any check succeeds for them."""
    stmt = (
        select(Permission.id)
        .join(GroupPermission, GroupPermission.permission_id == Permission.id)
        .join(MemberGroup, MemberGroup.group_id == GroupPermission.group_id)
        .where(
            MemberGroup.member_id == member_id,
            Permission.code.in_((code, WILDCARD_PERMISSION)),
        )
        .limit(1)
    )
    return db.execute(stmt).first() is not None


def is_superadmin(db: Session, member_id: uuid.UUID) -> bool:
    """True when the member holds the wildcard permission (``superadministrateur``)."""
    stmt = (
        select(Permission.id)
        .join(GroupPermission, GroupPermission.permission_id == Permission.id)
        .join(MemberGroup, MemberGroup.group_id == GroupPermission.group_id)
        .where(MemberGroup.member_id == member_id, Permission.code == WILDCARD_PERMISSION)
        .limit(1)
    )
    return db.execute(stmt).first() is not None


def superadmin_member_ids(
    db: Session, member_ids: Iterable[uuid.UUID]
) -> set[uuid.UUID]:
    """Of the given member ids, return those that are super administrators (hold ``*``).

    One query for the whole page instead of a per-row check."""
    ids = list(member_ids)
    if not ids:
        return set()
    stmt = (
        select(MemberGroup.member_id)
        .join(GroupPermission, GroupPermission.group_id == MemberGroup.group_id)
        .join(Permission, Permission.id == GroupPermission.permission_id)
        .where(
            MemberGroup.member_id.in_(ids),
            Permission.code == WILDCARD_PERMISSION,
        )
    )
    return {mid for (mid,) in db.execute(stmt).all()}
