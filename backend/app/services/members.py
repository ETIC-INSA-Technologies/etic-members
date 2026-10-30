"""Business logic for member management (cahier §12, §13.5, §13.6, §18.3).

Endpoints stay thin; all queries, validation and audit calls live here. Every mutation
follows: permission check (done by the router via ``require_permission``) -> work in the
request transaction (``flush``, never ``commit``) -> ``audit.record(...)``.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth.session import bump_token_version
from app.core.constants import BOOTSTRAP_SUB_PREFIX
from app.core.errors import AppError, conflict, forbidden, not_found
from app.core.query import order_by_nulls_lowest
from app.models import Group, Mandate, Member, MemberGroup, Position, PositionGroup
from app.models.member import MEMBER_STATUSES
from app.schemas.me import MeUpdate
from app.schemas.member import MemberCreate, MemberUpdate
from app.services import audit, rbac
from app.services.groups import get_group_by_code_or_404
from app.services.mandates import current_mandate_year

# Sort keys the listing accepts, mapped to the ORM column(s) to order by. A key mapping to
# several columns sorts by them in sequence. "name" mirrors the displayed "Prénom Nom", so
# it orders by first name then last name.
SORTABLE_FIELDS: dict[str, tuple] = {
    "name": (Member.first_name, Member.last_name),
    "first_name": (Member.first_name,),
    "last_name": (Member.last_name,),
    "gender": (Member.gender,),
    "email": (Member.email,),
    "status": (Member.status,),
    "account_type": (Member.account_type,),
    "role": (Member.role,),
    "phone": (Member.phone,),
    "birth_date": (Member.birth_date,),
    "email_verified": (Member.email_verified,),
    "created_at": (Member.created_at,),
    "last_login_at": (Member.last_login_at,),
}

#: Tri sur le poste occupé — hors de ``SORTABLE_FIELDS`` parce que ce n'est pas une colonne de
#: ``members`` : c'est une sous-requête, et elle dépend de l'année de mandat en cours, donc de la
#: base. La clé est celle du champ de l'API (``MemberListItem.current_positions``), comme les
#: autres. Voir :func:`_current_position_name`.
CURRENT_POSITION_SORT = "current_positions"

#: Tout ce que ``GET /members`` accepte comme champ de tri. Un tuple, pas un ensemble : le 422
#: énumère les valeurs autorisées, et leur ordre ne doit pas changer d'une exécution à l'autre.
SORT_KEYS: tuple[str, ...] = (*SORTABLE_FIELDS, CURRENT_POSITION_SORT)


def _current_position_name(db: Session):
    """Le nom du poste du membre sur l'année de mandat en cours, en expression triable.

    Sous-requête corrélée plutôt qu'une jointure : une jointure dupliquerait le membre qui
    porterait deux mandats sur la même année (les lignes antérieures à la contrainte en ont),
    et fausserait la pagination. ``min`` choisit alors le même nom que celui qu'on lit dans la
    cellule : ``current_positions_by_member`` trie les noms et la cellule les affiche joints,
    donc le premier mot affiché *est* la clé de tri.
    """
    return (
        select(func.min(Position.name))
        .select_from(Mandate)
        .join(Position, Position.id == Mandate.position_id)
        .where(
            Mandate.member_id == Member.id,
            Mandate.mandate_year == current_mandate_year(db),
        )
        .correlate(Member)
        .scalar_subquery()
    )


def _clear_foreign_type_fields(member: Member) -> dict[str, object]:
    """Null out the profile fields that do not belong to ``member``'s account type
    (person vs functional). Returns the fields that were actually cleared, mapped to their
    previous (JSON-serialisable) value, for auditing."""
    cleared: dict[str, object] = {}
    for field in member.foreign_type_fields():
        current = getattr(member, field)
        if current is not None:
            cleared[field] = current.isoformat() if hasattr(current, "isoformat") else current
            setattr(member, field, None)
    return cleared


def set_status(member: Member, status: str) -> str:
    """Move ``member`` to ``status``, keeping the ``disabled_at`` bookkeeping straight.

    The single place that knows what a status change *means* (cahier §12.4): disabling cuts
    access — sessions are stateless and re-read the status on every request, so the moment
    ``disabled_at`` is stamped the member is out — and reactivating clears the stamp. Every
    path that moves a status goes through here: the admin edit, the disable and delete
    endpoints, and the handover applying a status it deferred to the changeover day.

    Returns the previous status (what the callers audit as ``old_value``).
    """
    old_status = member.status
    if status == "disabled":
        member.disabled_at = datetime.now(UTC)
    elif member.status == "disabled":
        member.disabled_at = None
    member.status = status
    return old_status


def update_preferences(db: Session, member: Member, *, theme: str | None) -> None:
    """Apply the member's own interface preferences; an absent (``None``) field is left alone.

    The single write path for preferences, shared by the admin ``PATCH /me/preferences`` and
    the external ``PATCH /api/ext/v1/me/preferences``: one value for the whole suite. The
    policy is the same on both routes — the member's own authentication is enough, no
    permission or scope, because a display choice grants nothing and exposes nothing — and it
    is not audited: the journal records changes to data, not to how a page is painted.
    """
    if theme is not None:
        member.theme = theme
        db.flush()


def get_member_or_404(db: Session, member_id: uuid.UUID) -> Member:
    member = db.get(Member, member_id)
    if member is None:
        raise not_found("Membre introuvable.")
    return member


# Acting on one's OWN record is governed by the ``profile.*`` pair, granted to every member
# through the `membre` group. Acting on someone else's requires the admin ``members.*`` pair.
# Self-access is therefore an explicit, revocable, auditable permission — not a hardcoded
# ``current.id == member.id`` bypass.
PROFILE_READ_PERMISSION = "eticmembers.profile.read"
PROFILE_UPDATE_PERMISSION = "eticmembers.profile.update"
MEMBERS_READ_PERMISSION = "eticmembers.members.read"
MEMBERS_MANAGE_PERMISSION = "eticmembers.members.manage"

# The only profile fields a member may change on themselves, per account type. Everything
# else (email, status, account_type, google_sub, groups, external ids, membership form) stays
# admin-only: allowing self-edits there would be a privilege-escalation or identity-spoofing
# vector. Fields of the *other* account type sent in the payload are ignored, mirroring the
# person/functional invariant enforced by ``_clear_foreign_type_fields``.
#
# ``notes`` is common to both types (it belongs to neither ``*_ONLY_FIELDS`` list), so it sits
# in both tuples: a member of either kind may edit their own note.
SELF_EDITABLE_FIELDS = ("gender", "first_name", "last_name", "phone", "birth_date", "notes")
FUNCTIONAL_SELF_EDITABLE_FIELDS = ("role", "notes")


def _require_permission(db: Session, current: Member, code: str) -> None:
    if not rbac.has_permission(db, current.id, code):
        raise forbidden(required_permission=code)


def _has_profile_access(
    db: Session, current: Member, member: Member, *, self_code: str, other_code: str
) -> bool:
    """Whether ``current`` may act on ``member`` under the ``self_code``/``other_code`` pair.

    Non-raising twin of :func:`_assert_profile_access`, for callers that must *degrade* rather
    than fail — ``GET /me`` omits the profile block instead of 403-ing, so the SPA can still
    boot and explain the situation."""
    if current.id != member.id:
        return rbac.has_permission(db, current.id, other_code)
    return rbac.has_permission(db, current.id, self_code) or rbac.has_permission(
        db, current.id, other_code
    )


def _assert_profile_access(
    db: Session, current: Member, member: Member, *, self_code: str, other_code: str
) -> None:
    """On someone else's record, only ``other_code`` (the admin permission) grants access. On
    one's own, ``self_code`` is enough — but ``other_code`` also grants it, since it is
    strictly broader: an admin who may edit every member must not be locked out of their own
    record just because they lack the self permission."""
    if not _has_profile_access(db, current, member, self_code=self_code, other_code=other_code):
        raise forbidden(required_permission=other_code if current.id != member.id else self_code)


def can_read_profile(db: Session, current: Member, member: Member) -> bool:
    """Non-raising variant of :func:`assert_profile_read_access`."""
    return _has_profile_access(
        db, current, member, self_code=PROFILE_READ_PERMISSION, other_code=MEMBERS_READ_PERMISSION
    )


def assert_profile_read_access(db: Session, current: Member, member: Member) -> None:
    """Read a member's profile: own -> ``profile.read``, someone else's -> ``members.read``."""
    _assert_profile_access(
        db, current, member, self_code=PROFILE_READ_PERMISSION, other_code=MEMBERS_READ_PERMISSION
    )


def assert_profile_write_access(db: Session, current: Member, member: Member) -> None:
    """Change a member's self-editable data (phone, profile photo): own -> ``profile.update``,
    someone else's -> ``members.manage``."""
    _assert_profile_access(
        db,
        current,
        member,
        self_code=PROFILE_UPDATE_PERMISSION,
        other_code=MEMBERS_MANAGE_PERMISSION,
    )


