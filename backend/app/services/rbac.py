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

from sqlalchemy import ColumnElement, Select, func, or_, select, union
from sqlalchemy.orm import Session

from app.core.constants import WILDCARD_PERMISSION
from app.core.errors import AppError, forbidden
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

# Permissions that make their holder a *protected member*: the wildcard (superadministrateur)
# and the system-override authority itself. Whoever holds one of these two codes is, by
# construction, the only kind of account able to disarm the other administrators — so a member
# holding one may not be touched (edited, disabled, deleted, re-grouped, re-emailed) by an
# actor who does not hold the system-override authority. Without this rule ``members.manage``
# alone is a full escalation: it can move a superadmin's identity anchor (their e-mail) onto an
# attacker-controlled Google account, or simply disable every superadmin and decapitate the
# instance — neither of which crosses a critical gate today.
PROTECTED_MEMBER_PERMISSIONS: frozenset[str] = frozenset(
    {WILDCARD_PERMISSION, SYSTEM_OVERRIDE_PERMISSION}
)


def _current_mandate_year(db: Session) -> str:
    """The current mandate year, read through the settings process cache.

    Every permission check needs it; read from ``app_settings`` on each call, it was the
    single most repeated query of the external SSO routes. ``mandates`` is imported lazily
    to avoid a circular import (it depends on ``rbac`` for its escalation guards)."""
    from app.services.mandates import current_mandate_year_cached

    return current_mandate_year_cached(db)


def _inherited_groups_select(db: Session, *columns: ColumnElement) -> Select:
    """The ONE definition of "groups inherited from a position held on the current mandate":
    ``position_groups ⋈ mandates`` restricted to the current mandate year.

    Callers pick the columns (``PositionGroup.group_id``, plus ``Mandate.member_id`` for the
    batch reader) and add their own member scope — so the inheritance rule (which year, which
    join) cannot drift between the single-member and the batch readers."""
    return (
        select(*columns)
        .select_from(PositionGroup)
        .join(Mandate, Mandate.position_id == PositionGroup.position_id)
        .where(Mandate.mandate_year == _current_mandate_year(db))
    )


def _effective_group_ids_select(db: Session, member_id: uuid.UUID):
    """One SELECT of the member's effective group ids: directly assigned ∪ inherited from
    the position(s) held on the current mandate. Materialised by :func:`effective_group_ids`,
    embedded as an ``IN (...)`` subquery by the permission readers — so a permission check
    is a single round trip instead of "groups, then permissions"."""
    explicit = select(MemberGroup.group_id).where(MemberGroup.member_id == member_id)
    inherited = _inherited_groups_select(db, PositionGroup.group_id).where(
        Mandate.member_id == member_id
    )
    return union(explicit, inherited)


def effective_group_ids(db: Session, member_id: uuid.UUID) -> set[uuid.UUID]:
    """Group ids the member effectively belongs to: directly assigned + inherited from the
    position(s) held on the current mandate."""
    return set(db.execute(_effective_group_ids_select(db, member_id)).scalars().all())


def _held_permissions_select(
    db: Session, member_id: uuid.UUID, *, group_ids: Iterable[uuid.UUID] | None = None
) -> Select:
    """``SELECT DISTINCT permissions.code`` over the member's effective groups.

    ``group_ids`` lets a caller that already materialised the effective groups (``/ext/me``
    lists them too) pass them as a literal list instead of re-running the group subquery."""
    if group_ids is not None:
        in_groups: ColumnElement[bool] = GroupPermission.group_id.in_(list(group_ids))
    else:
        groups = _effective_group_ids_select(db, member_id).subquery()
        in_groups = GroupPermission.group_id.in_(select(groups.c.group_id))
    return (
        select(Permission.code)
        .distinct()
        .join(GroupPermission, GroupPermission.permission_id == Permission.id)
        .where(in_groups)
    )


def effective_permissions(db: Session, member_id: uuid.UUID) -> set[str]:
    """Return the set of permission codes the member holds via their effective groups.

    A *superadministrateur* holds the wildcard code ``*``; it is kept as-is in the set so
    callers can detect the role, while :func:`has_permission` treats it as "holds everything".
    """
    return {code for (code,) in db.execute(_held_permissions_select(db, member_id)).all()}


