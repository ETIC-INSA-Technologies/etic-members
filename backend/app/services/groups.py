"""Business logic for group management (cahier §13, §14.5, §14.6, §17.1, §18.3).

Anti-escalation (ARCHITECTURE.md §10, cahier §18.3):
  * system groups can only be created/modified/deleted by an actor holding the special
    ``eticmembers.critical.manage`` authorization (not a hardcoded group-name check — cahier §10.3);
  * an actor who is a member of a group cannot attach to that group a permission they do
    not already hold themselves, since that would raise their own effective permissions.
"""

from __future__ import annotations

import uuid

from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.constants import WILDCARD_PERMISSION
from app.core.errors import conflict, forbidden, not_found
from app.models import Group, GroupPermission, Member, MemberGroup, Permission
from app.schemas.group import GroupCreate, GroupUpdate
from app.services import audit, rbac
from app.services.permissions import get_permission_by_code_or_404
from app.services.rbac import require_authority_over_permissions, require_system_authority


def list_groups(db: Session) -> list[Group]:
    return list(db.execute(select(Group).order_by(Group.code)).scalars())


def get_group(db: Session, group_id: uuid.UUID) -> Group:
    group = db.get(Group, group_id)
    if group is None:
        raise not_found("Groupe introuvable.")
    return group


def get_group_by_code_or_404(db: Session, group_code: str) -> Group:
    """Resolve a group by its code. Shared by the member and position services, which
    both assign groups by code."""
    group = db.execute(select(Group).where(Group.code == group_code)).scalar_one_or_none()
    if group is None:
        raise not_found("Groupe introuvable.", group_code=group_code)
    return group


def create_group(db: Session, actor: Member, request: Request | None, data: GroupCreate) -> Group:
    existing = db.execute(select(Group).where(Group.code == data.code)).scalar_one_or_none()
    if existing is not None:
        raise conflict("Ce code de groupe existe déjà.", code=data.code)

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
    # The superadministrateur group is core: untagging it would open the door to its
    # deletion and to the loss of the last full-access account. Nobody may do it.
    if group.is_core and wants_system_change and data.is_system is False:
        raise forbidden(
            "Ce groupe est indispensable au fonctionnement de l'application : "
            "son tag critique ne peut pas être retiré.",
            reason="core_group",
            group_code=group.code,
        )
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
    if group.is_core:
        raise forbidden(
            "Ce groupe est indispensable au fonctionnement de l'application : "
            "il ne peut pas être supprimé.",
            reason="core_group",
            group_code=group.code,
        )
    if group.is_system:
        raise forbidden("Les groupes système ne sont pas supprimables.", reason="is_system")

    # Deleting a group destroys every one of its permission edges at once. ``detach_permission``
    # requires the system-override authority to remove a *single* critical permission from a
    # group; deleting the group must not be the way around that guard — it is how one would
    # disarm, in one call, every administrator holding the group.
    require_authority_over_permissions(db, actor, group.permissions)

    member_count = db.execute(
        select(func.count()).select_from(MemberGroup).where(MemberGroup.group_id == group.id)
    ).scalar_one()
    if member_count > 0 and not confirm:
        raise conflict(
            "Des membres sont encore associés à ce groupe. Renvoyez la requête avec "
            "confirm=true pour confirmer la suppression.",
            member_count=member_count,
            confirm_required=True,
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
    permission = get_permission_by_code_or_404(db, permission_code)

    if group.is_system or permission.is_system:
        require_system_authority(db, actor)

    # Anti-escalation (§18.3): an actor who belongs to this group cannot grant it a
    # permission they don't already hold — that would raise their own effective rights.
    # Membership must be *effective* (direct assignment OR inherited from a position held
    # on the current mandate), not just a row in ``member_groups``: an officer who holds
    # the group only through their mandate would otherwise slip past this guard and grant
    # themselves the permission via the inherited edge.
    # ``require_permissions_held`` compares permission *sets* and returns early for a
    # superadministrateur: ``effective_permissions`` hands back the raw ``{"*"}``, so a literal
    # ``code in actor_permissions`` test made a superadmin unable to add *any* permission to a
    # group they belong to — the wildcard means "holds everything", not "holds the code '*'".
    is_member_of_group = group.id in rbac.effective_group_ids(db, actor.id)
    if is_member_of_group:
        rbac.require_permissions_held(
            db,
            actor,
            [permission.code],
            message=(
                "Vous ne pouvez pas accorder à votre propre groupe une permission que "
                "vous ne détenez pas déjà."
            ),
            reason="self_escalation",
            permission_code=permission.code,
        )

    existing_link = db.execute(
        select(GroupPermission).where(
            GroupPermission.group_id == group.id, GroupPermission.permission_id == permission.id
        )
    ).scalar_one_or_none()
    if existing_link is not None:
        raise conflict("Cette permission est déjà associée à ce groupe.")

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
    permission = get_permission_by_code_or_404(db, permission_code)

    # The wildcard is what makes the superadministrateur group the rescue path: detaching
    # it would silently neuter every superadmin, possibly locking everyone out. Refused
    # for anyone — demote individual members instead of disarming the group.
    if group.is_core and permission.code == WILDCARD_PERMISSION:
        raise forbidden(
            "La permission '*' ne peut pas être retirée du groupe superadministrateur.",
            reason="core_group",
            group_code=group.code,
        )

    # Symmetric with attach_permission: *revoking* a critical permission is as much a rights
    # change as granting it, and must not be a way to quietly disarm a group.
    if group.is_system or permission.is_system:
        require_system_authority(db, actor)

    link = db.execute(
        select(GroupPermission).where(
            GroupPermission.group_id == group.id, GroupPermission.permission_id == permission.id
        )
    ).scalar_one_or_none()
    if link is None:
        raise not_found("Cette permission n'est pas associée à ce groupe.")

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