def assert_members_update_access(db: Session, current: Member) -> None:
    """Change admin-only member data (membership form, status, groups…). Always requires
    ``members.manage``, **including on one's own record** — being the subject of a document
    does not authorize replacing it."""
    _require_permission(db, current, MEMBERS_MANAGE_PERMISSION)


# Columns a member row cannot live without: they may be *changed* by a PATCH, never emptied.
# Every other updatable field is nullable, and an explicit null clears it.
NON_CLEARABLE_FIELDS = ("email", "status", "account_type")


def _reject_null_on_required_fields(data: MemberUpdate, provided: set[str]) -> None:
    for field in NON_CLEARABLE_FIELDS:
        if field in provided and getattr(data, field) is None:
            raise AppError(
                "validation_error",
                "Ce champ est obligatoire et ne peut pas être vidé.",
                422,
                {"field": field},
            )


def _direct_members_of_group(group_code: str):
    """SELECT of the ids of members the group is directly assigned to."""
    return (
        select(MemberGroup.member_id)
        .join(Group, Group.id == MemberGroup.group_id)
        .where(Group.code == group_code)
    )


def _position_members_of_group(db: Session, group_code: str):
    """SELECT of the ids of members holding, on the current mandate year, a position that
    imposes the group."""
    # Same inheritance rule as the permission checks (``rbac._inherited_groups_select``):
    # one definition of "which year, which join", only the columns and the scope differ.
    return (
        rbac._inherited_groups_select(db, Mandate.member_id)
        .join(Group, Group.id == PositionGroup.group_id)
        .where(Group.code == group_code)
    )