def _app_visible_criterion(app: Application) -> ColumnElement[bool]:
    """Filter "``Permission`` is one application ``app`` may see" (see
    :func:`app_visible_permission_codes` for the two sources)."""
    attached = select(ApplicationPermission.permission_id).where(
        ApplicationPermission.application_id == app.id
    )
    # `startswith(autoescape=True)`, not `like("{code}.%")`: `_` is legal in an application
    # code and is a LIKE wildcard — app `e_ic` would otherwise see every `etic.*` code.
    own_prefix = Permission.code.startswith(f"{app.code}.", autoescape=True)
    return or_(own_prefix, Permission.id.in_(attached))


def app_visible_permission_codes(db: Session, app: Application) -> set[str]:
    """Permission codes application ``app`` is entitled to see (its "scopes").

    Two sources: every code under the app's own ``{code}.`` prefix, plus the codes
    explicitly attached through ``application_permissions`` — the only way an app sees a
    code from another prefix (e.g. ``eticmembers.members.read``), declared and audited
    from the admin. Codes of other applications never appear unless attached this way,
    and the wildcard ``*`` is excluded outright: it must never leak to a satellite.
    """
    stmt = select(Permission.code).where(_app_visible_criterion(app))
    codes = {code for (code,) in db.execute(stmt).all()}
    codes.discard(WILDCARD_PERMISSION)
    return codes


def effective_permissions_for_app(
    db: Session,
    member_id: uuid.UUID,
    app: Application,
    *,
    group_ids: Iterable[uuid.UUID] | None = None,
) -> tuple[set[str], bool]:
    """The member's effective permissions restricted to what ``app`` may see.

    Returns ``(codes, is_superadmin)``. A superadministrateur's wildcard is *expanded*
    into the app-visible codes rather than exposed as ``*`` — the satellite receives the
    concrete list it can act on, nothing about the member's rights elsewhere.

    One query: "held ∩ visible", the wildcard fetched alongside so the superadmin case is
    detected without a second pass (it then costs one more query, the visible set).
    ``group_ids`` — see :func:`_held_permissions_select`.
    """
    if group_ids is not None:
        group_ids = list(group_ids)
        if not group_ids:
            return set(), False
    stmt = _held_permissions_select(db, member_id, group_ids=group_ids).where(
        or_(_app_visible_criterion(app), Permission.code == WILDCARD_PERMISSION)
    )
    held = {code for (code,) in db.execute(stmt).all()}
    if WILDCARD_PERMISSION in held:
        return app_visible_permission_codes(db, app), True
    return held, False


def has_permission(db: Session, member_id: uuid.UUID, code: str) -> bool:
    """Cheap single-permission check. A superadministrateur (wildcard ``*``) holds every
    permission, so any check succeeds for them."""
    stmt = (
        _held_permissions_select(db, member_id)
        .where(Permission.code.in_((code, WILDCARD_PERMISSION)))
        .limit(1)
    )
    return db.execute(stmt).first() is not None


def _actor_id(actor: Member | uuid.UUID) -> uuid.UUID:
    return actor if isinstance(actor, uuid.UUID) else actor.id


def _system_authority_refused(**details: object) -> AppError:
    return forbidden(
        "Cette action nécessite une autorisation d'administration système.",
        required_permission=SYSTEM_OVERRIDE_PERMISSION,
        **details,
    )


def require_system_authority(db: Session, actor: Member | uuid.UUID, **details: object) -> None:
    """Raise 403 unless ``actor`` holds the special system-override permission."""
    if not has_permission(db, _actor_id(actor), SYSTEM_OVERRIDE_PERMISSION):
        raise _system_authority_refused(**details)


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


def require_authority_over_permissions(
    db: Session, actor: Member | uuid.UUID, permissions: Iterable[Permission]
) -> None:
    """Same invariant as :func:`require_authority_over_groups`, one level down: an RBAC edge
    whose endpoint is a critical *permission* may not be created nor destroyed without the
    system-override authority — however many edges the single call destroys (deleting a group
    detaches all of its permissions at once)."""
    critical = sorted({p.code for p in permissions if p.is_system})
    if critical:
        require_system_authority(db, actor, critical_permissions=critical)


