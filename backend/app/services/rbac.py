"""RBAC computation: a member's effective permissions are the union of the permissions
of all their *effective* groups (cahier §10.1).

Effective groups = groups assigned directly (``member_groups``) **plus** the groups a
position mandatorily grants, but only while the member holds that position on the mandate
of the **current** mandate year (cahier §17). A group inherited from a past mandate is not
effective — someone who was president in 2024-2025 but is not today keeps none of the
president position's groups."""

from __future__ import annotations

import uuid
from collections.abc import Iterable

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.constants import WILDCARD_PERMISSION
from app.core.errors import forbidden
from app.models import (
    Application,
    ApplicationPermission,
    Group,
    GroupPermission,
    Mandate,
    Member,
    MemberGroup,
    Permission,
    PositionGroup,
)

# Special authorization required to touch is_system groups/permissions. Not part of the
# cahier's minimal permission list (§10.4) but required to satisfy §13.3/§14.3/§18.3
# ("modifiables uniquement par des administrateurs explicitement autorisés") without
# hardcoding a group name. Attached to no group by the seed: only a superadministrateur
# (wildcard) holds it out of the box. Distinct from ``eticmembers.system.manage``, which
# covers the server-management actions of the "Système" section.
SYSTEM_OVERRIDE_PERMISSION = "eticmembers.critical.manage"


def _inherited_group_ids_subquery(db: Session, member_ids: Iterable[uuid.UUID] | None):
    """SELECT of group ids inherited from positions held on the *current* mandate.

    Scoped to ``member_ids`` when given (batch case); otherwise unscoped so the caller can
    add its own ``member_id`` filter. ``current_mandate_year`` is imported lazily to avoid a
    circular import (``mandates`` depends on ``app_settings``/``audit``, not on ``rbac``)."""
    from app.services.mandates import current_mandate_year

    current = current_mandate_year(db)
    stmt = (
        select(PositionGroup.group_id, Mandate.member_id)
        .join(Mandate, Mandate.position_id == PositionGroup.position_id)
        .where(Mandate.mandate_year == current)
    )
    if member_ids is not None:
        stmt = stmt.where(Mandate.member_id.in_(list(member_ids)))
    return stmt


def effective_group_ids(db: Session, member_id: uuid.UUID) -> set[uuid.UUID]:
    """Group ids the member effectively belongs to: directly assigned + inherited from the
    position(s) held on the current mandate."""
    explicit = (
        db.execute(select(MemberGroup.group_id).where(MemberGroup.member_id == member_id))
        .scalars()
        .all()
    )
    inherited = db.execute(
        _inherited_group_ids_subquery(db, None).where(Mandate.member_id == member_id)
    ).all()
    return set(explicit) | {group_id for group_id, _member_id in inherited}


def effective_permissions(db: Session, member_id: uuid.UUID) -> set[str]:
    """Return the set of permission codes the member holds via their effective groups.

    A *superadministrateur* holds the wildcard code ``*``; it is kept as-is in the set so
    callers can detect the role, while :func:`has_permission` treats it as "holds everything".
    """
    group_ids = effective_group_ids(db, member_id)
    if not group_ids:
        return set()
    stmt = (
        select(Permission.code)
        .join(GroupPermission, GroupPermission.permission_id == Permission.id)
        .where(GroupPermission.group_id.in_(group_ids))
    )
    return {code for (code,) in db.execute(stmt).all()}


def app_visible_permission_codes(db: Session, app: Application) -> set[str]:
    """Permission codes application ``app`` is entitled to see (its "scopes").

    Two sources: every code under the app's own ``{code}.`` prefix, plus the codes
    explicitly attached through ``application_permissions`` — the only way an app sees a
    code from another prefix (e.g. ``eticmembers.members.read``), declared and audited
    from the admin. Codes of other applications never appear unless attached this way,
    and the wildcard ``*`` is excluded outright: it must never leak to a satellite.
    """
    prefixed = select(Permission.code).where(Permission.code.like(f"{app.code}.%"))
    attached = (
        select(Permission.code)
        .join(ApplicationPermission, ApplicationPermission.permission_id == Permission.id)
        .where(ApplicationPermission.application_id == app.id)
    )
    codes = {code for (code,) in db.execute(prefixed).all()}
    codes |= {code for (code,) in db.execute(attached).all()}
    codes.discard(WILDCARD_PERMISSION)
    return codes


def effective_permissions_for_app(
    db: Session, member_id: uuid.UUID, app: Application
) -> tuple[set[str], bool]:
    """The member's effective permissions restricted to what ``app`` may see.

    Returns ``(codes, is_superadmin)``. A superadministrateur's wildcard is *expanded*
    into the app-visible codes rather than exposed as ``*`` — the satellite receives the
    concrete list it can act on, nothing about the member's rights elsewhere.
    """
    visible = app_visible_permission_codes(db, app)
    held = effective_permissions(db, member_id)
    if WILDCARD_PERMISSION in held:
        return visible, True
    return held & visible, False