def list_members(
    db: Session,
    *,
    status: str | None = None,
    group: str | None = None,
    account_type: str | None = None,
    search: str | None = None,
    sort_by: str = "created_at",
    sort_dir: str = "desc",
    limit: int = 50,
    offset: int = 0,
) -> tuple[list[Member], int]:
    """Filtered, sorted, paginated member listing (cahier §12.1)."""
    stmt = select(Member)
    count_stmt = select(Member.id)

    if account_type:
        stmt = stmt.where(Member.account_type == account_type)
        count_stmt = count_stmt.where(Member.account_type == account_type)

    if group:
        # "Belongs to the group" means *effectively*: directly assigned, or inherited from a
        # position held on the current mandate year — the same two sources as
        # ``rbac.effective_group_ids``. Expressed as two ``IN`` subqueries rather than joins,
        # so a member never appears twice when both sources match.
        cond = or_(
            Member.id.in_(_direct_members_of_group(group)),
            Member.id.in_(_position_members_of_group(db, group)),
        )
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)

    if status:
        stmt = stmt.where(Member.status == status)
        count_stmt = count_stmt.where(Member.status == status)

    if search:
        like = f"%{search}%"
        cond = or_(
            Member.first_name.ilike(like),
            Member.last_name.ilike(like),
            # Functional accounts have no name; their role is their human label.
            Member.role.ilike(like),
            Member.email.ilike(like),
        )
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)

    total = db.execute(select(func.count()).select_from(count_stmt.subquery())).scalar_one()

    descending = sort_dir == "desc"
    if sort_by == CURRENT_POSITION_SORT:
        # Seul tri à ne pas suivre `order_by_nulls_lowest` : « sans poste » n'est pas un poste
        # plus petit que les autres, c'est l'absence de poste. Trier par poste, c'est vouloir
        # lire les postes — ils passent donc devant dans les deux sens, et les membres qui n'en
        # ont pas ferment la liste. Sans quoi un clic sur « Poste » n'afficherait, en ordre
        # croissant, que des « — » sur toute la première page.
        column = _current_position_name(db)
        order_by = [column.desc().nulls_last() if descending else column.asc().nulls_last()]
    else:
        columns = SORTABLE_FIELDS.get(sort_by, SORTABLE_FIELDS["created_at"])
        order_by = order_by_nulls_lowest(columns, descending=descending)
    # Stable tiebreaker so equal keys keep a deterministic order across pages.
    order_by.append(Member.id.asc())
    stmt = stmt.order_by(*order_by).limit(limit).offset(offset)
    items = list(db.execute(stmt).scalars().all())
    return items, total


def get_member_detail(db: Session, member_id: uuid.UUID) -> Member:
    """Return the ORM member; the router assembles the response schema (needs relationships
    + effective permissions, which live at different layers)."""
    return get_member_or_404(db, member_id)


