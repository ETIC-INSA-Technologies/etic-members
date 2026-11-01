"""Données factices de développement : groupes, pôles et postes, membres, mandats, applications.

Lancé par ``scripts/dev-ui.sh`` (il crée d'abord le superadmin de dev par ``seed_dev_admin``,
acteur de toutes les créations) pour que l'admin de dev ait de quoi être essayée (pagination,
filtres, organigramme, mandats sur plusieurs années, applications SSO et M2M).
**Refusé en production.** Tout est visiblement factice : e-mails sur le domaine réservé
``example.org``, applications suffixées « fictif », note sur chaque membre.

Idempotent et **création seule** : chaque élément est repéré par une clé stable (code de
groupe, de pôle, de poste, de permission ou d'application ; e-mail du membre) et n'est créé
que s'il manque. Ce qui existe n'est jamais réécrit, et les liens d'un élément (permissions
d'un groupe, groupes d'un poste, groupes et mandats d'un membre) ne sont posés qu'à sa
création : une modification faite à la main dans l'admin survit à la relance. Un élément
supprimé à la main, lui, manque : la relance le recrée.

Tout passe par les services, comme depuis l'admin, avec le superadmin de dev pour acteur :
mêmes invariants (anti-escalade, unicité des officiers, secrets hachés) et mêmes entrées au
journal. Le secret en clair que rend la création d'une application est jeté sans être affiché :
pour appeler l'API avec une application factice, régénérer son secret dans l'admin.

    python -m seeds.seed_dev_data
"""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass, field
from datetime import date

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.db import SessionLocal
from app.core.errors import AppError
from app.core.logging import get_logger
from app.models import Application, Group, Mandate, Member, Permission, Pole, Position
from app.schemas.application import ApplicationCreate, ApplicationUpdate
from app.schemas.group import GroupCreate
from app.schemas.member import MemberCreate
from app.schemas.permission import PermissionCreate
from app.services import applications, groups, mandates, members, permissions, poles, positions
from seeds.seed_dev_admin import seed_dev_admin

logger = get_logger("seeds.dev_data")

EMAIL_DOMAIN = "example.org"
NOTE = "Membre fictif (données de développement, seeds/seed_dev_data.py)."

# --- Applications : (code, nom, description, SSO, active, URL, scopes rattachés) -----------
_APP_URL = "http://localhost:{port}"
APPLICATIONS = [
    (
        "intranet_fictif",
        "Intranet (fictif)",
        "Application cliente factice : connexion SSO des membres.",
        True,
        True,
        5180,
        ["eticmembers.directory.read"],
    ),
    (
        "crm_fictif",
        "Synchro CRM (fictive)",
        "Application cliente factice : appels machine à machine, sans SSO.",
        False,
        True,
        5181,
        ["eticmembers.directory.read", "eticmembers.directory.contact", "eticmembers.authz.read"],
    ),
    (
        "wiki_fictif",
        "Wiki (fictif)",
        "Application cliente factice désactivée.",
        True,
        False,
        5182,
        [],
    ),
]

# Permissions propres à une application factice (préfixe = code de l'application).
APP_PERMISSIONS = [
    ("intranet_fictif.pages.lire", "Lire les pages de l'intranet"),
    ("intranet_fictif.annonces.publier", "Publier une annonce sur l'intranet"),
]

# --- Groupes : (code, nom, description, permissions posées à la création) ------------------
GROUPS = [
    (
        "bureau",
        "Bureau",
        "Président, secrétaire général et trésorier (via leur poste).",
        [
            "eticmembers.members.read",
            "eticmembers.members.manage",
            "eticmembers.org.read",
            "eticmembers.org.manage",
            "intranet_fictif.annonces.publier",
        ],
    ),
    (
        "responsables_pole",
        "Responsables de pôle",
        "Accordé par les postes de responsable.",
        ["eticmembers.members.read", "eticmembers.org.read"],
    ),
    (
        "dsi",
        "Équipe DSI",
        "Pôle SI : gestion des membres et des accès.",
        ["eticmembers.members.read", "eticmembers.members.manage", "eticmembers.access.manage"],
    ),
    (
        "membres",
        "Membres",
        "Accordé par tout poste de membre.",
        ["eticmembers.org.read", "intranet_fictif.pages.lire"],
    ),
]