def require_no_self_escalation(
    db: Session,
    actor: Member | uuid.UUID,
    target_member_id: uuid.UUID,
    groups: Iterable[Group],
    *,
    via: str,
) -> None:
    """Invariant 2 — *nemo dat quod non habet*: nobody hands out rights they do not hold —
    **to themselves nor to anybody else**.

    The name is historical: the guard used to return immediately when the target was not the
    actor, which made it a no-op precisely where it mattered. Identity is forgeable — nothing
    stops a ``members.manage`` holder from *creating* the "somebody else" at their own Gmail
    address, handing it a powerful (non-critical, hence ungated) group and logging back in with
    it. So the comparison is on permission *sets*, never on ids:

    * target == actor: the groups about to reach them may be neither critical nor carry a
      permission they lack (``reason="self_escalation"``);
    * target != actor: the actor must already hold every permission the granted groups carry
      (``reason="grant_escalation"``). A critical group is separately gated by
      :func:`require_authority_over_groups`.

    ``via`` names the vector ("group", "position" — a position hands its groups to its holder)
    and lands in the error payload. A superadministrateur holds everything: nothing can be
    granted, to anyone, that they lack."""
    groups = list(groups)
    granted = {p.code for g in groups for p in g.permissions}
    if is_superadmin(db, _actor_id(actor)):
        return

    if _actor_id(actor) != target_member_id:
        require_permissions_held(
            db,
            actor,
            granted,
            message=(
                "Vous ne pouvez pas accorder à un membre un groupe portant des permissions "
                "que vous ne détenez pas vous-même."
            ),
            reason="grant_escalation",
            via=via,
            group_codes=sorted(g.code for g in groups),
        )
        return

    if any(g.is_system for g in groups) or not granted <= effective_permissions(
        db, target_member_id
    ):
        raise forbidden(
            "Vous ne pouvez pas vous attribuer un groupe qui augmenterait vos propres droits.",
            reason="self_escalation",
            via=via,
            group_codes=sorted(g.code for g in groups),
        )


def require_permissions_held(
    db: Session,
    actor: Member | uuid.UUID,
    codes: Iterable[str],
    *,
    message: str,
    reason: str,
    **details: object,
) -> None:
    """The set comparison behind invariant 2, reused by every path that transfers rights: a
    group given to a third party, a permission attached to a group one belongs to, an unclaimed
    identity anchor re-pointed at a new e-mail. Raises with the missing codes in the payload.

    A superadministrateur holds everything — and holds it as the raw ``"*"`` code, which no
    literal ``code in permissions`` test would ever match."""
    if is_superadmin(db, _actor_id(actor)):
        return
    missing = sorted(set(codes) - effective_permissions(db, _actor_id(actor)))
    if missing:
        raise forbidden(message, reason=reason, missing_permissions=missing, **details)


def holds_protected_rights(db: Session, member_id: uuid.UUID) -> bool:
    """True when the member holds ``*`` or the system-override permission — i.e. when they are
    one of the accounts the instance cannot be taken over without."""
    return bool(effective_permissions(db, member_id) & PROTECTED_MEMBER_PERMISSIONS)


def require_authority_over_member(
    db: Session, actor: Member | uuid.UUID, target: Member | uuid.UUID, *, action: str
) -> None:
    """Invariant 3 — *authority over the target*: any mutation aimed at a member who holds
    ``*`` or ``eticmembers.critical.manage`` requires the system-override authority.

    ``members.manage`` is the permission to administer *members*, not the permission to
    administer *administrators*. Without this rule its holder can, with no critical gate ever
    crossed: re-point a superadmin's e-mail (the identity anchor of an unclaimed bootstrap row)
    at their own Google account and inherit ``*``; or simply disable every superadmin — the API
    even tells them which ones (``is_superadmin``) — leaving nobody able to grant anything.

    A protected member is always allowed to act on themselves: holding ``*`` or the override
    permission *is* holding the override authority."""
    target_id = _actor_id(target)
    if holds_protected_rights(db, target_id):
        require_system_authority(
            db,
            actor,
            reason="protected_member",
            action=action,
            target_member_id=str(target_id),
        )