def create_member(
    db: Session,
    *,
    data: MemberCreate,
    actor: Member,
    request=None,
) -> Member:
    """Create a member (cahier §12.3). 409 on duplicate google_sub/email.

    When ``google_sub`` is omitted, the member is added by email only: it gets a
    ``bootstrap:<email>`` placeholder and its real Google sub is completed on first login
    (app.auth.deps._try_bootstrap_relink). Access is gated by RBAC groups (none granted
    here) and by the ``disabled`` status, not by creation."""
    by_email_only = not (data.google_sub and data.google_sub.strip())
    if by_email_only:
        google_sub = f"{BOOTSTRAP_SUB_PREFIX}{data.email}"
    else:
        google_sub = data.google_sub
    status = data.status or "active"

    # Les deux unicités (google_sub, email) se vérifient en UNE requête, pas deux : l'import
    # CSV appelle cette fonction par ligne, et à 500 lignes chaque aller-retour économisé est
    # multiplié d'autant. On ramène les collisions des deux colonnes d'un coup, puis on
    # distingue laquelle a sauté — les deux messages d'erreur restent distincts, c'est ce que
    # l'utilisateur doit lire pour corriger sa ligne.
    clashes = (
        db.execute(
            select(Member).where(or_(Member.google_sub == google_sub, Member.email == data.email))
        )
        .scalars()
        .all()
    )
    if any(m.google_sub == google_sub for m in clashes):
        raise conflict("Ce compte Google est déjà associé à un membre.", field="google_sub")
    if any(m.email == data.email for m in clashes):
        raise conflict("Cette adresse e-mail est déjà utilisée.", field="email")

    member = Member(
        google_sub=google_sub,
        email=data.email,
        email_verified=False,
        gender=data.gender,
        first_name=data.first_name,
        last_name=data.last_name,
        phone=data.phone,
        birth_date=data.birth_date,
        role=data.role,
        hubspot_id=data.hubspot_id,
        slack_id=data.slack_id,
        notes=data.notes,
        status=status,
        # ``disabled_at`` is derived from the status, on creation as on update: a member added
        # straight as « disabled » (the CSV import can, its file carries a status column) would
        # otherwise be disabled with no record of since when.
        disabled_at=datetime.now(UTC) if status == "disabled" else None,
        account_type=data.account_type or "person",
    )
    # Drop any field that does not belong to the chosen account type (person vs functional).
    _clear_foreign_type_fields(member)
    db.add(member)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise _integrity_conflict(exc) from exc

    audit.record(
        db,
        actor_member_id=actor.id,
        action="member.created",
        resource_type="member",
        resource_id=member.id,
        new_value={
            "google_sub": member.google_sub,
            "email": member.email,
            "status": member.status,
            "account_type": member.account_type,
        },
        request=request,
    )
    return member


def _integrity_conflict(exc: IntegrityError) -> AppError:
    """Translate a unique-constraint violation raised at flush time into the 409 the admin
    UI expects. ``hubspot_id`` has its own partial unique index (migration 0031): naming the
    field lets the form highlight it instead of blaming the e-mail."""
    if "hubspot_id" in str(exc.orig):
        return conflict(
            "Cet identifiant HubSpot est déjà attribué à un autre membre.",
            field="hubspot_id",
            reason="hubspot_id_taken",
        )
    return conflict("Conflit d'unicité (google_sub ou email déjà utilisé).")


def require_hubspot_id_authority(
    db: Session, *, actor: Member, member: Member, new_hubspot_id: str | None
) -> None:
    """Guard an admin-set ``hubspot_id`` the way the e-mail anchor is guarded.

    The ``hubspot_id`` is an identity-matching key, not a contact field: at the first request
    of an unknown HubSpot user, ETIC Docs looks the member up by it and binds that HubSpot
    account to the member *for good* (``auth/liaison.py`` over there, « correspondance
    attestée ») — with every right the member holds in ETIC Docs. Writing a member's
    ``hubspot_id`` therefore hands their rights to whoever controls that HubSpot user, the
    writer's own included. Same rule as any other rights transfer: the actor must already hold
    every permission of the member. Clearing it transfers nothing and stays free.

    Public so the CSV import can run it in its plan, row by row, before the commit would.
    """
    if new_hubspot_id is None or new_hubspot_id == member.hubspot_id:
        return
    rbac.require_permissions_held(
        db,
        actor,
        rbac.effective_permissions(db, member.id),
        message=(
            "L'identifiant HubSpot rattache un compte HubSpot à ce membre et lui donne ses droits "
            "dans les applications satellites : vous ne pouvez pas le renseigner sans détenir "
            "vous-même toutes les permissions de ce membre."
        ),
        reason="identity_anchor_escalation",
        member_id=str(member.id),
        field="hubspot_id",
    )