# --- Pôles et postes ------------------------------------------------------------------------
POLES = [
    ("bureau", "Bureau"),
    ("commercial", "Développement commercial"),
    ("communication", "Communication"),
    ("qualite", "Qualité"),
    ("si", "Systèmes d'information"),
    ("rh", "Ressources humaines"),
]
_POLE_NAMES = dict(POLES)
_OPERATIONAL_POLES = [code for code, _ in POLES if code != "bureau"]

# (code, nom, catégorie, pôle, groupes accordés)
POSITIONS = [
    ("president", "Président", "president", "bureau", ["bureau"]),
    ("secretaire_general", "Secrétaire général", "secretary_general", "bureau", ["bureau"]),
    ("tresorier", "Trésorier", "treasurer", "bureau", ["bureau"]),
    *(
        (
            f"responsable_{pole}",
            f"Responsable {_POLE_NAMES[pole].lower()}",
            "board",
            pole,
            ["responsables_pole", "membres", *(["dsi"] if pole == "si" else [])],
        )
        for pole in _OPERATIONAL_POLES
    ),
    *(
        (
            f"membre_{pole}",
            f"Membre {_POLE_NAMES[pole].lower()}",
            "member",
            pole,
            ["membres"],
        )
        for pole in _OPERATIONAL_POLES
    ),
]

# --- Membres --------------------------------------------------------------------------------
# (prénom, nom, civilité, naissance, statut, mandats « poste@décalage », groupes directs).
# Le décalage est compté en années de mandat depuis l'année courante (0 = courante, -1 = la
# précédente…). Une naissance vide ou un téléphone absent laisse le profil incomplet.
MEMBERS = [
    ("Camille", "Lefebvre", "female", "2003-04-12", "active",
     "membre_commercial@-2 responsable_commercial@-1 president@0", ""),
    ("Hugo", "Moreau", "male", "2003-09-03", "active", "membre_si@-1 secretaire_general@0", ""),
    ("Léa", "Garnier", "female", "2004-01-27", "active", "membre_qualite@-1 tresorier@0", ""),
    ("Nathan", "Rousseau", "male", "2004-06-15", "active",
     "membre_commercial@-1 responsable_commercial@0", ""),
    ("Inès", "Benali", "female", "2004-11-08", "active",
     "membre_communication@-1 responsable_communication@0", ""),
    ("Thomas", "Nguyen", "male", "2003-02-19", "active",
     "membre_qualite@-2 membre_qualite@-1 responsable_qualite@0", ""),
    ("Manon", "Faure", "female", "2004-03-30", "active", "membre_si@-1 responsable_si@0", "dsi"),
    ("Yanis", "Mercier", "male", "2004-07-22", "active", "membre_rh@-1 responsable_rh@0", ""),
    ("Chloé", "Girard", "female", "2005-05-05", "active", "membre_commercial@0", ""),
    ("Lucas", "Bonnet", "male", "2005-08-17", "active", "membre_commercial@0", ""),
    ("Sarah", "Haddad", "female", "2005-02-11", "active", "membre_communication@0", ""),
    ("Maxime", "Dupuis", "male", "2005-10-01", "active", "membre_communication@0", ""),
    ("Emma", "Lambert", "female", "2005-12-24", "active", "membre_qualite@0", ""),
    ("Théo", "Fontaine", "male", "2004-09-09", "active", "membre_qualite@-1 membre_qualite@0", ""),
    ("Zoé", "Chevalier", "female", "2005-03-14", "active", "membre_si@0", ""),
    ("Adam", "Roux", "male", "2005-06-28", "active", "membre_si@0", "dsi"),
    ("Jade", "Marchand", "female", "2005-01-07", "active", "membre_rh@0", ""),
    ("Louis", "Perrin", "male", "2004-12-02", "active", "membre_rh@-1 membre_rh@0", ""),
    # Profils incomplets : sans téléphone, puis sans civilité ni date de naissance.
    ("Clara", "Blanc", "female", "2005-04-19", "active", "membre_commercial@0", "no-phone"),
    ("Gabriel", "Muller", None, "", "active", "membre_si@0", ""),
    # Recrues sans mandat.
    ("Lina", "Caron", "female", "2006-02-02", "active", "", ""),
    ("Noah", "Lemaire", "male", "2006-05-16", "active", "", ""),
    ("Maël", "Le Gall", "male", "2006-08-30", "active", "", ""),
    # Anciens : mandats passés seulement.
    ("Anaïs", "Robin", "female", "2002-08-21", "alumni",
     "membre_communication@-3 responsable_communication@-2 president@-1", ""),
    ("Julien", "Masson", "male", "2002-03-11", "alumni",
     "responsable_si@-2 secretaire_general@-1", ""),
    ("Sofia", "Da Silva", "female", "2002-10-29", "alumni",
     "membre_commercial@-3 membre_commercial@-2 tresorier@-1", ""),
    ("Antoine", "Picard", "male", "2001-12-05", "alumni", "membre_rh@-3 president@-2", ""),
    ("Margaux", "Renaud", "female", "2001-07-18", "alumni", "secretaire_general@-2", ""),
    ("Rayan", "Brunet", "male", "2002-01-23", "alumni", "tresorier@-2", ""),
    ("Élise", "Gauthier", "female", "2002-06-06", "alumni",
     "responsable_rh@-2 responsable_rh@-1", ""),
    ("Bastien", "Leroy", "male", "2002-09-14", "alumni", "membre_qualite@-3 membre_qualite@-2", ""),
    # Comptes désactivés.
    ("Victor", "Lemoine", "male", "2003-11-13", "disabled", "membre_commercial@-1", ""),
    ("Louise", "Morel", "female", "2004-04-04", "disabled", "", ""),
    ("Paul", "Arnaud", "male", "2003-05-25", "disabled", "membre_si@-2", ""),
]  # fmt: skip

