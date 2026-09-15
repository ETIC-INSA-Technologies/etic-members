"""Business logic for satellite application management (cahier §8.8, §8.9, §16.1.1).

Secrets: a plaintext secret is generated on creation/rotation, returned to the caller
exactly once, and only its SHA-256 ``secret_hash`` (via ``auth.satellite.hash_secret``)
is persisted. A rotation keeps the replaced hash as ``previous_secret_hash`` for an overlap
window (APPLICATION_SECRET_OVERLAP_SECONDS), see ``auth/satellite.py``.
"""

from __future__ import annotations

import secrets
import uuid
from datetime import timedelta
from urllib.parse import urlsplit

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import satellite
from app.core import clock
from app.core.config import settings
from app.core.constants import ETIC_MEMBERS_APP_CODE, WILDCARD_PERMISSION
from app.core.errors import AppError, conflict, not_found
from app.models import Application, ApplicationPermission, Member, Permission
from app.schemas.application import ApplicationCreate, ApplicationUpdate
from app.services import audit
from app.services.permissions import get_permission_by_code_or_404
from app.services.rbac import require_authority_over_permissions


def _serialize_redirect_uris(uris: list[str]) -> str | None:
    """Validate and store the SSO callback whitelist (one URI per line, exact-match).

    https is required outside development — except plain-host localhost callbacks, so a
    satellite can be developed against a deployed ETIC Members. Fragments are refused
    (they never reach the satellite backend and only invite confusion); so are query
    strings (the code/state parameters are appended by us, and an attacker-chosen fixed
    query has no legitimate use)."""
    cleaned: list[str] = []
    for uri in uris:
        uri = uri.strip()
        if not uri:
            continue
        parts = urlsplit(uri)
        is_localhost = parts.hostname in ("localhost", "127.0.0.1")
        if parts.scheme not in ("http", "https") or not parts.netloc:
            raise AppError("invalid_redirect_uri", f"URL de retour invalide : {uri}", 400)
        if parts.scheme == "http" and settings.is_production and not is_localhost:
            raise AppError(
                "invalid_redirect_uri",
                f"URL de retour non https refusée en production : {uri}",
                400,
            )
        if parts.fragment or parts.query:
            raise AppError(
                "invalid_redirect_uri",
                f"URL de retour avec query ou fragment refusée : {uri}",
                400,
            )
        if uri not in cleaned:
            cleaned.append(uri)
    return "\n".join(cleaned) or None


def list_applications(db: Session) -> list[Application]:
    return list(db.execute(select(Application).order_by(Application.code)).scalars())


def get_application(db: Session, application_id: uuid.UUID) -> Application:
    app = db.get(Application, application_id)
    if app is None:
        raise not_found("Application introuvable.")
    return app


def _generate_secret() -> str:
    return secrets.token_urlsafe(32)