def protected_out_of_reach(
    db: Session, actor: Member | uuid.UUID, member_ids: Iterable[uuid.UUID] | Select
) -> set[uuid.UUID]:
    """Of the given members, the protected ones ``actor`` has no authority over (Invariant 3,
    batch form) — none for a holder of the system-override authority, checked first so that
    they never pay the read of the protected members. ``member_ids`` may be a one-column
    ``SELECT`` of ids, as for :func:`protected_member_ids`."""
    if has_permission(db, _actor_id(actor), SYSTEM_OVERRIDE_PERMISSION):
        return set()
    return protected_member_ids(db, member_ids)


def require_authority_over_members(
    db: Session, actor: Member | uuid.UUID, target_ids: Iterable[uuid.UUID], *, action: str
) -> None:
    """Batch form of :func:`require_authority_over_member`: refused if the batch holds any
    protected member out of the actor's authority."""
    protected = protected_out_of_reach(db, actor, target_ids)
    if protected:
        raise _system_authority_refused(
            reason="protected_member",
            action=action,
            target_member_ids=sorted(str(i) for i in protected),
        )


def active_superadmin_ids(db: Session, *, also: Iterable[uuid.UUID] = ()) -> set[uuid.UUID]:
    """Ids of the superadministrateurs who can still log in (status != disabled), plus those
    of ``also`` whatever their status — members a batch is about to reactivate."""
    also = list(also)
    can_log_in = Member.status != "disabled"
    return _member_ids_holding(
        db,
        select(Member.id).where(or_(can_log_in, Member.id.in_(also)) if also else can_log_in),
        {WILDCARD_PERMISSION},
    )


def require_not_last_superadmin(
    db: Session, target: Member | uuid.UUID, *, action: str, **details: object
) -> None:
    """Invariant 4 — *at least one active superadministrateur*.

    The ``superadministrateur`` group is protected as an object (not deletable, cannot lose the
    wildcard), but the member↔group edge was not: the last superadmin could remove their own
    group, or be disabled/deleted, and the instance would be permanently locked — nobody left
    to grant anything, the wildcard being the only way back in. Refused for everyone,
    superadmins included: this is a liveness invariant, not a permission check."""
    target_id = _actor_id(target)
    require_superadmin_remains(db, {target_id}, action=action, member_id=str(target_id), **details)


LAST_SUPERADMIN_MESSAGE = (
    "Cette action retirerait le dernier superadministrateur actif : l'application deviendrait "
    "inadministrable. Désignez d'abord un autre superadministrateur."
)


# Clé du verrou consultatif de l'invariant 4 (« ETICSA » en ASCII) : constante, partagée par
# tous les processus de l'API et par le balayage.
_SUPERADMIN_LOCK_KEY = 0x455449435341


def lock_superadmin_invariant(db: Session) -> bool:
    """Take the invariant-4 lock until the end of the transaction; False off PostgreSQL
    (the tests' SQLite runs one transaction at a time), where there is nothing to re-read."""
    if db.get_bind().dialect.name != "postgresql":
        return False
    db.execute(select(func.pg_advisory_xact_lock(_SUPERADMIN_LOCK_KEY)))
    return True


def superadmins_none_would_remain(
    db: Session,
    removed_ids: Iterable[uuid.UUID],
    *,
    also: Iterable[uuid.UUID] = (),
    lock: bool = True,
) -> set[uuid.UUID]:
    """Invariant 4, without raising: the active superadministrateurs — counting ``also``,
    members the same batch reactivates — when removing ``removed_ids`` all at once would
    leave none of them; empty when one remains (or there is none to protect). The batch
    refusal (:func:`require_superadmin_remains`), the handover sweep (which keeps them) and
    the import preview (which flags their rows) share this verdict.

    Serialized (PostgreSQL): two transactions each disabling one of the last two
    superadministrateurs would both read the other as still active, and both pass. The
    transaction-scoped lock makes the second wait for the first to end, then read what it
    committed. Every path that can remove a superadministrateur checks here, before writing,
    in the transaction that writes. Only a removal that touches an active superadministrateur
    takes it (the others cannot break the invariant), and a read-only caller (the import
    preview) passes ``lock=False``."""
    removed = set(removed_ids)
    actives = active_superadmin_ids(db, also=also)
    if lock and actives & removed and lock_superadmin_invariant(db):
        actives = active_superadmin_ids(db, also=also)  # what the lock holder committed
    return actives if actives and actives <= removed else set()


