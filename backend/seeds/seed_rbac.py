"""Minimal idempotent RBAC seeding (ARCHITECTURE.md §11).

Run with::

    python -m seeds.seed_rbac

Seeds the strict minimum the application cannot function without:

* the **core permissions** (the codes hardcoded in routers/services, see
  ``app.core.constants.CORE_PERMISSION_CODES``);
* the **superadministrateur group**, carrying the wildcard ``*``;
* if ``ADMIN_BOOTSTRAP_EMAIL`` is set, that member is granted the superadministrateur
  group (creating a bootstrap placeholder member if needed — it is relinked to the real
  Google ``sub`` on first login, see auth/deps.py).

Everything else — ordinary groups, poles, positions, satellite-app permissions — is
administered through the UI and deliberately **not** seeded: the seed must not assume how
the association organises itself, nor overwrite admin changes on redeploy. To that end the
upserts are create-only (names/descriptions are set at creation and never touched again);
the only field the seed re-asserts on every run is ``is_system=true`` on core rows, whose
"critique" tag is not removable through the API anyway.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.deps import BOOTSTRAP_SUB_PREFIX
from app.core.config import settings
from app.core.constants import (
    CORE_GROUP_CODES,
    CORE_PERMISSION_CODES,
    SUPERADMIN_GROUP_CODE,
    WILDCARD_PERMISSION,
)
from app.core.db import SessionLocal
from app.core.logging import get_logger
from app.models import Group, GroupPermission, Member, MemberGroup, Permission
from app.services.rbac import SYSTEM_OVERRIDE_PERMISSION

logger = get_logger("seeds.rbac")

# --- Groups: only the superadministrateur group is required by the application. ----
GROUPS: list[dict] = [
    {
        "code": SUPERADMIN_GROUP_CODE,
        "name": "Super administrateur",
        "description": "Accès total à la plateforme (permission générique '*').",
        "is_system": True,
    },
]

# --- Core permissions (one read/manage pair per functional area). ----------------
# (code, name, description, scope, is_system)
PERMISSIONS: list[tuple[str, str, str, str, bool]] = [
    (
        WILDCARD_PERMISSION,
        "Superadministrateur",
        "Accès total : passe tous les contrôles de permission.",
        "*",
        True,
    ),
    # Gate for the "critique" (is_system) tag itself. Deliberately attached to no group: only
    # a super administrateur (wildcard) holds it out of the box, and can grant it explicitly.
    (
        SYSTEM_OVERRIDE_PERMISSION,
        "Administration des éléments critiques",
        "Gérer le tag « critique » et modifier les éléments qui le portent.",
        "critical",
        True,
    ),
    # Self-profile access: the codes are referenced from services/members.py.
    (
        "eticmembers.profile.read",
        "Lecture de son profil",
        "Consulter son propre profil.",
        "profile",
        True,
    ),
    (
        "eticmembers.profile.update",
        "Modification de son profil",
        "Modifier les champs autorisés de son propre profil.",
        "profile",
        True,
    ),
    (
        "eticmembers.members.read",
        "Lecture des membres",
        "Consulter la liste des membres et leurs fiches.",
        "members",
        True,
    ),
    (
        "eticmembers.members.manage",
        "Gestion des membres",
        "Créer, modifier, désactiver et supprimer des comptes membres.",
        "members",
        True,
    ),
    # Organisation: mandats, pôles et postes. Whoever manages the organisation can assign
    # any position — including président (no separate president.* permission).
    (
        "eticmembers.org.read",
        "Lecture de l'organisation",
        "Consulter les mandats, les pôles et les postes.",
        "org",
        True,
    ),
    (
        "eticmembers.org.manage",
        "Gestion de l'organisation",
        "Gérer les mandats, les pôles et les postes, président compris.",
        "org",
        True,
    ),
    # Droits d'accès : une seule permission couvre la consultation et la gestion des
    # groupes, des permissions et des applications satellites déclarées.
    (
        "eticmembers.access.manage",
        "Gestion des droits d'accès",
        "Consulter et gérer les groupes, les permissions et les applications satellites.",
        "access",
        True,
    ),
    # Réglages de la plateforme : une seule permission critique gère l'accès à la page
    # (lecture et écriture).
    (
        "eticmembers.settings.manage",
        "Réglages de la plateforme",
        "Accéder aux réglages de ETIC Members et les modifier.",
        "settings",
        True,
    ),
    # Partie système : une seule permission couvre la consultation (logs, métriques,
    # sauvegardes, stockage) et les actions serveur.
    (
        "eticmembers.system.manage",
        "Gestion du système",
        "Consulter les logs, les métriques serveur, les sauvegardes et le stockage.",
        "system",
        True,
    ),
    # Annuaire externe (/api/ext/v1/directory) : scopes d'application.
    # Attachés aux applications satellites via application_permissions, jamais à des groupes.
    (
        "eticmembers.directory.read",
        "Annuaire : lecture",
        "API satellites : identité, postes et identifiants techniques des membres.",
        "directory",
        True,
    ),
    (
        "eticmembers.directory.contact",
        "Annuaire : coordonnées",
        "API satellites : e-mail et téléphone des membres.",
        "directory",
        True,
    ),
    (
        "eticmembers.directory.photo",
        "Annuaire : photo",
        "API satellites : photo de profil des membres.",
        "directory",
        True,
    ),
    # Droits d'un membre (/api/ext/v1/authz) : scope d'application, même règle que
    # l'annuaire — attaché aux applications, jamais à des groupes.
    (
        "eticmembers.authz.read",
        "Droits : lecture pour une application",
        "API satellites : permissions d'un membre, restreintes au périmètre de l'application.",
        "authz",
        True,
    ),
    # Liage d'identité HubSpot (PATCH /api/ext/v1/me) : scope d'application, même règle —
    # attaché aux applications, jamais à des groupes. Exige en plus le jeton du membre.
    (
        "eticmembers.directory.link",
        "Annuaire : liage HubSpot",
        "API satellites : inscrire l'identifiant HubSpot d'un membre, au nom du membre connecté.",
        "directory",
        True,
    ),
]

# Drift guards: every permission the application code references (core) must be seeded —
# otherwise a fresh database would 403 the endpoints it protects — and the seed must not
# carry anything beyond the core set (satellite/organisational data belongs to the UI).
_seeded_codes = {code for code, *_ in PERMISSIONS}
assert _seeded_codes == CORE_PERMISSION_CODES, (
    f"Seed/core drift: missing {sorted(CORE_PERMISSION_CODES - _seeded_codes)}, "
    f"extra {sorted(_seeded_codes - CORE_PERMISSION_CODES)}"
)

# --- Group -> permissions. ----------------------------------------------------
GROUP_PERMISSIONS: dict[str, list[str]] = {
    SUPERADMIN_GROUP_CODE: [WILDCARD_PERMISSION],
}

# Groups granted to the bootstrap admin: the superadministrateur group alone carries the
# wildcard, hence every permission — the first account configures the rest via the UI.
BOOTSTRAP_GROUPS = [SUPERADMIN_GROUP_CODE]


def _upsert_groups(db: Session) -> dict[str, Group]:
    by_code: dict[str, Group] = {}
    for spec in GROUPS:
        group = db.execute(select(Group).where(Group.code == spec["code"])).scalar_one_or_none()
        if group is None:
            group = Group(**spec)
            db.add(group)
        elif group.code in CORE_GROUP_CODES:
            # Create-only otherwise (never clobber admin edits), but a core group is
            # permanently critical — heal the tag if a past version of the app lost it.
            group.is_system = True
        by_code[spec["code"]] = group
    db.flush()
    return by_code


def _upsert_permissions(db: Session) -> dict[str, Permission]:
    by_code: dict[str, Permission] = {}
    for code, name, description, scope, is_system in PERMISSIONS:
        perm = db.execute(select(Permission).where(Permission.code == code)).scalar_one_or_none()
        if perm is None:
            perm = Permission(
                code=code, name=name, description=description, scope=scope, is_system=is_system
            )
            db.add(perm)
        elif code in CORE_PERMISSION_CODES:
            # Create-only otherwise (name/description/scope stay editable in the UI), but
            # a core permission is permanently critical — the API forbids untagging it,
            # and the seed heals any database where the tag was lost.
            perm.is_system = True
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
    _bootstrap_admin(db, groups)


def main() -> None:
    db = SessionLocal()
    try:
        seed(db)
        db.commit()
        logger.info(
            "Seed complete: %d group(s), %d core permissions.",
            len(GROUPS),
            len(PERMISSIONS),
        )
        print("RBAC seed complete.")
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


if __name__ == "__main__":
    main()