def _reanchor_identity(
    db: Session, *, member: Member, actor: Member, new_email: str
) -> tuple[str, str] | None:
    """Guard (and follow) the identity anchor when a member's e-mail changes.

    A member whose ``google_sub`` is still a ``bootstrap:`` placeholder is an *unclaimed*
    identity: the first Google account presenting that verified e-mail takes the row over —
    groups included (auth.deps._try_bootstrap_relink). Its e-mail is therefore not a contact
    field, it is a bearer token for the row's rights: changing it to one's own Gmail is the
    grant of everything that row holds. So the same rule as any other rights transfer applies —
    the actor must already hold every permission the target holds — and the anchor is rewritten
    to follow the new e-mail, so no stale ``bootstrap:<ancienne adresse>`` claim is left behind.

    Returns the ``(old, new)`` google_sub for the audit entry, or None for a linked member
    (whose sub is the real Google one: their e-mail claims nothing).
    """
    if not member.google_sub.startswith(BOOTSTRAP_SUB_PREFIX):
        return None
    rbac.require_permissions_held(
        db,
        actor,
        rbac.effective_permissions(db, member.id),
        message=(
            "Ce compte n'a jamais été lié à un compte Google : son adresse e-mail vaut titre "
            "d'accès à ses droits. Vous ne pouvez pas la modifier sans détenir vous-même "
            "toutes les permissions de ce membre."
        ),
        reason="identity_anchor_escalation",
        member_id=str(member.id),
    )
    old_sub = member.google_sub
    member.google_sub = f"{BOOTSTRAP_SUB_PREFIX}{new_email}"
    return old_sub, member.google_sub


def update_member(
    db: Session,
    *,
    member: Member,
    data: MemberUpdate,
    actor: Member,
    request=None,
) -> Member:
    """Apply a partial update (cahier §12.4). Journalises changed fields only.

    Editing a *protected* member (holder of ``*`` or of the system-override authority) requires
    the system-override authority: their e-mail is an identity anchor and their status is what
    keeps the instance administrable — neither is ordinary member data (rbac §Invariant 3).
    """
    rbac.require_authority_over_member(db, actor, member, action="member.updated")

    old_value: dict = {}
    new_value: dict = {}

    # A PATCH body distinguishes "field absent" from "field explicitly null": the first leaves
    # the column alone, the second clears it. `model_fields_set` holds the keys actually sent,
    # so an optional field can be emptied — testing `is not None` made that impossible.
    provided = data.model_fields_set
    _reject_null_on_required_fields(data, provided)

    if "email" in provided and data.email != member.email:
        existing = db.execute(
            select(Member).where(Member.email == data.email, Member.id != member.id)
        ).scalar_one_or_none()
        if existing is not None:
            raise conflict("Cette adresse e-mail est déjà utilisée.", field="email")
        resub = _reanchor_identity(db, member=member, actor=actor, new_email=data.email)
        if resub is not None:
            old_value["google_sub"], new_value["google_sub"] = resub
        old_value["email"] = member.email
        new_value["email"] = data.email
        member.email = data.email

    if "gender" in provided and data.gender != member.gender:
        old_value["gender"] = member.gender
        new_value["gender"] = data.gender
        member.gender = data.gender

    if "first_name" in provided and data.first_name != member.first_name:
        old_value["first_name"] = member.first_name
        new_value["first_name"] = data.first_name
        member.first_name = data.first_name

    if "last_name" in provided and data.last_name != member.last_name:
        old_value["last_name"] = member.last_name
        new_value["last_name"] = data.last_name
        member.last_name = data.last_name

    if "phone" in provided and data.phone != member.phone:
        old_value["phone"] = member.phone
        new_value["phone"] = data.phone
        member.phone = data.phone

    if "birth_date" in provided and data.birth_date != member.birth_date:
        old_value["birth_date"] = member.birth_date.isoformat() if member.birth_date else None
        new_value["birth_date"] = data.birth_date.isoformat() if data.birth_date else None
        member.birth_date = data.birth_date

    if "role" in provided and data.role != member.role:
        old_value["role"] = member.role
        new_value["role"] = data.role
        member.role = data.role

    if "hubspot_id" in provided and data.hubspot_id != member.hubspot_id:
        require_hubspot_id_authority(db, actor=actor, member=member, new_hubspot_id=data.hubspot_id)
        old_value["hubspot_id"] = member.hubspot_id
        new_value["hubspot_id"] = data.hubspot_id
        member.hubspot_id = data.hubspot_id

    if "slack_id" in provided and data.slack_id != member.slack_id:
        old_value["slack_id"] = member.slack_id
        new_value["slack_id"] = data.slack_id
        member.slack_id = data.slack_id

    if "notes" in provided and data.notes != member.notes:
        old_value["notes"] = member.notes
        new_value["notes"] = data.notes
        member.notes = data.notes

    if "status" in provided and data.status != member.status:
        if data.status not in MEMBER_STATUSES:
            raise AppError("validation_error", "Statut invalide.", 422, {"field": "status"})
        if data.status == "disabled":
            rbac.require_not_last_superadmin(db, member, action="member.updated")
        new_value["status"] = data.status
        old_value["status"] = set_status(member, data.status)
        if data.status == "disabled":
            # Couper l'accès, c'est aussi tuer les sessions en cours : sans ce bump, le jeton
            # du membre désactivé resterait signé et non expiré (jusqu'à 30 jours).
            bump_token_version(db, member)

    if "account_type" in provided and data.account_type != member.account_type:
        # A functional account is a role/position mailbox: it must have neither a mandate
        # nor a membership form. Refuse the switch while such person-only data exists.
        if data.account_type == "functional":
            if member.mandates:
                raise conflict(
                    "Impossible de convertir en compte fonctionnel : le membre a des mandats. "
                    "Supprimez-les d'abord.",
                    field="account_type",
                    reason="has_mandates",
                )
            if member.membership_form_url:
                raise conflict(
                    "Impossible de convertir en compte fonctionnel : un bulletin d'adhésion est "
                    "présent. Retirez-le d'abord.",
                    field="account_type",
                    reason="has_membership_form",
                )
        old_value["account_type"] = member.account_type
        new_value["account_type"] = data.account_type
        member.account_type = data.account_type

    # Enforce the person/functional invariant: nulls out the fields that no longer belong to
    # the account type (e.g. converting to functional drops name/phone/birth date). This is
    # what makes a type conversion possible without providing the other type's fields.
    _cleared = _clear_foreign_type_fields(member)
    for field, previous in _cleared.items():
        old_value.setdefault(field, previous)
        new_value.setdefault(field, None)

    if not new_value:
        return member

    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise _integrity_conflict(exc) from exc
    audit.record(
        db,
        actor_member_id=actor.id,
        action="member.updated",
        resource_type="member",
        resource_id=member.id,
        old_value=old_value,
        new_value=new_value,
        request=request,
    )
    return member