# Comptes fonctionnels : (partie locale de l'e-mail, rôle).
FUNCTIONAL_ACCOUNTS = [("tresorerie", "Trésorerie (boîte partagée)")]


@dataclass
class DevDataSummary:
    """Éléments factices présents après le passage, nombre créés par ce passage, et mandats
    écartés pour conflit avec des données saisies à la main."""

    present: dict[str, int] = field(default_factory=dict)
    created: int = 0
    skipped_mandates: int = 0

    def line(self) -> str:
        p = self.present
        skipped = (
            f", {self.skipped_mandates} mandats écartés pour conflit"
            if self.skipped_mandates
            else ""
        )
        return (
            f"Données factices : {p['membres']} membres, {p['groupes']} groupes, "
            f"{p['pôles']} pôles, {p['postes']} postes, {p['mandats']} mandats, "
            f"{p['applications']} applications ({self.created} éléments créés{skipped})."
        )


def _slug(text: str) -> str:
    ascii_text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return "-".join(ascii_text.lower().replace("'", " ").split())


def member_email(first_name: str, last_name: str) -> str:
    return f"{_slug(first_name)}.{_slug(last_name)}@{EMAIL_DOMAIN}"


def _shift_year(mandate_year: str, offset: int) -> str:
    start = int(mandate_year.split("-")[0]) + offset
    return f"{start}-{start + 1}"


def _exists(db: Session, model, column, value) -> bool:
    return db.execute(select(model.id).where(column == value)).first() is not None


