"""Business logic for permission management (cahier §14, §18.3)."""

from __future__ import annotations

import uuid

from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.models import ApplicationPermission, GroupPermission, Member, Permission
from app.schemas.permission import PermissionCreate, PermissionUpdate
from app.services import audit
from app.services.groups import require_system_authority


def list_permissions(
    db: Session, *, limit: int = 50, offset: int = 0
) -> tuple[list[Permission], int]:
    """Return one page of permissions (ordered by code) and the total count."""
    stmt = select(Permission).order_by(Permission.code)
    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    items = list(db.execute(stmt.limit(limit).offset(offset)).scalars())
    return items, total


def get_permission(db: Session, permission_id: uuid.UUID) -> Permission:
    permission = db.get(Permission, permission_id)
    if permission is None:
        raise AppError("not_found", "Permission introuvable.", 404)
    return permission


def create_permission(
    db: Session, actor: Member, request: Request | None, data: PermissionCreate
) -> Permission:
    existing = db.execute(
        select(Permission).where(Permission.code == data.code)
    ).scalar_one_or_none()
    if existing is not None:
        raise AppError("conflict", "Ce code de permission existe déjà.", 409, {"code": data.code})

    permission = Permission(
        code=data.code,
        name=data.name,
        description=data.description,
        scope=data.scope,
        is_system=False,
    )
    db.add(permission)
    db.flush()
    audit.record(
        db,
        actor_member_id=actor.id,
        action="permission.created",
        resource_type="permission",
        resource_id=permission.id,
        new_value={"code": permission.code, "name": permission.name},
        request=request,
    )
    return permission


def update_permission(
    db: Session,
    actor: Member,
    request: Request | None,
    permission: Permission,
    data: PermissionUpdate,
) -> Permission:
    wants_system_change = data.is_system is not None and data.is_system != permission.is_system
    if permission.is_system or wants_system_change:
        require_system_authority(db, actor)

    old_value = {
        "name": permission.name,
        "description": permission.description,
        "scope": permission.scope,
        "is_system": permission.is_system,
    }
    if data.name is not None:
        permission.name = data.name
    if data.description is not None:
        permission.description = data.description
    if data.scope is not None:
        permission.scope = data.scope
    if data.is_system is not None:
        permission.is_system = data.is_system
    db.flush()

    new_value = {
        "name": permission.name,
        "description": permission.description,
        "scope": permission.scope,
        "is_system": permission.is_system,
    }
    audit.record(
        db,
        actor_member_id=actor.id,
        action="permission.updated",
        resource_type="permission",
        resource_id=permission.id,
        old_value=old_value,
        new_value=new_value,
        request=request,
    )
    return permission


def delete_permission(
    db: Session,
    actor: Member,
    request: Request | None,
    permission: Permission,
    *,
    confirm: bool,
) -> None:
    if permission.is_system:
        raise AppError(
            "forbidden",
            "Les permissions système ne sont pas supprimables.",
            403,
            {"reason": "is_system"},
        )

    group_usage = db.execute(
        select(func.count())
        .select_from(GroupPermission)
        .where(GroupPermission.permission_id == permission.id)
    ).scalar_one()
    app_usage = db.execute(
        select(func.count())
        .select_from(ApplicationPermission)
        .where(ApplicationPermission.permission_id == permission.id)
    ).scalar_one()
    total_usage = group_usage + app_usage
    if total_usage > 0 and not confirm:
        raise AppError(
            "conflict",
            "Cette permission est encore utilisée. Renvoyez la requête avec confirm=true "
            "pour confirmer la suppression.",
            409,
            {
                "group_usage": group_usage,
                "application_usage": app_usage,
                "confirm_required": True,
            },
        )

    old_value = {"code": permission.code, "name": permission.name, "usage": total_usage}
    permission_id = permission.id
    db.delete(permission)
    db.flush()
    audit.record(
        db,
        actor_member_id=actor.id,
        action="permission.deleted",
        resource_type="permission",
        resource_id=permission_id,
        old_value=old_value,
        request=request,
    )