def is_profile_complete(member: Member) -> bool:
    """Server-side twin of ``admin-frontend/src/utils/profileCompletion.ts::isProfileComplete``.

    A person needs civility, first and last name, phone and birth date (the photo is
    optional); a functional account needs its role.
    """
    if member.is_functional:
        return bool((member.role or "").strip())
    return bool(
        member.gender
        and (member.first_name or "").strip()
        and (member.last_name or "").strip()
        and (member.phone or "").strip()
        and member.birth_date
    )


def needs_profile_completion(db: Session, member: Member) -> bool:
    """Should this member be shown the profile-completion prompt at login?

    Same rule as the SPA (``shouldPromptProfileCompletion``): profile incomplete AND the
    member may read it (``profile.read`` — otherwise the dialog would ask them to re-enter
    data they cannot see) AND may save it (``profile.update`` or ``members.manage`` —
    otherwise the invitation is a dead end). Used by the server-side SSO authorization
    endpoint, which holds the redirect to the satellite until the prompt is answered.
    """
    if is_profile_complete(member):
        return False
    if not rbac.has_permission(db, member.id, "eticmembers.profile.read"):
        return False
    return rbac.has_permission(db, member.id, "eticmembers.profile.update") or rbac.has_permission(
        db, member.id, "eticmembers.members.manage"
    )


def update_own_profile(db: Session, *, member: Member, data: MeUpdate, request=None) -> Member:
    """``PATCH /me`` — the member edits their own profile.

    Deliberately narrow: only the fields in :data:`SELF_EDITABLE_FIELDS` (person) or
    :data:`FUNCTIONAL_SELF_EDITABLE_FIELDS` (functional account) are reachable here, so this
    endpoint can never touch email, status, groups or any other privilege-bearing column.
    Authorization (``profile.update``) is checked by the router.
    """
    editable = FUNCTIONAL_SELF_EDITABLE_FIELDS if member.is_functional else SELF_EDITABLE_FIELDS

    # Same rule as ``update_member``: a field absent from the body is left alone, a field sent
    # as null is cleared. Every self-editable field is nullable, so none is protected here.
    provided = data.model_fields_set

    old_value: dict = {}
    new_value: dict = {}
    for field in editable:
        if field not in provided:
            continue
        value = getattr(data, field)
        previous = getattr(member, field)
        if value == previous:
            continue
        old_value[field] = previous.isoformat() if hasattr(previous, "isoformat") else previous
        new_value[field] = value.isoformat() if hasattr(value, "isoformat") else value
        setattr(member, field, value)

    if not new_value:
        return member

    db.flush()
    audit.record(
        db,
        actor_member_id=member.id,
        action="member.updated",
        resource_type="member",
        resource_id=member.id,
        old_value=old_value,
        new_value=new_value,
        request=request,
    )
    return member