def seed_dev_data(db: Session) -> DevDataSummary:
    if settings.is_production:
        raise RuntimeError("seed_dev_data est interdit en production (APP_ENV=production).")

    # Acteur de chaque création (et socle RBAC) : le superadmin de dev, idempotent.
    actor = seed_dev_admin(db)
    summary = DevDataSummary()

    for code, name, description, sso, active, port, scopes in APPLICATIONS:
        if _exists(db, Application, Application.code, code):
            continue
        base_url = _APP_URL.format(port=port)
        # Le secret, rendu une seule fois par le service, est jeté : jamais affiché ni écrit.
        app, _ = applications.create_application(
            db,
            actor,
            None,
            ApplicationCreate(
                code=code,
                name=name,
                description=description,
                base_url=base_url,
                sso_enabled=sso,
                redirect_uris=[f"{base_url}/auth/callback"] if sso else [],
            ),
        )
        for scope in scopes:
            applications.attach_permission(db, actor, None, app, scope)
        if not active:
            applications.update_application(
                db, actor, None, app, ApplicationUpdate(is_active=False)
            )
        summary.created += 1

    for code, name in APP_PERMISSIONS:
        if not _exists(db, Permission, Permission.code, code):
            permissions.create_permission(db, actor, None, PermissionCreate(code=code, name=name))
            summary.created += 1

    for code, name, description, permission_codes in GROUPS:
        if _exists(db, Group, Group.code, code):
            continue
        group = groups.create_group(
            db, actor, None, GroupCreate(code=code, name=name, description=description)
        )
        for permission_code in permission_codes:
            groups.attach_permission(db, actor, None, group, permission_code)
        summary.created += 1

    for code, name in POLES:
        if not _exists(db, Pole, Pole.code, code):
            poles.create_pole(db, code=code, name=name, description=None, actor_member_id=actor.id)
            summary.created += 1

    for code, name, category, pole, group_codes in POSITIONS:
        if _exists(db, Position, Position.code, code):
            continue
        positions.create_position(
            db,
            code=code,
            name=name,
            description=None,
            category=category,
            pole_code=pole,
            group_codes=group_codes,
            actor=actor,
        )
        summary.created += 1

    current_year = mandates.current_mandate_year(db)
    position_ids = dict(db.execute(select(Position.code, Position.id)).all())
    for index, (first, last, gender, birth, status, plan, extra) in enumerate(MEMBERS):
        email = member_email(first, last)
        if _exists(db, Member, Member.email, email):
            continue
        member = members.create_member(
            db,
            data=MemberCreate(
                email=email,
                first_name=first,
                last_name=last,
                gender=gender,
                birth_date=date.fromisoformat(birth) if birth else None,
                phone=None if extra == "no-phone" else f"06123{index:05d}",
                status=status,
                notes=NOTE,
            ),
            actor=actor,
        )
        summary.created += 1
        if extra == "dsi":
            members.assign_group(db, member=member, group_code="dsi", actor=actor)
        for item in plan.split():
            position_code, offset = item.split("@")
            # Savepoint : un conflit levé au flush laisse la session utilisable.
            try:
                with db.begin_nested():
                    mandates.create_mandate(
                        db,
                        actor_member_id=actor.id,
                        member_id=member.id,
                        position_id=position_ids[position_code],
                        mandate_year=_shift_year(current_year, int(offset)),
                    )
                summary.created += 1
            except AppError as exc:
                # Seul un conflit est attendu (ex. un président saisi à la main pour la même
                # année : on garde le sien) ; toute autre erreur dit que le seed a dérivé.
                if exc.code != "conflict":
                    raise
                summary.skipped_mandates += 1
                logger.info("Mandat factice ignoré (%s) : %s", email, exc.message)

    for local_part, role in FUNCTIONAL_ACCOUNTS:
        email = f"fictif.{local_part}@{EMAIL_DOMAIN}"
        if not _exists(db, Member, Member.email, email):
            members.create_member(
                db,
                data=MemberCreate(email=email, account_type="functional", role=role, notes=NOTE),
                actor=actor,
            )
            summary.created += 1

    db.flush()
    summary.present = _present(db)
    return summary


def _present(db: Session) -> dict[str, int]:
    def count(model, where) -> int:
        return db.execute(select(func.count()).select_from(model).where(where)).scalar_one()

    def codes(rows) -> list[str]:
        return [row[0] for row in rows]

    is_fake = Member.email.like(f"%@{EMAIL_DOMAIN}")
    return {
        "membres": count(Member, is_fake),
        "groupes": count(Group, Group.code.in_(codes(GROUPS))),
        "pôles": count(Pole, Pole.code.in_(codes(POLES))),
        "postes": count(Position, Position.code.in_(codes(POSITIONS))),
        "mandats": count(Mandate, Mandate.member_id.in_(select(Member.id).where(is_fake))),
        "applications": count(Application, Application.code.in_(codes(APPLICATIONS))),
    }


def main() -> None:
    db = SessionLocal()
    try:
        summary = seed_dev_data(db)
        db.commit()
        print(summary.line())
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


if __name__ == "__main__":
    main()
