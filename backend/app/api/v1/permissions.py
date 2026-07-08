"""Permissions router (cahier §14)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.db import get_db
from app.models import Member
from app.schemas.permission import (
    PermissionCreate,
    PermissionDeleteResponse,
    PermissionListResponse,
    PermissionPrefixesResponse,
    PermissionResponse,
    PermissionUpdate,
)
from app.services import permissions as permissions_service

router = APIRouter(prefix="/permissions", tags=["permissions"])


@router.get(
    "",
    response_model=PermissionListResponse,
    dependencies=[Depends(require_permission("eticmembers.permissions.read"))],
)
def list_permissions(
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    app: str | None = Query(
        None,
        max_length=100,
        description="Restreint aux permissions de cette application (codes '{app}.…').",
    ),
    db: Session = Depends(get_db),
) -> PermissionListResponse:
    items, total = permissions_service.list_permissions(db, limit=limit, offset=offset, app=app)
    return PermissionListResponse(
        items=[PermissionResponse.model_validate(p) for p in items],
        total=total,
        limit=limit,
        offset=offset,
    )


# Déclaré avant "/{permission_id}" pour que le chemin littéral soit routé en priorité.
@router.get(
    "/prefixes",
    response_model=PermissionPrefixesResponse,
    dependencies=[Depends(require_permission("eticmembers.permissions.read"))],
)
def list_permission_prefixes(db: Session = Depends(get_db)) -> PermissionPrefixesResponse:
    return PermissionPrefixesResponse(items=permissions_service.list_app_prefixes(db))


@router.post("", response_model=PermissionResponse, status_code=201)
def create_permission(
    payload: PermissionCreate,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.permissions.manage")),
) -> PermissionResponse:
    permission = permissions_service.create_permission(db, current, request, payload)
    return PermissionResponse.model_validate(permission)


@router.get(
    "/{permission_id}",
    response_model=PermissionResponse,
    dependencies=[Depends(require_permission("eticmembers.permissions.read"))],
)
def get_permission(permission_id: uuid.UUID, db: Session = Depends(get_db)) -> PermissionResponse:
    permission = permissions_service.get_permission(db, permission_id)
    return PermissionResponse.model_validate(permission)


@router.patch("/{permission_id}", response_model=PermissionResponse)
def update_permission(
    permission_id: uuid.UUID,
    payload: PermissionUpdate,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.permissions.manage")),
) -> PermissionResponse:
    permission = permissions_service.get_permission(db, permission_id)
    permission = permissions_service.update_permission(db, current, request, permission, payload)
    return PermissionResponse.model_validate(permission)


@router.delete("/{permission_id}", response_model=PermissionDeleteResponse)
def delete_permission(
    permission_id: uuid.UUID,
    request: Request,
    confirm: bool = Query(
        False, description="Confirme la suppression malgré une permission encore utilisée."
    ),
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.permissions.manage")),
) -> PermissionDeleteResponse:
    permission = permissions_service.get_permission(db, permission_id)
    permissions_service.delete_permission(db, current, request, permission, confirm=confirm)
    return PermissionDeleteResponse(id=permission_id, deleted=True)
