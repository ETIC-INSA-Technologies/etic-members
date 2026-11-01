"""Dev data seed: realistic fake data for the dev admin, create-only and idempotent."""

from __future__ import annotations

import pytest

from app.core.db import SessionLocal
from app.models import Application, Group, Mandate, Member, MemberGroup, Permission
from app.services.mandates import current_mandate_year
from seeds.seed_dev_data import (
    APP_PERMISSIONS,
    APPLICATIONS,
    EMAIL_DOMAIN,
    FUNCTIONAL_ACCOUNTS,
    GROUPS,
    MEMBERS,
    POLES,
    POSITIONS,
    DevDataSummary,
    member_email,
    seed_dev_data,
)


def _run() -> DevDataSummary:
    session = SessionLocal()
    try:
        summary = seed_dev_data(session)
        session.commit()
        return summary
    finally:
        session.close()


def _row_counts() -> dict[str, int]:
    session = SessionLocal()
    try:
        return {
            model.__name__: session.query(model).count()
            for model in (Application, Group, Mandate, Member, MemberGroup, Permission)
        }
    finally:
        session.close()


def test_creates_members_mandates_and_apps():
    summary = _run()
    # Every element of the tables, and every mandate of the plan (no clash on an empty base).
    assert summary.skipped_mandates == 0
    assert summary.present == {
        "membres": len(MEMBERS) + len(FUNCTIONAL_ACCOUNTS),
        "groupes": len(GROUPS),
        "pôles": len(POLES),
        "postes": len(POSITIONS),
        "mandats": sum(len(plan.split()) for *_, plan, _extra in MEMBERS),
        "applications": len(APPLICATIONS),
    }
    assert summary.created == sum(summary.present.values()) + len(APP_PERMISSIONS)

    session = SessionLocal()
    try:
        fake = session.query(Member).filter(Member.email.like(f"%@{EMAIL_DOMAIN}")).all()
        statuses = {m.status for m in fake}
        assert statuses == {"active", "alumni", "disabled"}
        years = {m.mandate_year for m in session.query(Mandate).all()}
        assert current_mandate_year(session) in years
        assert len(years) >= 3
        # Secrets are stored hashed only.
        for app in session.query(Application).all():
            assert app.secret_hash is not None and len(app.secret_hash) == 64
        president = session.query(Member).filter_by(email=member_email("Camille", "Lefebvre")).one()
        assert president.phone and president.phone.startswith("+33")
    finally:
        session.close()


def test_is_idempotent_and_keeps_manual_edits():
    first = _run()
    counts = _row_counts()

    # A hand edit in the admin must survive the next run (create-only).
    session = SessionLocal()
    try:
        member = session.query(Member).filter_by(email=member_email("Hugo", "Moreau")).one()
        member.first_name = "Hugues"
        session.commit()
    finally:
        session.close()

    second = _run()
    assert second.created == 0
    assert second.present == first.present
    assert _row_counts() == counts

    session = SessionLocal()
    try:
        member = session.query(Member).filter_by(email=member_email("Hugo", "Moreau")).one()
        assert member.first_name == "Hugues"
    finally:
        session.close()


def test_refused_in_production(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "APP_ENV", "production")
    session = SessionLocal()
    try:
        with pytest.raises(RuntimeError):
            seed_dev_data(session)
        assert session.query(Member).count() == 0
    finally:
        session.close()
