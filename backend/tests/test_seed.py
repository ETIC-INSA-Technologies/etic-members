"""Seed tests: minimal content, idempotence, and the create-only/no-overwrite rule."""

from __future__ import annotations

from app.core.constants import CORE_PERMISSION_CODES, SUPERADMIN_GROUP_CODE
from app.core.db import SessionLocal
from app.models import Group, GroupPermission, Permission
from seeds.seed_rbac import seed


def _run_seed() -> None:
    session = SessionLocal()
    try:
        seed(session)
        session.commit()
    finally:
        session.close()


def test_seed_creates_only_the_strict_minimum():
    _run_seed()
    session = SessionLocal()
    try:
        assert {g.code for g in session.query(Group).all()} == {SUPERADMIN_GROUP_CODE}
        assert {p.code for p in session.query(Permission).all()} == set(CORE_PERMISSION_CODES)
        # The superadmin group carries exactly the wildcard.
        group = session.query(Group).filter_by(code=SUPERADMIN_GROUP_CODE).one()
        links = session.query(GroupPermission).filter_by(group_id=group.id).all()
        codes = {session.get(Permission, link.permission_id).code for link in links}
        assert codes == {"*"}
        assert group.is_system is True
    finally:
        session.close()


def test_seed_is_idempotent_and_never_overwrites_admin_edits():
    _run_seed()

    # An admin customises names and (illegitimately, e.g. legacy data) drops a core tag.
    session = SessionLocal()
    perm = session.query(Permission).filter_by(code="eticmembers.members.read").one()
    perm.name = "Nom personnalisé"
    perm.description = "Description personnalisée"
    perm.is_system = False
    group = session.query(Group).filter_by(code=SUPERADMIN_GROUP_CODE).one()
    group.name = "Racine"
    session.commit()
    session.close()

    _run_seed()

    session = SessionLocal()
    try:
        perm = session.query(Permission).filter_by(code="eticmembers.members.read").one()
        # Create-only: the admin's wording survives the redeploy...
        assert perm.name == "Nom personnalisé"
        assert perm.description == "Description personnalisée"
        # ...but the core "critique" tag is healed.
        assert perm.is_system is True
        assert session.query(Group).filter_by(code=SUPERADMIN_GROUP_CODE).one().name == "Racine"
        # No duplicates either.
        assert session.query(Permission).filter_by(code="*").count() == 1
    finally:
        session.close()
