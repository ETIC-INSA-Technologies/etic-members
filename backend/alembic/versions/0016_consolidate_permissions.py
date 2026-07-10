"""consolidate ETIC Members permissions into read/manage pairs per functional area

Refonte du modèle de permissions (voir seeds/seed_rbac.py) :

- ``members.create/update/delete/disable`` fusionnent en ``members.manage``.
- ``board.*`` + ``settings.read`` deviennent ``organization.read``/``organization.manage``
  (mandats, pôles, postes). ``president.read``/``president.manage`` sont supprimées :
  qui gère l'organisation peut attribuer le poste de président.
- ``groups.*`` + ``permissions.*`` fusionnent en ``access.read``/``access.manage``.
- ``system.manage`` (le gate du tag « critique ») est renommé ``critical.manage`` ; la
  partie système (logs + gestion serveur) devient la paire ``system.read`` (ex
  ``logs.read``) / ``system.manage`` (nouvelle, accordée aux groupes qui détenaient
  ``logs.read`` pour préserver leur accès aux actions serveur).
- ``settings.manage`` reste la permission critique d'accès aux réglages ; ses détenteurs
  reçoivent ``organization.read``/``organization.manage`` (les pôles/postes étaient
  auparavant gérés via ``settings.*``).

Les fusions repointent ``group_permissions`` et ``application_permissions`` en dédoublonnant.
Les noms/descriptions/scopes des permissions cœur sont rafraîchis une fois ici (le seed est
create-only et n'écrase plus les métadonnées au démarrage).

Revision ID: 0016_consolidate_permissions
Revises: 0015_position_is_critical
Create Date: 2026-07-10 00:00:00.000000
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0016_consolidate_permissions"
down_revision: str | None = "0015_position_is_critical"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Old code -> new code. Several old codes may map to the same new one (merge).
_MERGES: list[tuple[str, str]] = [
    # The critique-tag gate frees the "system.manage" code for the server-management pair.
    ("eticmembers.system.manage", "eticmembers.critical.manage"),
    ("eticmembers.logs.read", "eticmembers.system.read"),
    ("eticmembers.members.create", "eticmembers.members.manage"),
    ("eticmembers.members.update", "eticmembers.members.manage"),
    ("eticmembers.members.delete", "eticmembers.members.manage"),
    ("eticmembers.members.disable", "eticmembers.members.manage"),
    ("eticmembers.board.read", "eticmembers.organization.read"),
    ("eticmembers.settings.read", "eticmembers.organization.read"),
    ("eticmembers.board.manage", "eticmembers.organization.manage"),
    ("eticmembers.groups.read", "eticmembers.access.read"),
    ("eticmembers.permissions.read", "eticmembers.access.read"),
    ("eticmembers.groups.manage", "eticmembers.access.manage"),
    ("eticmembers.permissions.manage", "eticmembers.access.manage"),
]

_DELETED: list[str] = ["eticmembers.president.read", "eticmembers.president.manage"]

# Holders of the source permission are granted the target one (capability preservation).
_GRANT_ALONGSIDE: list[tuple[str, str]] = [
    # logs.read used to gate the server actions too.
    ("eticmembers.system.read", "eticmembers.system.manage"),
    # settings.* used to gate the poles/positions management.
    ("eticmembers.settings.manage", "eticmembers.organization.read"),
    ("eticmembers.settings.manage", "eticmembers.organization.manage"),
]

# (code, name, scope) of permissions the upgrade may need to create when granting.
_CREATABLE: dict[str, tuple[str, str]] = {
    "eticmembers.system.manage": ("Gestion du système", "system"),
    "eticmembers.organization.read": ("Lecture de l'organisation", "organization"),
    "eticmembers.organization.manage": ("Gestion de l'organisation", "organization"),
}

# One-time metadata refresh for the core permissions: the rows renamed above keep their
# pre-refonte names otherwise, and the seed deliberately never overwrites metadata.
# code -> (name, description, scope). Mirrors seeds/seed_rbac.py at the time of writing.
_METADATA: dict[str, tuple[str, str, str]] = {
    "*": (
        "Superadministrateur",
        "Accès total à la plateforme : passe tous les contrôles de permission.",
        "*",
    ),
    "eticmembers.critical.manage": (
        "Administration des éléments critiques",
        "Poser ou retirer le tag « critique » et modifier ou supprimer les groupes, "
        "permissions et pôles marqués critiques.",
        "critical",
    ),
    "eticmembers.profile.read": (
        "Lecture de son profil",
        "Consulter son propre profil.",
        "profile",
    ),
    "eticmembers.profile.update": (
        "Modification de son profil",
        "Modifier les champs autorisés de son propre profil.",
        "profile",
    ),
    "eticmembers.members.read": (
        "Lecture des membres",
        "Consulter la liste des membres et leurs fiches.",
        "members",
    ),
    "eticmembers.members.manage": (
        "Gestion des membres",
        "Créer, modifier, désactiver et supprimer des comptes membres.",
        "members",
    ),
    "eticmembers.organization.read": (
        "Lecture de l'organisation",
        "Consulter les mandats, les pôles et les postes.",
        "organization",
    ),
    "eticmembers.organization.manage": (
        "Gestion de l'organisation",
        "Gérer les mandats, les pôles et les postes — y compris attribuer le poste de président.",
        "organization",
    ),
    "eticmembers.access.read": (
        "Lecture des droits d'accès",
        "Consulter les groupes et les permissions.",
        "access",
    ),
    "eticmembers.access.manage": (
        "Gestion des droits d'accès",
        "Créer et modifier les groupes, les permissions et leurs attributions.",
        "access",
    ),
    "eticmembers.apps.read": (
        "Lecture des applications",
        "Consulter les applications satellites déclarées.",
        "apps",
    ),
    "eticmembers.apps.manage": (
        "Gestion des applications",
        "Déclarer, modifier et supprimer les applications satellites et leurs jetons.",
        "apps",
    ),
    "eticmembers.settings.manage": (
        "Réglages de la plateforme",
        "Accéder aux réglages de ETIC Members et les modifier.",
        "settings",
    ),
    "eticmembers.system.read": (
        "Consultation du système",
        "Consulter les logs, les métriques serveur, les sauvegardes et le stockage.",
        "system",
    ),
    "eticmembers.system.manage": (
        "Gestion du système",
        "Résoudre les incidents serveur et supprimer des fichiers du stockage interne.",
        "system",
    ),
}


def _perm_id(bind: sa.Connection, code: str):
    return bind.execute(
        sa.text("SELECT id FROM permissions WHERE code = :code").bindparams(code=code)
    ).scalar_one_or_none()


def _merge(bind: sa.Connection, old: str, new: str) -> None:
    """Rename ``old`` to ``new``; when ``new`` already exists, repoint the group and
    application links of ``old`` onto it (skipping duplicates) and drop ``old``."""
    old_id = _perm_id(bind, old)
    if old_id is None:
        return
    new_id = _perm_id(bind, new)
    if new_id is None:
        bind.execute(
            sa.text("UPDATE permissions SET code = :new WHERE id = :id").bindparams(
                new=new, id=old_id
            )
        )
        return
    for table, owner in (
        ("group_permissions", "group_id"),
        ("application_permissions", "application_id"),
    ):
        bind.execute(
            sa.text(
                f"UPDATE {table} SET permission_id = :new_id "
                f"WHERE permission_id = :old_id AND NOT EXISTS ("
                f"  SELECT 1 FROM {table} d "
                f"  WHERE d.{owner} = {table}.{owner} AND d.permission_id = :new_id)"
            ).bindparams(new_id=new_id, old_id=old_id)
        )
        bind.execute(
            sa.text(f"DELETE FROM {table} WHERE permission_id = :old_id").bindparams(old_id=old_id)
        )
    bind.execute(sa.text("DELETE FROM permissions WHERE id = :id").bindparams(id=old_id))


def _ensure_permission(bind: sa.Connection, code: str):
    """Return the permission id for ``code``, creating a critical stub when missing
    (name/description/scope are refreshed by the idempotent seed at startup)."""
    perm_id = _perm_id(bind, code)
    if perm_id is not None:
        return perm_id
    name, scope = _CREATABLE[code]
    # A str here would be bound as VARCHAR and rejected against the uuid column.
    perm_id = uuid.uuid4()
    bind.execute(
        sa.text(
            "INSERT INTO permissions (id, code, name, scope, is_system) "
            "VALUES (:id, :code, :name, :scope, TRUE)"
        ).bindparams(id=perm_id, code=code, name=name, scope=scope)
    )
    return perm_id


def _grant_alongside(bind: sa.Connection, source: str, target: str) -> None:
    """Give ``target`` to every group currently holding ``source``."""
    source_id = _perm_id(bind, source)
    if source_id is None:
        return
    target_id = _ensure_permission(bind, target)
    bind.execute(
        sa.text(
            "INSERT INTO group_permissions (group_id, permission_id) "
            "SELECT gp.group_id, :target_id FROM group_permissions gp "
            "WHERE gp.permission_id = :source_id AND NOT EXISTS ("
            "  SELECT 1 FROM group_permissions d "
            "  WHERE d.group_id = gp.group_id AND d.permission_id = :target_id)"
        ).bindparams(target_id=target_id, source_id=source_id)
    )


def upgrade() -> None:
    bind = op.get_bind()
    for old, new in _MERGES:
        _merge(bind, old, new)
    for code in _DELETED:
        # group_permissions / application_permissions cascade on delete.
        bind.execute(sa.text("DELETE FROM permissions WHERE code = :code").bindparams(code=code))
    for source, target in _GRANT_ALONGSIDE:
        _grant_alongside(bind, source, target)
    for code, (name, description, scope) in _METADATA.items():
        bind.execute(
            sa.text(
                "UPDATE permissions SET name = :name, description = :description, "
                "scope = :scope, is_system = TRUE WHERE code = :code"
            ).bindparams(name=name, description=description, scope=scope, code=code)
        )


def downgrade() -> None:
    # The merges lose the distinction between the source permissions (e.g. which of the
    # four members.* rights a group held); this data migration is not reversible.
    raise NotImplementedError("0016_consolidate_permissions cannot be downgraded")
