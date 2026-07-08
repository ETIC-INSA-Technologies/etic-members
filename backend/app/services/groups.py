"""Business logic for group management (cahier §13, §14.5, §14.6, §17.1, §18.3).

Anti-escalation (ARCHITECTURE.md §10, cahier §18.3):
  * system groups can only be created/modified/deleted by an actor holding the special
    ``eticmembers.system.manage`` authorization (not a hardcoded group-name check — cahier §10.3);
  * an actor who is a member of a group cannot attach to that group a permission they do
    not already hold themselves, since that would raise their own effective permissions.
"""

from __future__ import annotations

import uuid

from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.models import Group, GroupPermission, Member, MemberGroup, Permission
from app.schemas.group import GroupCreate, GroupUpdate
from app.services import audit, rbac

# Special authorization required to touch is_system groups/permissions. Not part of the
# cahier's minimal permission list (§10.4) but required to satisfy §13.3/§14.3/§18.3
# ("modifiables uniquement par des administrateurs explicitement autorisés") without
# hardcoding a group name. Must be granted (e.g. to `administrateur_application`) in
# Agent A's seed script — see integration note in the task report.
SYSTEM_OVERRIDE_PERMISSION = "eticmembers.system.manage"


def require_system_authority(db: Session, actor: Member) -> None:
    """Raise 403 unless ``actor`` holds the special system-override permission."""
    if not rbac.has_permission(db, actor.id, SYSTEM_OVERRIDE_PERMISSION):
        raise AppError(
            "forbidden",
            "Cette action nécessite une autorisation d'administration système.",
            403,
            {"required_permission": SYSTEM_OVERRIDE_PERMISSION},
        )


def list_groups(db: Session) -> list[Group]:
    return list(db.execute(select(Group).order_by(Group.code)).scalars())


def get_group(db: Session, group_id: uuid.UUID) -> Group:
    group = db.get(Group, group_id)
    if group is None:
        raise AppError("not_found", "Groupe introuvable.", 404)
    return group


def create_group(db: Session, actor: Member, request: Request | None, data: GroupCreate) -> Group:
    existing = db.execute(select(Group).where(Group.code == data.code)).scalar_one_or_none()
    if existing is not None:
        raise AppError("conflict", "Ce code de groupe existe déjà.", 409, {"code": data.code})

    group = Group(code=data.code, name=data.name, description=data.description, is_system=False)
    db.add(group)
    db.flush()
    audit.record(
        db,
        actor_member_id=actor.id,
        action="group.created",
        resource_type="group",
        resource_id=group.id,
        new_value={"code": group.code, "name": group.name, "description": group.description},
        request=request,
    )
    return group


def update_group(
    db: Session, actor: Member, request: Request | None, group: Group, data: GroupUpdate
) -> Group:
    wants_system_change = data.is_system is not None and data.is_system != group.is_system
    if group.is_system or wants_system_change:
        require_system_authority(db, actor)

    old_value = {
        "name": group.name,
        "description": group.description,
        "is_system": group.is_system,
    }
    if data.name is not None:
        group.name = data.name
    if data.description is not None:
        group.description = data.description
    if data.is_system is not None:
        group.is_system = data.is_system
    db.flush()

    new_value = {
        "name": group.name,
        "description": group.description,
        "is_system": group.is_system,
    }
    audit.record(
        db,
        actor_member_id=actor.id,
        action="group.updated",
        resource_type="group",
        resource_id=group.id,
        old_value=old_value,
        new_value=new_value,
        request=request,
    )
    return group


