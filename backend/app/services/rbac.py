"""RBAC computation: a member's effective permissions are the union of the permissions
of all their groups (cahier §10.1)."""

from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import GroupPermission, MemberGroup, Permission


def effective_permissions(db: Session, member_id: uuid.UUID) -> set[str]:
    """Return the set of permission codes the member holds via their groups."""
    stmt = (
        select(Permission.code)
        .join(GroupPermission, GroupPermission.permission_id == Permission.id)
        .join(MemberGroup, MemberGroup.group_id == GroupPermission.group_id)
        .where(MemberGroup.member_id == member_id)
    )
    return {code for (code,) in db.execute(stmt).all()}


def has_permission(db: Session, member_id: uuid.UUID, code: str) -> bool:
    """Cheap single-permission check."""
    stmt = (
        select(Permission.id)
        .join(GroupPermission, GroupPermission.permission_id == Permission.id)
        .join(MemberGroup, MemberGroup.group_id == GroupPermission.group_id)
        .where(MemberGroup.member_id == member_id, Permission.code == code)
        .limit(1)
    )
    return db.execute(stmt).first() is not None
