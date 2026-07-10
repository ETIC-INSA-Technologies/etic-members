"""Business logic for permission management (cahier §14, §18.3)."""

from __future__ import annotations

import uuid

from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.constants import ETIC_MEMBERS_APP_CODE
from app.core.errors import AppError, conflict, forbidden, not_found
from app.models import Application, ApplicationPermission, GroupPermission, Member, Permission
from app.schemas.permission import PermissionCreate, PermissionUpdate
from app.services import audit
from app.services.rbac import require_system_authority


def get_permission_by_code_or_404(db: Session, permission_code: str) -> Permission:
    """Resolve a permission by its code. Shared by the group and application services,
    which both attach/detach permissions by code."""
    permission = db.execute(
        select(Permission).where(Permission.code == permission_code)
    ).scalar_one_or_none()
    if permission is None:
        raise not_found("Permission introuvable.", permission_code=permission_code)
    return permission


def list_permissions(
    db: Session, *, limit: int = 50, offset: int = 0, app: str | None = None
) -> tuple[list[Permission], int]:
    """Return one page of permissions (ordered by code) and the total count.

    ``app`` restricts the page to the permissions owned by that application, i.e. whose
    code starts with ``"{app}."``.
    """
    stmt = select(Permission).order_by(Permission.code)
    if app:
        stmt = stmt.where(Permission.code.like(f"{app}.%"))
    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    items = list(db.execute(stmt.limit(limit).offset(offset)).scalars())
    return items, total


def list_app_prefixes(db: Session) -> list[str]:
    """Valid application prefixes for permission codes: ``eticmembers`` (the central app)
    plus the codes of every application declared in the database."""
    app_codes = db.execute(select(Application.code)).scalars()
    return sorted({ETIC_MEMBERS_APP_CODE, *app_codes})


def get_permission(db: Session, permission_id: uuid.UUID) -> Permission:
    permission = db.get(Permission, permission_id)
    if permission is None:
        raise not_found("Permission introuvable.")
    return permission


def create_permission(
    db: Session, actor: Member, request: Request | None, data: PermissionCreate
) -> Permission:
    # Every permission belongs to an application: its code must start with the code of a
    # declared application (or "eticmembers" for the central app).
    prefix = data.code.split(".", 1)[0]
    valid_prefixes = list_app_prefixes(db)
    if prefix not in valid_prefixes:
        raise AppError(
            "validation_error",
            "Le code doit commencer par le code d'une application déclarée "
            f"(préfixes valides : {', '.join(valid_prefixes)}).",
            422,
            {"code": data.code, "valid_prefixes": valid_prefixes},
        )

    existing = db.execute(
        select(Permission).where(Permission.code == data.code)
    ).scalar_one_or_none()
    if existing is not None:
        raise conflict("Ce code de permission existe déjà.", code=data.code)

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
    # A core permission is referenced by the application code itself: untagging it would
    # open the door to its deletion and break every endpoint it guards. Nobody may do it,
    # not even a superadministrateur.
    if permission.is_core and wants_system_change and data.is_system is False:
        raise forbidden(
            "Cette permission est indispensable au fonctionnement de l'application : "
            "son tag critique ne peut pas être retiré.",
            reason="core_permission",
            permission_code=permission.code,
        )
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
    if permission.is_core:
        raise forbidden(
            "Cette permission est indispensable au fonctionnement de l'application : "
            "elle ne peut pas être supprimée.",
            reason="core_permission",
            permission_code=permission.code,
        )
    if permission.is_system:
        raise forbidden("Les permissions système ne sont pas supprimables.", reason="is_system")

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
        raise conflict(
            "Cette permission est encore utilisée. Renvoyez la requête avec confirm=true "
            "pour confirmer la suppression.",
            group_usage=group_usage,
            application_usage=app_usage,
            confirm_required=True,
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