HUBSPOT_LINK_PERMISSION = "eticmembers.directory.link"


def _refuse_hubspot_link(
    db: Session, *, member: Member, app, hubspot_id: str, reason: str, request
) -> AppError:
    """Audit a refused link and return the 409 to raise.

    Commits first: the raise aborts the request transaction, and a conflict of identifiers
    is exactly the anomaly an administrator must find in the journal.
    """
    audit.record(
        db,
        actor_member_id=member.id,
        action="member.hubspot_id_link_refused",
        resource_type="member",
        resource_id=member.id,
        application_id=app.id,
        new_value={"hubspot_id": hubspot_id, "reason": reason},
        request=request,
    )
    db.commit()
    if reason == "already_set":
        return conflict(
            "Ce membre porte déjà un autre identifiant HubSpot ; un administrateur doit trancher.",
            reason="hubspot_id_already_set",
        )
    return conflict(
        "Cet identifiant HubSpot est déjà attribué à un autre membre.",
        reason="hubspot_id_taken",
    )


def link_hubspot_id(db: Session, *, member: Member, app, hubspot_id: str, request=None) -> Member:
    """``PATCH /api/ext/v1/me`` — a satellite writes the member's HubSpot user id, once.

    NOT a case of :func:`update_own_profile`: ``hubspot_id`` is an identity-matching key that
    the member never chooses (it stays out of ``SELF_EDITABLE_FIELDS``). Here the value is
    attested by the HubSpot proxy and relayed by an application holding
    :data:`HUBSPOT_LINK_PERMISSION`; the member's own SSO token is what authorises writing
    on *this* record and no other. Write-once:

    - ``NULL`` → written, audited with BOTH actors (member and application);
    - same value → 200, no write, no audit (idempotent);
    - different value → 409 ``hubspot_id_already_set``, never overwritten: only an admin
      corrects, through the existing admin path;
    - value held by another member → 409 ``hubspot_id_taken``, detected by the partial
      unique index at flush time (migration 0031), not by a prior SELECT — two concurrent
      links cannot both pass;
    - functional account → 403 (``hubspot_id`` is a person-only field).
    """
    if member.is_functional:
        raise forbidden("L'identifiant HubSpot est réservé aux personnes.")
    if member.hubspot_id == hubspot_id:
        return member
    if member.hubspot_id is not None:
        raise _refuse_hubspot_link(
            db, member=member, app=app, hubspot_id=hubspot_id, reason="already_set", request=request
        )

    member.hubspot_id = hubspot_id
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        if "hubspot_id" not in str(exc.orig):
            raise
        raise _refuse_hubspot_link(
            db, member=member, app=app, hubspot_id=hubspot_id, reason="taken", request=request
        ) from exc

    audit.record(
        db,
        actor_member_id=member.id,
        action="member.hubspot_id_linked",
        resource_type="member",
        resource_id=member.id,
        application_id=app.id,
        new_value={"hubspot_id": hubspot_id},
        request=request,
    )
    return member


def disable_member(db: Session, *, member: Member, actor: Member, request=None) -> Member:
    """``POST /members/{id}/disable`` (cahier §12.6).

    Disabling cuts access, so it is the shortest way to disarm an administrator: it needs the
    system-override authority on a protected member, and never applies to the last active
    superadministrateur (rbac §Invariants 3 & 4)."""
    rbac.require_authority_over_member(db, actor, member, action="member.disabled")
    rbac.require_not_last_superadmin(db, member, action="member.disabled")

    old_status = member.status
    if member.status != "disabled":
        set_status(member, "disabled")
        bump_token_version(db, member)  # les sessions en cours du membre meurent immédiatement
        db.flush()

    audit.record(
        db,
        actor_member_id=actor.id,
        action="member.disabled",
        resource_type="member",
        resource_id=member.id,
        old_value={"status": old_status},
        new_value={"status": "disabled"},
        request=request,
    )
    return member


def delete_member(db: Session, *, member: Member, actor: Member, request=None) -> None:
    """Suppression définitive et en cascade : le membre et tout ce qui lui est directement
    rattaché (mandats, appartenances aux groupes, codes SSO, passation sortante en cours)
    disparaissent avec lui — porté par ``ondelete=CASCADE`` en base ; le reste des
    références (logs, imports, postes/pôles créés par...) passe à NULL.

    Même garde-fous que :func:`disable_member` : c'est la version irréversible du même
    geste, elle ne doit pas être plus facile à déclencher que la simple désactivation."""
    rbac.require_authority_over_member(db, actor, member, action="member.deleted")
    rbac.require_not_last_superadmin(db, member, action="member.deleted")

    member_id = member.id
    old_value = {
        "email": member.email,
        "status": member.status,
        "display_label": member.display_label,
    }

    audit.record(
        db,
        actor_member_id=actor.id,
        action="member.deleted",
        resource_type="member",
        resource_id=member_id,
        old_value=old_value,
        request=request,
    )
    db.delete(member)
    db.flush()


