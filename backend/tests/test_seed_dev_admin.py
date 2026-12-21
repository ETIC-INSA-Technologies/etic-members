"""Dev-admin seed: creates a superadmin usable with AUTH_MODE=mock, idempotently."""

from __future__ import annotations

import pytest

from app.core.constants import SUPERADMIN_GROUP_CODE
from app.core.db import SessionLocal
from app.models import Group, Member, MemberGroup
from app.services.members import is_profile_complete
from seeds.seed_dev_admin import DEV_ADMIN_SUB, DEV_ROLE_SUB, seed_dev_admin, seed_dev_role


def _run() -> None:
    session = SessionLocal()
    try:
        seed_dev_admin(session)
        session.commit()
    finally:
        session.close()


def test_creates_superadmin_member_matching_the_mock_sub():
    _run()
    session = SessionLocal()
    try:
        member = session.query(Member).filter_by(google_sub=DEV_ADMIN_SUB).one()
        assert member.status == "active"
        group = session.query(Group).filter_by(code=SUPERADMIN_GROUP_CODE).one()
        assert (
            session.query(MemberGroup).filter_by(member_id=member.id, group_id=group.id).count()
            == 1
        )
    finally:
        session.close()


def test_profile_is_complete_so_the_completion_prompt_stays_closed():
    _run()
    session = SessionLocal()
    try:
        member = session.query(Member).filter_by(google_sub=DEV_ADMIN_SUB).one()
        assert is_profile_complete(member)
    finally:
        session.close()


def test_is_idempotent():
    _run()
    _run()
    session = SessionLocal()
    try:
        assert session.query(Member).filter_by(google_sub=DEV_ADMIN_SUB).count() == 1
        member = session.query(Member).filter_by(google_sub=DEV_ADMIN_SUB).one()
        # No duplicate group membership on a second run.
        assert session.query(MemberGroup).filter_by(member_id=member.id).count() == 1
    finally:
        session.close()


def test_second_account_is_a_functional_one_created_once():
    session = SessionLocal()
    try:
        seed_dev_role(session)
        session.commit()
        seed_dev_role(session)
        session.commit()
        member = session.query(Member).filter_by(google_sub=DEV_ROLE_SUB).one()
        assert member.is_functional and member.status == "active"
    finally:
        session.close()


@pytest.mark.parametrize("seed", [seed_dev_admin, seed_dev_role])
def test_refused_in_production(monkeypatch, seed):
    from app.core.config import settings

    monkeypatch.setattr(settings, "APP_ENV", "production")
    session = SessionLocal()
    try:
        with pytest.raises(RuntimeError):
            seed(session)
    finally:
        session.close()
