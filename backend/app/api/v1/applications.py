"""Applications router — satellite application management (cahier §8.8, §8.9, §16.1.1)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from app.auth.deps import require_permission
from app.core.db import get_db
from app.models import Member
from app.schemas.application import (
    ApplicationCreate,
    ApplicationCreatedResponse,
    ApplicationDeleteResponse,
    ApplicationListResponse,
    ApplicationPermissionActionResponse,
    ApplicationPermissionAttach,
    ApplicationPermissionItem,
    ApplicationPermissionsResponse,
    ApplicationResponse,
    ApplicationUpdate,
)
from app.services import applications as applications_service

router = APIRouter(prefix="/applications", tags=["applications"])


@router.get(
    "",
    response_model=ApplicationListResponse,
    dependencies=[Depends(require_permission("eticmembers.access.manage"))],
)
def list_applications(db: Session = Depends(get_db)) -> ApplicationListResponse:
    items = applications_service.list_applications(db)
    return ApplicationListResponse(items=[ApplicationResponse.model_validate(a) for a in items])


@router.post("", response_model=ApplicationCreatedResponse, status_code=201)
def create_application(
    payload: ApplicationCreate,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.access.manage")),
) -> ApplicationCreatedResponse:
    """Create a satellite application and issue its secret. The plaintext secret is
    returned ONCE here — only its SHA-256 hash is persisted (cahier §16.1.1)."""
    app, secret = applications_service.create_application(db, current, request, payload)
    return ApplicationCreatedResponse(
        **ApplicationResponse.model_validate(app).model_dump(), secret=secret
    )


@router.get(
    "/{application_id}",
    response_model=ApplicationResponse,
    dependencies=[Depends(require_permission("eticmembers.access.manage"))],
)
def get_application(
    application_id: uuid.UUID, db: Session = Depends(get_db)
) -> ApplicationResponse:
    app = applications_service.get_application(db, application_id)
    return ApplicationResponse.model_validate(app)


@router.patch("/{application_id}", response_model=ApplicationResponse)
def update_application(
    application_id: uuid.UUID,
    payload: ApplicationUpdate,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.access.manage")),
) -> ApplicationResponse:
    app = applications_service.get_application(db, application_id)
    app = applications_service.update_application(db, current, request, app, payload)
    return ApplicationResponse.model_validate(app)


@router.delete("/{application_id}", response_model=ApplicationDeleteResponse)
def revoke_application(
    application_id: uuid.UUID,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.access.manage")),
) -> ApplicationDeleteResponse:
    """Revoke (``is_active=false``) rather than hard-delete — a revoked application can no
    longer authenticate against the API (cahier §16.1.1)."""
    app = applications_service.get_application(db, application_id)
    app = applications_service.revoke_application(db, current, request, app)
    return ApplicationDeleteResponse(id=app.id, is_active=app.is_active)


@router.post("/{application_id}/rotate-secret", response_model=ApplicationCreatedResponse)
def rotate_secret(
    application_id: uuid.UUID,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.access.manage")),
) -> ApplicationCreatedResponse:
    """Issue a new secret for the application. The previous one keeps working until
    ``previous_secret_expires_at`` (overlap window), so the satellite can be redeployed
    without downtime; a second rotation within the window drops it at once."""
    app = applications_service.get_application(db, application_id)
    secret = applications_service.rotate_secret(db, current, request, app)
    return ApplicationCreatedResponse(
        **ApplicationResponse.model_validate(app).model_dump(), secret=secret
    )


@router.post("/{application_id}/revoke-previous-secret", response_model=ApplicationResponse)
def revoke_previous_secret(
    application_id: uuid.UUID,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.access.manage")),
) -> ApplicationResponse:
    """Cut the secret replaced by the last rotation immediately instead of waiting for the
    end of the overlap window (leaked secret). Idempotent: 200 even without a previous
    secret; ``previous_secret_expires_at`` is null afterwards."""
    app = applications_service.get_application(db, application_id)
    app = applications_service.revoke_previous_secret(db, current, request, app)
    return ApplicationResponse.model_validate(app)


@router.get(
    "/{application_id}/permissions",
    response_model=ApplicationPermissionsResponse,
    dependencies=[Depends(require_permission("eticmembers.access.manage"))],
)
def list_application_permissions(
    application_id: uuid.UUID, db: Session = Depends(get_db)
) -> ApplicationPermissionsResponse:
    """Documents which permissions a satellite application uses (cahier §8.9): the attached
    scopes, and the codes under its own prefix it sees without any link."""
    app = applications_service.get_application(db, application_id)
    return ApplicationPermissionsResponse(
        items=[
            ApplicationPermissionItem.model_validate(p)
            for p in applications_service.list_application_permissions(db, app)
        ],
        own=[
            ApplicationPermissionItem.model_validate(p)
            for p in applications_service.list_own_prefix_permissions(db, app)
        ],
    )


@router.post("/{application_id}/permissions", response_model=ApplicationPermissionActionResponse)
def attach_application_permission(
    application_id: uuid.UUID,
    payload: ApplicationPermissionAttach,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.access.manage")),
) -> ApplicationPermissionActionResponse:
    app = applications_service.get_application(db, application_id)
    permission = applications_service.attach_permission(
        db, current, request, app, payload.permission_code
    )
    return ApplicationPermissionActionResponse(
        application_id=app.id, permission_code=permission.code, assigned=True
    )


@router.delete(
    "/{application_id}/permissions/{permission_code}",
    response_model=ApplicationPermissionActionResponse,
)
def detach_application_permission(
    application_id: uuid.UUID,
    permission_code: str,
    request: Request,
    db: Session = Depends(get_db),
    current: Member = Depends(require_permission("eticmembers.access.manage")),
) -> ApplicationPermissionActionResponse:
    app = applications_service.get_application(db, application_id)
    applications_service.detach_permission(db, current, request, app, permission_code)
    return ApplicationPermissionActionResponse(
        application_id=app.id, permission_code=permission_code, removed=True
    )