def delete_members(db: Session, *, member_ids: list[uuid.UUID], actor: Member, request=None) -> int:
    """Suppression groupée : :func:`delete_member` appliquée à chaque id, dans la transaction
    unique de la requête — tout ou rien. Un refus sur un seul membre (membre protégé, dernier
    superadministrateur) fait échouer le lot entier et rien n'est supprimé : pour un geste
    irréversible, une suppression partielle serait plus difficile à rattraper qu'un refus net.

    Les ids introuvables (sélection périmée, membre déjà supprimé ailleurs) sont ignorés.
    Retourne le nombre de membres effectivement supprimés."""
    unique_ids = list(dict.fromkeys(member_ids))
    # Refusé explicitement, pas seulement masqué côté admin : supprimer son propre compte en
    # plein lot couperait la session au milieu du geste, et les entrées de journal suivantes
    # référenceraient un acteur déjà supprimé.
    if actor.id in unique_ids:
        raise conflict(
            "Vous ne pouvez pas supprimer votre propre compte dans une suppression groupée.",
            reason="self_delete",
        )
    deleted = 0
    for member_id in unique_ids:
        member = db.get(Member, member_id)
        if member is None:
            continue
        delete_member(db, member=member, actor=actor, request=request)
        deleted += 1
    return deleted


def assign_group(
    db: Session,
    *,
    member: Member,
    group_code: str,
    actor: Member,
    request=None,
) -> Group:
    """``POST /members/{id}/groups`` (cahier §13.5).

    Anti-privilege-escalation (ARCHITECTURE.md §10, cahier §18.3): granting a critical group
    to anyone needs the system-override authority; re-grouping a *protected* member needs it
    too; and nobody may hand out — to themselves or to a third party they created — a group
    carrying permissions they do not already hold.
    """
    group = get_group_by_code_or_404(db, group_code)

    existing_link = db.execute(
        select(MemberGroup).where(
            MemberGroup.member_id == member.id, MemberGroup.group_id == group.id
        )
    ).scalar_one_or_none()
    if existing_link is not None:
        raise conflict("Le membre appartient déjà à ce groupe.", group_code=group_code)

    rbac.require_authority_over_member(db, actor, member, action="member_group.added")
    rbac.require_authority_over_groups(db, actor, [group])
    rbac.require_no_self_escalation(db, actor, member.id, [group], via="group")

    groups_before = sorted(g.code for g in member.groups)
    db.add(MemberGroup(member_id=member.id, group_id=group.id, created_by=actor.id))
    db.flush()
    db.refresh(member)
    groups_after = sorted(g.code for g in member.groups)

    audit.record(
        db,
        actor_member_id=actor.id,
        action="member_group.added",
        resource_type="member",
        resource_id=member.id,
        old_value={"groups": groups_before},
        new_value={"groups": groups_after},
        request=request,
    )
    return group


def remove_group(
    db: Session,
    *,
    member: Member,
    group_code: str,
    actor: Member,
    request=None,
) -> None:
    """``DELETE /members/{id}/groups/{group_code}`` (cahier §13.6).

    Symmetric with :func:`assign_group`: revoking a critical group is a rights change and
    needs the system-override authority — it is how one would disarm an administrator. And a
    removal that would strip the wildcard from the last active superadministrateur is refused
    outright, self-demotion included: it would lock the instance for good."""
    group = get_group_by_code_or_404(db, group_code)
    rbac.require_authority_over_member(db, actor, member, action="member_group.removed")
    rbac.require_authority_over_groups(db, actor, [group])
    if not rbac.remains_superadmin_without_group(db, member.id, group.id):
        rbac.require_not_last_superadmin(
            db, member, action="member_group.removed", group_code=group.code
        )

    link = db.execute(
        select(MemberGroup).where(
            MemberGroup.member_id == member.id, MemberGroup.group_id == group.id
        )
    ).scalar_one_or_none()
    if link is None:
        raise not_found("Le membre n'appartient pas à ce groupe.", group_code=group_code)

    groups_before = sorted(g.code for g in member.groups)
    db.delete(link)
    db.flush()
    db.refresh(member)
    groups_after = sorted(g.code for g in member.groups)

    audit.record(
        db,
        actor_member_id=actor.id,
        action="member_group.removed",
        resource_type="member",
        resource_id=member.id,
        old_value={"groups": groups_before},
        new_value={"groups": groups_after},
        request=request,
    )