def require_superadmin_remains(
    db: Session,
    removed_ids: Iterable[uuid.UUID],
    *,
    action: str,
    also: Iterable[uuid.UUID] = (),
    **details: object,
) -> None:
    """Batch form of :func:`require_not_last_superadmin`: refused when removing
    ``removed_ids`` all at once would leave no active superadministrateur — one read of the
    active superadmins for the whole batch, counting ``also`` (members it reactivates)."""
    if superadmins_none_would_remain(db, removed_ids, also=also):
        raise forbidden(
            LAST_SUPERADMIN_MESSAGE,
            reason="last_superadmin",
            action=action,
            **details,
        )


def remains_superadmin_without_group(
    db: Session, member_id: uuid.UUID, group_id: uuid.UUID
) -> bool:
    """Would the member still hold the wildcard if ``group_id`` were taken away from them?

    Lets the callers of :func:`require_not_last_superadmin` fire only on a removal that really
    strips the wildcard — a member holding it through a second group (or through their current
    mandate's position) loses nothing.

    Under the invariant-4 lock (see :func:`superadmins_none_would_remain`): two concurrent
    removals of the last superadministrateur's two wildcard groups would otherwise each see
    the other group still there, and skip the check."""
    lock_superadmin_invariant(db)
    group_ids = effective_group_ids(db, member_id) - {group_id}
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


def is_superadmin(db: Session, member_id: uuid.UUID) -> bool:
    """True when the member holds the wildcard permission (``superadministrateur``)."""
    stmt = (
        _held_permissions_select(db, member_id)
        .where(Permission.code == WILDCARD_PERMISSION)
        .limit(1)
    )
    return db.execute(stmt).first() is not None


def superadmin_member_ids(db: Session, member_ids: Iterable[uuid.UUID]) -> set[uuid.UUID]:
    """Of the given member ids, return those that are super administrators (hold ``*``).

    Considers both directly assigned groups and groups inherited from the current mandate's
    position. Two queries for the whole page instead of a per-row check."""
    return _member_ids_holding(db, member_ids, {WILDCARD_PERMISSION})


def protected_member_ids(db: Session, member_ids: Iterable[uuid.UUID] | Select) -> set[uuid.UUID]:
    """Of the given member ids, return the *protected members* — batch counterpart of
    :func:`holds_protected_rights` (``*`` or the system-override permission)."""
    return _member_ids_holding(db, member_ids, PROTECTED_MEMBER_PERMISSIONS)


def _member_ids_holding(
    db: Session, member_ids: Iterable[uuid.UUID] | Select, codes: Iterable[str]
) -> set[uuid.UUID]:
    """Of the given member ids, those holding at least one of ``codes`` through their
    effective groups (direct ∪ inherited from the current mandate) — two queries in all.

    ``member_ids`` may also be a one-column ``SELECT`` of member ids, embedded as an ``IN``
    subquery: the ids are then never read back. It goes in as a CTE, not as a correlated
    subquery: its own subqueries (``mandates``, ``position_groups``…) must not bind to the
    tables of the queries below."""
    if isinstance(member_ids, Select):
        ids = select(member_ids.cte().c[0])
    else:
        ids = list(member_ids)
        if not ids:
            return set()
    codes = list(codes)

    explicit = (
        select(MemberGroup.member_id)
        .join(GroupPermission, GroupPermission.group_id == MemberGroup.group_id)
        .join(Permission, Permission.id == GroupPermission.permission_id)
        .where(
            MemberGroup.member_id.in_(ids),
            Permission.code.in_(codes),
        )
    )
    inherited_groups = (
        _inherited_groups_select(db, PositionGroup.group_id, Mandate.member_id)
        .where(Mandate.member_id.in_(ids))
        .subquery()
    )
    inherited = (
        select(inherited_groups.c.member_id)
        .join(
            GroupPermission,
            GroupPermission.group_id == inherited_groups.c.group_id,
        )
        .join(Permission, Permission.id == GroupPermission.permission_id)
        .where(Permission.code.in_(codes))
    )
    result = {mid for (mid,) in db.execute(explicit).all()}
    result |= {mid for (mid,) in db.execute(inherited).all()}
    return result
