"""Groups router (cahier §13, §14.5, §14.6, §17.1)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.db import get_db
from app.models import Member
from app.schemas.group import (
    GroupCreate,
    GroupDeleteResponse,
    GroupListResponse,
    GroupMembersResponse,
    GroupPermissionAssignResponse,
    GroupPermissionAttach,
    GroupPermissionRemoveResponse,
    GroupPermissionsResponse,
    GroupResponse,
    GroupUpdate,
    MemberBrief,
    PermissionBrief,
)
from app.services import groups as groups_service

router = APIRouter(prefix="/groups", tags=["groups"])


@router.get(
    "",
    response_model=GroupListResponse,
    dependencies=[Depends(require_permission("eticmembers.groups.read"))],
)
def list_groups(db: Session = Depends(get_db)) -> GroupListResponse:
    items = groups_service.list_groups(db)
    return GroupListResponse(items=[GroupResponse.model_validate(g) for g in items])


@router.post("", response_model=GroupResponse, status_code=201)
def create_group(
    payload: GroupCreate,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.groups.manage")),
) -> GroupResponse:
    group = groups_service.create_group(db, current, request, payload)
    return GroupResponse.model_validate(group)


@router.get(
    "/{group_id}",
    response_model=GroupResponse,
    dependencies=[Depends(require_permission("eticmembers.groups.read"))],
)
def get_group(group_id: uuid.UUID, db: Session = Depends(get_db)) -> GroupResponse:
    group = groups_service.get_group(db, group_id)
    return GroupResponse.model_validate(group)


@router.patch("/{group_id}", response_model=GroupResponse)
def update_group(
    group_id: uuid.UUID,
    payload: GroupUpdate,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.groups.manage")),
) -> GroupResponse:
    group = groups_service.get_group(db, group_id)
    group = groups_service.update_group(db, current, request, group, payload)
    return GroupResponse.model_validate(group)


@router.delete("/{group_id}", response_model=GroupDeleteResponse)
def delete_group(
    group_id: uuid.UUID,
    request: Request,
    confirm: bool = Query(
        False, description="Confirme la suppression malgré des membres associés."
    ),
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.groups.manage")),
) -> GroupDeleteResponse:
    group = groups_service.get_group(db, group_id)
    groups_service.delete_group(db, current, request, group, confirm=confirm)
    return GroupDeleteResponse(id=group_id, deleted=True)


@router.get(
    "/{group_id}/members",
    response_model=GroupMembersResponse,
    dependencies=[Depends(require_permission("eticmembers.groups.read"))],
)
def list_group_members(group_id: uuid.UUID, db: Session = Depends(get_db)) -> GroupMembersResponse:
    """Admin view (cahier §17.1: "afficher les membres d'un groupe")."""
    group = groups_service.get_group(db, group_id)
    members = groups_service.list_group_members(db, group)
    return GroupMembersResponse(items=[MemberBrief.model_validate(m) for m in members])


@router.get(
    "/{group_id}/permissions",
    response_model=GroupPermissionsResponse,
    dependencies=[Depends(require_permission("eticmembers.groups.read"))],
)
def list_group_permissions(
    group_id: uuid.UUID, db: Session = Depends(get_db)
) -> GroupPermissionsResponse:
    """Admin view (cahier §17.1: "afficher les permissions d'un groupe")."""
    group = groups_service.get_group(db, group_id)
    permissions = groups_service.list_group_permissions(db, group)
    return GroupPermissionsResponse(items=[PermissionBrief.model_validate(p) for p in permissions])


@router.post("/{group_id}/permissions", response_model=GroupPermissionAssignResponse)
def attach_group_permission(
    group_id: uuid.UUID,
    payload: GroupPermissionAttach,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.permissions.manage")),
) -> GroupPermissionAssignResponse:
    group = groups_service.get_group(db, group_id)
    permission = groups_service.attach_permission(
        db, current, request, group, payload.permission_code
    )
    return GroupPermissionAssignResponse(group_id=group.id, permission_code=permission.code)


@router.delete(
    "/{group_id}/permissions/{permission_code}", response_model=GroupPermissionRemoveResponse
)
def detach_group_permission(
    group_id: uuid.UUID,
    permission_code: str,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.permissions.manage")),
) -> GroupPermissionRemoveResponse:
    group = groups_service.get_group(db, group_id)
    groups_service.detach_permission(db, current, request, group, permission_code)
    return GroupPermissionRemoveResponse(group_id=group.id, permission_code=permission_code)