def has_permission(db: Session, member_id: uuid.UUID, code: str) -> bool:
    """Cheap single-permission check. A superadministrateur (wildcard ``*``) holds every
    permission, so any check succeeds for them."""
    group_ids = effective_group_ids(db, member_id)
    if not group_ids:
        return False
    stmt = (
        select(Permission.id)
        .join(GroupPermission, GroupPermission.permission_id == Permission.id)
        .where(
            GroupPermission.group_id.in_(group_ids),
            Permission.code.in_((code, WILDCARD_PERMISSION)),
        )
        .limit(1)
    )
    return db.execute(stmt).first() is not None


def _actor_id(actor: Member | uuid.UUID) -> uuid.UUID:
    return actor if isinstance(actor, uuid.UUID) else actor.id


def require_system_authority(db: Session, actor: Member | uuid.UUID, **details: object) -> None:
    """Raise 403 unless ``actor`` holds the special system-override permission."""
    if not has_permission(db, _actor_id(actor), SYSTEM_OVERRIDE_PERMISSION):
        raise forbidden(
            "Cette action nécessite une autorisation d'administration système.",
            required_permission=SYSTEM_OVERRIDE_PERMISSION,
            **details,
        )


def require_authority_over_groups(
    db: Session, actor: Member | uuid.UUID, groups: Iterable[Group]
) -> None:
    """Invariant 1 — *symmetric difference*: an RBAC edge whose endpoint is a critical group
    may not be created **nor destroyed** without the system-override authority.

    Callers must pass the groups on **both** sides of the change (added *and* removed), never
    just the resulting set: revoking a critical group is as much a rights change as granting
    it — it is how one strips an officer of their powers, and how one declassifies a critical
    position to make it deletable."""
    critical = sorted({g.code for g in groups if g.is_system})
    if critical:
        require_system_authority(db, actor, critical_groups=critical)


def require_no_self_escalation(
    db: Session,
    actor: Member | uuid.UUID,
    target_member_id: uuid.UUID,
    groups: Iterable[Group],
    *,
    via: str,
) -> None:
    """Invariant 2 — *no self-escalation*: nobody grants themselves rights they lack.

    A no-op when the actor is not the target. Otherwise the groups about to reach the actor
    (directly, or inherited from a position they are being given) may neither be critical nor
    carry a permission the actor does not already hold. ``via`` names the vector ("group",
    "position") and lands in the error payload."""
    if _actor_id(actor) != target_member_id:
        return
    # A superadministrateur holds the wildcard: no group can raise their effective rights,
    # and ``granted <= {"*"}`` would spuriously fail below.
    if is_superadmin(db, target_member_id):
        return
    groups = list(groups)
    granted = {p.code for g in groups for p in g.permissions}
    if any(g.is_system for g in groups) or not granted <= effective_permissions(
        db, target_member_id
    ):
        raise forbidden(
            "Vous ne pouvez pas vous attribuer un groupe qui augmenterait vos propres droits.",
            reason="self_escalation",
            via=via,
            group_codes=sorted(g.code for g in groups),
        )


def is_superadmin(db: Session, member_id: uuid.UUID) -> bool:
    """True when the member holds the wildcard permission (``superadministrateur``)."""
    group_ids = effective_group_ids(db, member_id)
    if not group_ids:
        return False
    stmt = (
        select(Permission.id)
        .join(GroupPermission, GroupPermission.permission_id == Permission.id)
        .where(
            GroupPermission.group_id.in_(group_ids),
            Permission.code == WILDCARD_PERMISSION,
        )
        .limit(1)
    )
    return db.execute(stmt).first() is not None


def superadmin_member_ids(db: Session, member_ids: Iterable[uuid.UUID]) -> set[uuid.UUID]:
    """Of the given member ids, return those that are super administrators (hold ``*``).

    Considers both directly assigned groups and groups inherited from the current mandate's
    position. Two queries for the whole page instead of a per-row check."""
    ids = list(member_ids)
    if not ids:
        return set()

    explicit = (
        select(MemberGroup.member_id)
        .join(GroupPermission, GroupPermission.group_id == MemberGroup.group_id)
        .join(Permission, Permission.id == GroupPermission.permission_id)
        .where(
            MemberGroup.member_id.in_(ids),
            Permission.code == WILDCARD_PERMISSION,
        )
    )
    inherited_groups = _inherited_group_ids_subquery(db, ids).subquery()
    inherited = (
        select(inherited_groups.c.member_id)
        .join(
            GroupPermission,
            GroupPermission.group_id == inherited_groups.c.group_id,
        )
        .join(Permission, Permission.id == GroupPermission.permission_id)
        .where(Permission.code == WILDCARD_PERMISSION)
    )
    result = {mid for (mid,) in db.execute(explicit).all()}
    result |= {mid for (mid,) in db.execute(inherited).all()}
    return result
