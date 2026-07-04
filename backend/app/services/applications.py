"""Business logic for satellite application management (cahier §8.8, §8.9, §16.1.1).

Secrets: a plaintext secret is generated on creation/rotation, returned to the caller
exactly once, and only its SHA-256 ``secret_hash`` (via ``auth.satellite.hash_secret``)
is persisted — matching the foundation's satellite-auth mechanism.
"""

from __future__ import annotations

import secrets
import uuid

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import satellite
from app.core.errors import AppError
from app.models import Application, ApplicationPermission, Member, Permission
from app.schemas.application import ApplicationCreate, ApplicationUpdate
from app.services import audit


def list_applications(db: Session) -> list[Application]:
    return list(db.execute(select(Application).order_by(Application.code)).scalars())


def get_application(db: Session, application_id: uuid.UUID) -> Application:
    app = db.get(Application, application_id)
    if app is None:
        raise AppError("not_found", "Application introuvable.", 404)
    return app


def _generate_secret() -> str:
    return secrets.token_urlsafe(32)


def create_application(
    db: Session, actor: Member, request: Request | None, data: ApplicationCreate
) -> tuple[Application, str]:
    existing = db.execute(
        select(Application).where(Application.code == data.code)
    ).scalar_one_or_none()
    if existing is not None:
        raise AppError("conflict", "Ce code d'application existe déjà.", 409, {"code": data.code})

    plaintext_secret = _generate_secret()
    app = Application(
        code=data.code,
        name=data.name,
        description=data.description,
        base_url=data.base_url,
        is_active=True,
        secret_hash=satellite.hash_secret(plaintext_secret),
    )
    db.add(app)
    db.flush()
    audit.record(
        db,
        actor_member_id=actor.id,
        action="application.created",
        resource_type="application",
        resource_id=app.id,
        new_value={"code": app.code, "name": app.name},
        request=request,
    )
    return app, plaintext_secret


def update_application(
    db: Session,
    actor: Member,
    request: Request | None,
    app: Application,
    data: ApplicationUpdate,
) -> Application:
    old_value = {
        "name": app.name,
        "description": app.description,
        "base_url": app.base_url,
        "is_active": app.is_active,
    }
    if data.name is not None:
        app.name = data.name
    if data.description is not None:
        app.description = data.description
    if data.base_url is not None:
        app.base_url = data.base_url
    if data.is_active is not None:
        app.is_active = data.is_active
    db.flush()

    new_value = {
        "name": app.name,
        "description": app.description,
        "base_url": app.base_url,
        "is_active": app.is_active,
    }
    audit.record(
        db,
        actor_member_id=actor.id,
        action="application.updated",
        resource_type="application",
        resource_id=app.id,
        old_value=old_value,
        new_value=new_value,
        request=request,
    )
    return app


def revoke_application(
    db: Session, actor: Member, request: Request | None, app: Application
) -> Application:
    """``DELETE /applications/{id}``: revoke rather than hard-delete (cahier §16.1.1) — a
    revoked application can no longer authenticate against ``auth/satellite.py``."""
    if app.is_active:
        app.is_active = False
        db.flush()
        audit.record(
            db,
            actor_member_id=actor.id,
            action="application.revoked",
            resource_type="application",
            resource_id=app.id,
            request=request,
        )
    return app


def rotate_secret(db: Session, actor: Member, request: Request | None, app: Application) -> str:
    plaintext_secret = _generate_secret()
    app.secret_hash = satellite.hash_secret(plaintext_secret)
    db.flush()
    audit.record(
        db,
        actor_member_id=actor.id,
        action="application.secret_rotated",
        resource_type="application",
        resource_id=app.id,
        request=request,
    )
    return plaintext_secret


def list_application_permissions(db: Session, app: Application) -> list[str]:
    stmt = (
        select(Permission.code)
        .join(ApplicationPermission, ApplicationPermission.permission_id == Permission.id)
        .where(ApplicationPermission.application_id == app.id)
        .order_by(Permission.code)
    )
    return [code for (code,) in db.execute(stmt).all()]


def attach_permission(
    db: Session, actor: Member, request: Request | None, app: Application, permission_code: str
) -> Permission:
    permission = db.execute(
        select(Permission).where(Permission.code == permission_code)
    ).scalar_one_or_none()
    if permission is None:
        raise AppError(
            "not_found", "Permission introuvable.", 404, {"permission_code": permission_code}
        )

    existing = db.execute(
        select(ApplicationPermission).where(
            ApplicationPermission.application_id == app.id,
            ApplicationPermission.permission_id == permission.id,
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise AppError("conflict", "Cette permission est déjà associée à cette application.", 409)

    link = ApplicationPermission(application_id=app.id, permission_id=permission.id)
    db.add(link)
    db.flush()
    audit.record(
        db,
        actor_member_id=actor.id,
        action="application_permission.added",
        resource_type="application",
        resource_id=app.id,
        new_value={"permission_code": permission.code},
        request=request,
    )
    return permission


def detach_permission(
    db: Session, actor: Member, request: Request | None, app: Application, permission_code: str
) -> None:
    permission = db.execute(
        select(Permission).where(Permission.code == permission_code)
    ).scalar_one_or_none()
    if permission is None:
        raise AppError(
            "not_found", "Permission introuvable.", 404, {"permission_code": permission_code}
        )

    link = db.execute(
        select(ApplicationPermission).where(
            ApplicationPermission.application_id == app.id,
            ApplicationPermission.permission_id == permission.id,
        )
    ).scalar_one_or_none()
    if link is None:
        raise AppError("not_found", "Cette permission n'est pas associée à cette application.", 404)

    db.delete(link)
    db.flush()
    audit.record(
        db,
        actor_member_id=actor.id,
        action="application_permission.removed",
        resource_type="application",
        resource_id=app.id,
        old_value={"permission_code": permission.code},
        request=request,
    )
