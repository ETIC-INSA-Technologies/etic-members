"""Superadmin de développement joignable avec ``AUTH_MODE=mock`` (sans Google).

Idempotent, **refusé en production**. Crée (ou soigne) un membre dont le ``google_sub`` vaut
``DEV_ADMIN_SUB`` et le place dans le groupe superadministrateur. Le bouton « Connexion
développeur » de l'admin (builds de dev uniquement, voir admin-frontend/src/auth/mockAuth.ts)
forge un jeton mock portant le même ``sub`` : un clic connecte donc ce superadmin.

Le profil est rempli (civilité, téléphone, date de naissance) pour que le dialogue
« Complétez votre profil » ne s'ouvre pas à chaque connexion et ne bloque pas les parcours
Playwright ; seuls les champs vides sont complétés, une valeur saisie à la main est gardée.

Garantit d'abord le socle RBAC (groupe superadministrateur + wildcard) via ``seed_rbac``, donc
fonctionne sur une base vierge sans lancer un seed séparé.

    python -m seeds.seed_dev_admin
"""

from __future__ import annotations

from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.constants import SUPERADMIN_GROUP_CODE
from app.core.db import SessionLocal
from app.core.logging import get_logger
from app.models import Group, Member, MemberGroup
from seeds.seed_rbac import seed as seed_rbac

logger = get_logger("seeds.dev_admin")

# Doit rester synchronisé avec admin-frontend/src/auth/mockAuth.ts.
DEV_ADMIN_SUB = "dev-admin"
DEV_ADMIN_EMAIL = "dev-admin@etic-insa.com"
DEV_ROLE_SUB = "dev-role"
DEV_ROLE_EMAIL = "dev-role@etic-insa.com"

# Champs exigés par ``services.members.is_profile_complete`` (prénom et nom posés à la création).
_DEV_PROFILE = {"gender": "male", "phone": "0600000000", "birth_date": date(2000, 1, 1)}


def seed_dev_admin(db: Session) -> Member:
    if settings.is_production:
        raise RuntimeError("seed_dev_admin est interdit en production (APP_ENV=production).")

    # Socle RBAC idempotent : garantit le groupe superadministrateur et le wildcard même sur
    # une base jamais seedée.
    seed_rbac(db)

    member = db.execute(
        select(Member).where(Member.google_sub == DEV_ADMIN_SUB)
    ).scalar_one_or_none()
    if member is None:
        member = Member(
            google_sub=DEV_ADMIN_SUB,
            email=DEV_ADMIN_EMAIL,
            email_verified=True,
            first_name="Dev",
            last_name="Admin",
            status="active",
        )
        db.add(member)
        db.flush()
        logger.info("Membre superadmin de dev créé : %s", DEV_ADMIN_EMAIL)

    for field, value in _DEV_PROFILE.items():
        if getattr(member, field) is None:
            setattr(member, field, value)

    group = db.execute(select(Group).where(Group.code == SUPERADMIN_GROUP_CODE)).scalar_one()
    link = db.execute(
        select(MemberGroup).where(
            MemberGroup.member_id == member.id, MemberGroup.group_id == group.id
        )
    ).scalar_one_or_none()
    if link is None:
        db.add(MemberGroup(member_id=member.id, group_id=group.id))
        db.flush()
    return member


def seed_dev_role(db: Session) -> Member:
    """Le second compte connectable en mock : un compte de poste, sans droit particulier, pour
    essayer deux comptes connectés à la fois."""
    if settings.is_production:
        raise RuntimeError("seed_dev_role est interdit en production (APP_ENV=production).")

    member = db.execute(
        select(Member).where(Member.google_sub == DEV_ROLE_SUB)
    ).scalar_one_or_none()
    if member is None:
        member = Member(
            google_sub=DEV_ROLE_SUB,
            email=DEV_ROLE_EMAIL,
            email_verified=True,
            account_type="functional",
            role="Responsable SI (dev)",
            status="active",
        )
        db.add(member)
        db.flush()
        logger.info("Compte de poste de dev créé : %s", DEV_ROLE_EMAIL)
    return member


def main() -> None:
    db = SessionLocal()
    try:
        member = seed_dev_admin(db)
        seed_dev_role(db)
        db.commit()
        print(f"Superadmin de dev prêt : {member.email} (sub={DEV_ADMIN_SUB}).")
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


if __name__ == "__main__":
    main()