def create_application(
    db: Session, actor: Member, request: Request | None, data: ApplicationCreate
) -> tuple[Application, str]:
    # rbac.app_visible_permission_codes grants every code under the app's own prefix: an
    # application named after the central app would inherit all eticmembers.* scopes.
    if data.code == ETIC_MEMBERS_APP_CODE:
        raise AppError(
            "validation_error",
            "Ce code d'application est réservé à ETIC Members.",
            422,
            {"code": data.code},
        )

    existing = db.execute(
        select(Application).where(Application.code == data.code)
    ).scalar_one_or_none()
    if existing is not None:
        raise conflict("Ce code d'application existe déjà.", code=data.code)

    plaintext_secret = _generate_secret()
    app = Application(
        code=data.code,
        name=data.name,
        description=data.description,
        base_url=data.base_url,
        is_active=True,
        secret_hash=satellite.hash_secret(plaintext_secret),
        sso_enabled=data.sso_enabled,
        redirect_uris=_serialize_redirect_uris(data.redirect_uris),
    )
    db.add(app)
    db.flush()
    audit.record(
        db,
        actor_member_id=actor.id,
        action="application.created",
        resource_type="application",
        resource_id=app.id,
        new_value={
            "code": app.code,
            "name": app.name,
            "sso_enabled": app.sso_enabled,
            "redirect_uris": app.redirect_uri_list,
        },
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
        "sso_enabled": app.sso_enabled,
        "redirect_uris": app.redirect_uri_list,
    }
    if data.name is not None:
        app.name = data.name
    if data.description is not None:
        app.description = data.description
    if data.base_url is not None:
        app.base_url = data.base_url
    revoked = data.is_active is False and app.is_active
    if data.is_active is not None:
        app.is_active = data.is_active
    if revoked:
        # A revoked application authenticates with NEITHER of its secrets: the overlap window
        # does not survive a revocation, and a later reactivation must not revive it.
        app.previous_secret_hash = None
        app.previous_secret_expires_at = None
    if data.sso_enabled is not None:
        app.sso_enabled = data.sso_enabled
    if data.redirect_uris is not None:
        app.redirect_uris = _serialize_redirect_uris(data.redirect_uris)
    db.flush()

    new_value = {
        "name": app.name,
        "description": app.description,
        "base_url": app.base_url,
        "is_active": app.is_active,
        "sso_enabled": app.sso_enabled,
        "redirect_uris": app.redirect_uri_list,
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
    if revoked:
        audit.record(
            db,
            actor_member_id=actor.id,
            action="application.revoked",
            resource_type="application",
            resource_id=app.id,
            request=request,
        )
    return app


def delete_application(
    db: Session, actor: Member, request: Request | None, app: Application
) -> None:
    """``DELETE /applications/{id}``: definitive deletion, leaving no trace of the application
    but the audit log. Revocation (``PATCH is_active=false``) is the reversible gesture.

    Goes with it:
    - its scopes (``application_permissions``, ORM cascade);
    - its SSO codes and refresh tokens (``ondelete=CASCADE``): its members' sessions end;
    - the permissions under its own prefix, with their links to groups and to other
      applications. Every permission must belong to a declared application
      (``services/permissions.create_permission``): left behind, they would be orphans, and
      silently handed to any future application reusing the code.

    ``logs.application_id`` goes NULL (``ondelete=SET NULL``, applied by the database as the
    table owner — the runtime role cannot UPDATE ``logs``). Destroying edges to critical
    permissions takes the same authority as detaching them one by one."""
    scopes = [link.permission for link in app.permission_links]
    own = list_own_prefix_permissions(db, app)
    require_authority_over_permissions(db, actor, [*scopes, *own])

    audit.record(
        db,
        actor_member_id=actor.id,
        action="application.deleted",
        resource_type="application",
        resource_id=app.id,
        old_value={
            "code": app.code,
            "name": app.name,
            "is_active": app.is_active,
            "scopes": sorted(p.code for p in scopes),
            "own_permissions": [p.code for p in own],
        },
        request=request,
    )
    for permission in own:
        audit.record(
            db,
            actor_member_id=actor.id,
            action="permission.deleted",
            resource_type="permission",
            resource_id=permission.id,
            old_value={"code": permission.code, "name": permission.name},
            new_value={"reason": "application_deleted", "application_code": app.code},
            request=request,
        )
        db.delete(permission)
    db.delete(app)
    db.flush()


def rotate_secret(db: Session, actor: Member, request: Request | None, app: Application) -> str:
    """Issue a new secret; the replaced one stays valid for the overlap window.

    Only ONE previous secret is kept: rotating twice inside the window drops the older one
    outright. To kill the old secret at once (leaked secret), :func:`revoke_previous_secret`.
    """
    plaintext_secret = _generate_secret()
    expires_at = (
        clock.now() + timedelta(seconds=settings.APPLICATION_SECRET_OVERLAP_SECONDS)
        if app.secret_hash
        else None
    )
    app.previous_secret_hash = app.secret_hash
    app.previous_secret_expires_at = expires_at
    app.secret_hash = satellite.hash_secret(plaintext_secret)
    db.flush()
    audit.record(
        db,
        actor_member_id=actor.id,
        action="application.secret_rotated",
        resource_type="application",
        resource_id=app.id,
        # No deadline to announce when there was no secret to keep: the audit must not
        # claim an overlap window that does not exist.
        new_value={"previous_secret_expires_at": expires_at.isoformat()} if expires_at else None,
        request=request,
    )
    return plaintext_secret


def revoke_previous_secret(
    db: Session, actor: Member, request: Request | None, app: Application
) -> Application:
    """End the overlap window NOW: the secret replaced by the last rotation stops
    authenticating immediately (a rotation made because the secret leaked must not leave it
    usable for 24 h). Idempotent: without a previous secret, nothing to do and no audit."""
    if app.previous_secret_hash is None and app.previous_secret_expires_at is None:
        return app
    old_expires_at = app.previous_secret_expires_at
    app.previous_secret_hash = None
    app.previous_secret_expires_at = None
    db.flush()
    audit.record(
        db,
        actor_member_id=actor.id,
        action="application.previous_secret_revoked",
        resource_type="application",
        resource_id=app.id,
        old_value=(
            {"previous_secret_expires_at": old_expires_at.isoformat()} if old_expires_at else None
        ),
        request=request,
    )
    return app


def list_application_permissions(db: Session, app: Application) -> list[Permission]:
    stmt = (
        select(Permission)
        .join(ApplicationPermission, ApplicationPermission.permission_id == Permission.id)
        .where(ApplicationPermission.application_id == app.id)
        .order_by(Permission.code)
    )
    return list(db.execute(stmt).scalars().all())


def list_own_prefix_permissions(db: Session, app: Application) -> list[Permission]:
    """Permissions under the app's own prefix — visible to it without any link (same
    criterion as ``rbac._app_visible_criterion``)."""
    stmt = (
        select(Permission)
        .where(Permission.code.startswith(f"{app.code}.", autoescape=True))
        .order_by(Permission.code)
    )
    return list(db.execute(stmt).scalars().all())


def attach_permission(
    db: Session, actor: Member, request: Request | None, app: Application, permission_code: str
) -> Permission:
    permission = get_permission_by_code_or_404(db, permission_code)

    # Links that would have no effect are refused rather than stored: ``*`` is always stripped
    # from an app's scopes (it would read as « full access » while granting nothing), and a
    # code under the app's own prefix is already visible to it. Detaching stays open, so a
    # legacy link of either kind can still be removed.
    if permission.code == WILDCARD_PERMISSION:
        raise AppError(
            "invalid_application_permission",
            "Le joker « * » ne peut pas être rattaché à une application.",
            400,
        )
    if permission.code.startswith(f"{app.code}."):
        raise AppError(
            "invalid_application_permission",
            "Cette permission appartient déjà à l'application (même préfixe) : "
            "inutile de la rattacher.",
            400,
        )

    # Symmetric with ``groups.attach_permission``: widening a satellite's scope to a critical
    # permission is a critical RBAC edge — the app then sees (and acts on) that code for every
    # member holding it. Guarded by the same authority, or the application route would be the
    # unguarded way to expose what the group route protects.
    require_authority_over_permissions(db, actor, [permission])

    existing = db.execute(
        select(ApplicationPermission).where(
            ApplicationPermission.application_id == app.id,
            ApplicationPermission.permission_id == permission.id,
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise conflict("Cette permission est déjà associée à cette application.")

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
    permission = get_permission_by_code_or_404(db, permission_code)

    # Même autorité que pour l'attacher : dans ce modèle, accorder et révoquer sont deux faces
    # d'un même pouvoir, et c'est un invariant tenu partout ailleurs (``groups.detach_permission``,
    # ``require_authority_over_groups`` qui garde la différence symétrique). Retirer une permission
    # critique à un satellite le prive brutalement de ce qu'il sait des droits de ses utilisateurs :
    # laisser un ``access.manage`` le faire ferait de la route « application » la porte dérobée de
    # ce que la route « groupe » protège.
    require_authority_over_permissions(db, actor, [permission])

    link = db.execute(
        select(ApplicationPermission).where(
            ApplicationPermission.application_id == app.id,
            ApplicationPermission.permission_id == permission.id,
        )
    ).scalar_one_or_none()
    if link is None:
        raise not_found("Cette permission n'est pas associée à cette application.")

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
