"""Idempotent RBAC + poles seeding (ARCHITECTURE.md §11, cahier §8.4/§10.2/§10.4).

Run with::

    python -m seeds.seed_rbac

Seeds groups, permissions, group_permissions and the controlled poles list. Marks critical
groups/permissions as ``is_system=true``. If ``ADMIN_BOOTSTRAP_EMAIL`` is set, grants that
member the admin/president-level groups (creating a bootstrap placeholder member if needed —
it is relinked to the real Google ``sub`` on first login, see auth/deps.py).
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.deps import BOOTSTRAP_SUB_PREFIX
from app.core.config import settings
from app.core.constants import SUPERADMIN_GROUP_CODE, WILDCARD_PERMISSION
from app.core.db import SessionLocal
from app.core.logging import get_logger
from app.models import (
    Group,
    GroupPermission,
    Member,
    MemberGroup,
    Permission,
    Pole,
    Position,
    PositionGroup,
)
from app.models.position import compute_is_board
from app.services.rbac import SYSTEM_OVERRIDE_PERMISSION

logger = get_logger("seeds.rbac")

# --- Groups (cahier §8.3). All core groups are system/critical. --------------
GROUPS: list[dict] = [
    {
        "code": SUPERADMIN_GROUP_CODE,
        "name": "Super administrateur",
        "description": "Accès total à la plateforme (permission générique '*').",
        "is_system": True,
    },
    {
        "code": "membre",
        "name": "Membre",
        "description": "Membre de l'association",
        "is_system": False,
    },
    {
        "code": "conseil_administration",
        "name": "Conseil d'administration",
        "description": "Membre du conseil d'administration",
        "is_system": True,
    },
    {
        "code": "president",
        "name": "Président",
        "description": "Président de l'association",
        "is_system": True,
    },
    {
        "code": "tresorier",
        "name": "Trésorier",
        "description": "Trésorier de l'association",
        "is_system": True,
    },
    {
        "code": "secretaire",
        "name": "Secrétaire",
        "description": "Secrétaire de l'association",
        "is_system": True,
    },
    {
        "code": "administrateur_application",
        "name": "Administrateur application",
        "description": "Administrateur technique de l'application centrale",
        "is_system": True,
    },
]

# --- Permissions (cahier §8.4 / §10.4). is_system marks critical platform perms. ---
# (code, name, scope, is_system)
PERMISSIONS: list[tuple[str, str, str, bool]] = [
    (WILDCARD_PERMISSION, "Accès total (super administrateur)", "*", True),
    # Gate for the "critique" (is_system) tag itself. Deliberately attached to no group: only
    # a super administrateur (wildcard) holds it out of the box, and can grant it explicitly.
    (SYSTEM_OVERRIDE_PERMISSION, "Administrer les éléments critiques", "system", True),
    # Self-profile access (cahier §10.4). is_system because their codes are referenced from
    # services/members.py: deleting or renaming them would silently break self-access.
    ("eticmembers.profile.read", "Lire son profil", "profile", True),
    ("eticmembers.profile.update", "Modifier son profil", "profile", True),
    ("eticmembers.members.read", "Lire les membres", "members", True),
    ("eticmembers.members.create", "Créer un membre", "members", True),
    ("eticmembers.members.update", "Modifier un membre", "members", True),
    ("eticmembers.members.delete", "Supprimer un membre", "members", True),
    ("eticmembers.members.disable", "Désactiver un membre", "members", True),
    ("eticmembers.groups.read", "Lire les groupes", "groups", True),
    ("eticmembers.groups.manage", "Gérer les groupes", "groups", True),
    ("eticmembers.permissions.read", "Lire les permissions", "permissions", True),
    ("eticmembers.permissions.manage", "Gérer les permissions", "permissions", True),
    ("eticmembers.apps.read", "Lire les applications", "apps", True),
    ("eticmembers.apps.manage", "Gérer les applications", "apps", True),
    ("eticmembers.board.read", "Lire le conseil d'administration", "board", True),
    ("eticmembers.board.manage", "Gérer le conseil d'administration", "board", True),
    ("eticmembers.president.read", "Lire le président", "president", True),
    ("eticmembers.president.manage", "Gérer le président", "president", True),
    ("eticmembers.settings.read", "Lire les paramètres", "settings", True),
    ("eticmembers.settings.manage", "Gérer les paramètres", "settings", True),
    ("eticmembers.logs.read", "Consulter les logs", "logs", True),
    ("eticdocs.read", "Lire les documents EticDocs", "eticdocs", False),
    ("eticdocs.manage", "Gérer les documents EticDocs", "eticdocs", False),
]

# --- Group -> permissions (cahier §10.2). ------------------------------------
GROUP_PERMISSIONS: dict[str, list[str]] = {
    SUPERADMIN_GROUP_CODE: [WILDCARD_PERMISSION],
    "membre": ["eticmembers.profile.read", "eticmembers.profile.update"],
    "conseil_administration": [
        "eticmembers.members.read",
        "eticmembers.board.read",
        "eticmembers.president.read",
    ],
    "president": [
        "eticmembers.members.read",
        "eticmembers.members.create",
        "eticmembers.members.update",
        "eticmembers.members.delete",
        "eticmembers.members.disable",
        "eticmembers.groups.read",
        "eticmembers.groups.manage",
        "eticmembers.permissions.read",
        "eticmembers.permissions.manage",
        "eticmembers.apps.read",
        "eticmembers.apps.manage",
        "eticmembers.board.read",
        "eticmembers.board.manage",
        "eticmembers.president.read",
        "eticmembers.president.manage",
        "eticmembers.settings.read",
        "eticmembers.settings.manage",
        "eticmembers.logs.read",
    ],
    "tresorier": ["eticmembers.members.read", "eticmembers.board.read"],
    "secretaire": [
        "eticmembers.members.read",
        "eticmembers.members.create",
        "eticmembers.members.update",
        "eticmembers.board.read",
    ],
    "administrateur_application": [
        "eticmembers.apps.read",
        "eticmembers.apps.manage",
        "eticmembers.groups.read",
        "eticmembers.permissions.read",
        "eticmembers.settings.read",
        "eticmembers.settings.manage",
        "eticmembers.logs.read",
        "eticdocs.read",
        "eticdocs.manage",
    ],
}

# --- Poles (ARCHITECTURE.md §7). Initial controlled list, marked system. -----
# (code, name)
POLES: list[tuple[str, str]] = [
    ("marketing", "Marketing"),
    ("si", "SI"),
    ("commercial", "Commercial"),
    ("tresorerie", "Trésorerie"),
    ("presidence", "Présidence"),
    ("performance", "Performance"),
]

# --- Positions ("postes", cahier §17). Official association functions. -------
# (code, name, category, pole code, [mandatory group codes]). ``is_board`` is derived from
# the category (Président/Secrétaire général/Trésorier/Conseil d'administration -> board).
# Every position belongs to exactly one pole: the pole qualifies the function, not the
# person-year filling it. Governance functions sit in "présidence".
POSITIONS: list[tuple[str, str, str, str, list[str]]] = [
    ("president", "Président", "president", "presidence", ["president"]),
    ("tresorier", "Trésorier", "treasurer", "tresorerie", ["tresorier"]),
    (
        "secretaire_general",
        "Secrétaire général",
        "secretary_general",
        "presidence",
        ["secretaire"],
    ),
    (
        "conseil_administration",
        "Conseil d'administration",
        "board",
        "presidence",
        ["conseil_administration"],
    ),
    # Example operational positions (not on the board). "Responsable DSI" mandatorily grants
    # the application administration group, illustrating position-driven rights inheritance.
    ("responsable_dsi", "Responsable DSI", "other", "si", ["administrateur_application"]),
    ("responsable_commercial", "Responsable Commercial", "other", "commercial", []),
    ("charge_si", "Chargé SI", "other", "si", []),
    # "Membre" is exercised in every pole. Since the pole now lives on the position, it is
    # seeded once per pole ("membre_si" -> "Membre SI") rather than as one generic row —
    # mirroring the split performed by migration 0014_position_pole.
    *(
        (f"membre_{pole_code}", f"Membre {pole_name}", "member", pole_code, ["membre"])
        for pole_code, pole_name in POLES
    ),
]

# Groups granted to the bootstrap admin. Includes the superadministrateur group so the
# first account has full access and can promote/demote other super administrators.
BOOTSTRAP_GROUPS = [
    SUPERADMIN_GROUP_CODE,
    "membre",
    "conseil_administration",
    "president",
    "administrateur_application",
]


def _upsert_groups(db: Session) -> dict[str, Group]:
    by_code: dict[str, Group] = {}
    for spec in GROUPS:
        group = db.execute(select(Group).where(Group.code == spec["code"])).scalar_one_or_none()
        if group is None:
            group = Group(**spec)
            db.add(group)
        else:
            group.name = spec["name"]
            group.description = spec["description"]
            # NOTE: is_system is set only on creation. It is an admin-controllable
            # "critique" flag (super admin can toggle it in the UI), so re-running the
            # seed must not clobber a deliberate change — otherwise "Retirer critique"
            # would be undone on every restart.
        by_code[spec["code"]] = group
    db.flush()
    return by_code


def _upsert_permissions(db: Session) -> dict[str, Permission]:
    by_code: dict[str, Permission] = {}
    for code, name, scope, is_system in PERMISSIONS:
        perm = db.execute(select(Permission).where(Permission.code == code)).scalar_one_or_none()
        if perm is None:
            perm = Permission(code=code, name=name, scope=scope, is_system=is_system)
            db.add(perm)
        else:
            perm.name = name
            perm.scope = scope
            # NOTE: is_system is set only on creation — see the matching note in
            # _upsert_groups. The seed must not overwrite an admin's "critique" toggle.
        by_code[code] = perm
    db.flush()
    return by_code


def _link_group_permissions(
    db: Session, groups: dict[str, Group], perms: dict[str, Permission]
) -> None:
    for group_code, perm_codes in GROUP_PERMISSIONS.items():
        group = groups[group_code]
        for perm_code in perm_codes:
            perm = perms[perm_code]
            exists = db.execute(
                select(GroupPermission).where(
                    GroupPermission.group_id == group.id,
                    GroupPermission.permission_id == perm.id,
                )
            ).scalar_one_or_none()
            if exists is None:
                db.add(GroupPermission(group_id=group.id, permission_id=perm.id))
    db.flush()


def _upsert_poles(db: Session) -> None:
    for code, name in POLES:
        pole = db.execute(select(Pole).where(Pole.code == code)).scalar_one_or_none()
        if pole is None:
            db.add(Pole(code=code, name=name, is_system=True))
        else:
            pole.name = name
            pole.is_system = True
    db.flush()


def _upsert_positions(db: Session, groups: dict[str, Group]) -> None:
    pole_ids = {pole.code: pole.id for pole in db.execute(select(Pole)).scalars().all()}
    for code, name, category, pole_code, group_codes in POSITIONS:
        position = db.execute(select(Position).where(Position.code == code)).scalar_one_or_none()
        # No is_system tag: a position's criticality is derived from the groups reconciled
        # below (``Position.is_critical``). A seeded position granting only ordinary groups
        # is an ordinary, deletable position.
        if position is None:
            position = Position(
                code=code,
                name=name,
                category=category,
                pole_id=pole_ids[pole_code],
                is_board=compute_is_board(category),
            )
            db.add(position)
        else:
            position.name = name
            position.category = category
            position.pole_id = pole_ids[pole_code]
            position.is_board = compute_is_board(category)
        db.flush()
        # Reconcile the mandatory group links to the seed's set (idempotent).
        wanted = {groups[gc].id for gc in group_codes}
        existing = (
            db.execute(select(PositionGroup).where(PositionGroup.position_id == position.id))
            .scalars()
            .all()
        )
        for link in existing:
            if link.group_id not in wanted:
                db.delete(link)
        have = {link.group_id for link in existing}
        for gid in wanted - have:
            db.add(PositionGroup(position_id=position.id, group_id=gid))
    db.flush()


def _bootstrap_admin(db: Session, groups: dict[str, Group]) -> None:
    email = settings.ADMIN_BOOTSTRAP_EMAIL
    if not email:
        return

    member = db.execute(select(Member).where(Member.email == email)).scalar_one_or_none()
    if member is None:
        # Create a placeholder linked on first Google login (see auth/deps relink).
        member = Member(
            google_sub=f"{BOOTSTRAP_SUB_PREFIX}{email}",
            email=email,
            email_verified=False,
            status="active",
        )
        db.add(member)
        db.flush()
        logger.info("Created bootstrap admin placeholder member for %s", email)

    for group_code in BOOTSTRAP_GROUPS:
        group = groups[group_code]
        exists = db.execute(
            select(MemberGroup).where(
                MemberGroup.member_id == member.id, MemberGroup.group_id == group.id
            )
        ).scalar_one_or_none()
        if exists is None:
            db.add(MemberGroup(member_id=member.id, group_id=group.id))
    db.flush()
    logger.info("Granted bootstrap admin groups to %s", email)


def seed(db: Session) -> None:
    """Run the full idempotent seed within the given session (caller commits)."""
    groups = _upsert_groups(db)
    perms = _upsert_permissions(db)
    _link_group_permissions(db, groups, perms)
    _upsert_poles(db)
    _upsert_positions(db, groups)
    _bootstrap_admin(db, groups)


def main() -> None:
    db = SessionLocal()
    try:
        seed(db)
        db.commit()
        logger.info(
            "Seed complete: %d groups, %d permissions, %d poles, %d positions.",
            len(GROUPS),
            len(PERMISSIONS),
            len(POLES),
            len(POSITIONS),
        )
        print("RBAC seed complete.")
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


if __name__ == "__main__":
    main()