def delete_group(
    db: Session, actor: Member, request: Request | None, group: Group, *, confirm: bool
) -> None:
    if group.is_system:
        raise AppError(
            "forbidden",
            "Les groupes système ne sont pas supprimables.",
            403,
            {"reason": "is_system"},
        )

    member_count = db.execute(
        select(func.count()).select_from(MemberGroup).where(MemberGroup.group_id == group.id)
    ).scalar_one()
    if member_count > 0 and not confirm:
        raise AppError(
            "conflict",
            "Des membres sont encore associés à ce groupe. Renvoyez la requête avec "
            "confirm=true pour confirmer la suppression.",
            409,
            {"member_count": member_count, "confirm_required": True},
        )

    old_value = {"code": group.code, "name": group.name, "member_count": member_count}
    group_id = group.id
    db.delete(group)
    db.flush()
    audit.record(
        db,
        actor_member_id=actor.id,
        action="group.deleted",
        resource_type="group",
        resource_id=group_id,
        old_value=old_value,
        request=request,
    )


def list_group_members(db: Session, group: Group) -> list[Member]:
    stmt = (
        select(Member)
        .join(MemberGroup, MemberGroup.member_id == Member.id)
        .where(MemberGroup.group_id == group.id)
        .order_by(Member.email)
    )
    return list(db.execute(stmt).scalars())


def list_group_permissions(db: Session, group: Group) -> list[Permission]:
    stmt = (
        select(Permission)
        .join(GroupPermission, GroupPermission.permission_id == Permission.id)
        .where(GroupPermission.group_id == group.id)
        .order_by(Permission.code)
    )
    return list(db.execute(stmt).scalars())


def attach_permission(
    db: Session, actor: Member, request: Request | None, group: Group, permission_code: str
) -> Permission:
    permission = db.execute(
        select(Permission).where(Permission.code == permission_code)
    ).scalar_one_or_none()
    if permission is None:
        raise AppError(
            "not_found", "Permission introuvable.", 404, {"permission_code": permission_code}
        )

    if group.is_system or permission.is_system:
        require_system_authority(db, actor)

    # Anti-escalation (§18.3): an actor who belongs to this group cannot grant it a
    # permission they don't already hold — that would raise their own effective rights.
    is_member_of_group = (
        db.execute(
            select(MemberGroup.member_id).where(
                MemberGroup.member_id == actor.id, MemberGroup.group_id == group.id
            )
        ).first()
        is not None
    )
    if is_member_of_group:
        actor_permissions = rbac.effective_permissions(db, actor.id)
        if permission.code not in actor_permissions:
            raise AppError(
                "forbidden",
                "Vous ne pouvez pas accorder à votre propre groupe une permission que "
                "vous ne détenez pas déjà.",
                403,
                {"reason": "self_escalation", "permission_code": permission.code},
            )

    existing_link = db.execute(
        select(GroupPermission).where(
            GroupPermission.group_id == group.id, GroupPermission.permission_id == permission.id
        )
    ).scalar_one_or_none()
    if existing_link is not None:
        raise AppError("conflict", "Cette permission est déjà associée à ce groupe.", 409)

    link = GroupPermission(group_id=group.id, permission_id=permission.id, created_by=actor.id)
    db.add(link)
    db.flush()
    audit.record(
        db,
        actor_member_id=actor.id,
        action="group_permission.added",
        resource_type="group",
        resource_id=group.id,
        new_value={"permission_code": permission.code},
        request=request,
    )
    return permission


def detach_permission(
    db: Session, actor: Member, request: Request | None, group: Group, permission_code: str
) -> None:
    permission = db.execute(
        select(Permission).where(Permission.code == permission_code)
    ).scalar_one_or_none()
    if permission is None:
        raise AppError(
            "not_found", "Permission introuvable.", 404, {"permission_code": permission_code}
        )

    if group.is_system:
        require_system_authority(db, actor)

    link = db.execute(
        select(GroupPermission).where(
            GroupPermission.group_id == group.id, GroupPermission.permission_id == permission.id
        )
    ).scalar_one_or_none()
    if link is None:
        raise AppError("not_found", "Cette permission n'est pas associée à ce groupe.", 404)

    db.delete(link)
    db.flush()
    audit.record(
        db,
        actor_member_id=actor.id,
        action="group_permission.removed",
        resource_type="group",
        resource_id=group.id,
        old_value={"permission_code": permission.code},
        request=request,
    )
