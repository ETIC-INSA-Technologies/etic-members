"""ETIC's current mandate: ``mandates.mandate_period_at`` and ``GET /api/ext/v1/mandates/current``.

The period logic is pure (changeover ``MM-DD`` + a day → year and inclusive bounds); the route
reads the ``mandate_changeover`` setting and is gated by the ``eticmembers.directory.read``
app scope.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta

import pytest

from app.core.db import SessionLocal
from app.services import app_settings
from app.services import mandates as mandates_service
from app.services.mandates import mandate_period_at, mandate_year_at
from tests.conftest import app_headers, attach_app_permission

READ = "eticmembers.directory.read"
URL = "/api/ext/v1/mandates/current"


# --- Period logic ---------------------------------------------------------------------


@pytest.mark.parametrize(
    ("changeover", "today", "expected"),
    [
        # Default changeover (1st April): ordinary day, changeover day, its eve.
        ("04-01", date(2026, 12, 16), ("2026-2027", date(2026, 4, 1), date(2027, 3, 31))),
        ("04-01", date(2026, 4, 1), ("2026-2027", date(2026, 4, 1), date(2027, 3, 31))),
        ("04-01", date(2026, 3, 31), ("2025-2026", date(2025, 4, 1), date(2026, 3, 31))),
        # Another changeover (15th September): same three cases.
        ("09-15", date(2027, 1, 10), ("2026-2027", date(2026, 9, 15), date(2027, 9, 14))),
        ("09-15", date(2026, 9, 15), ("2026-2027", date(2026, 9, 15), date(2027, 9, 14))),
        ("09-15", date(2026, 9, 14), ("2025-2026", date(2025, 9, 15), date(2026, 9, 14))),
        # 29th February: begins on 1st March in a common year.
        ("02-29", date(2027, 2, 28), ("2026-2027", date(2026, 3, 1), date(2027, 2, 28))),
        ("02-29", date(2028, 2, 29), ("2028-2029", date(2028, 2, 29), date(2029, 2, 28))),
    ],
)
def test_period(changeover, today, expected):
    assert mandate_period_at(changeover, today) == expected


@pytest.mark.parametrize("changeover", ["04-01", "01-01", "12-31", "02-29", "03-01"])
def test_period_contains_the_day_and_is_contiguous(changeover):
    """Every day of three years: the bounds hold the day, the year is the application's, and
    the day after ``end`` opens the next mandate."""
    current = date(2026, 1, 1)
    while current.year < 2029:
        year, start, end = mandate_period_at(changeover, current)
        assert year == mandate_year_at(changeover, current)
        assert start <= current <= end
        after = end + timedelta(days=1)
        assert mandate_period_at(changeover, after)[1] == after
        current += timedelta(days=1)


# --- Route ----------------------------------------------------------------------------


class _FrozenDate(date):
    """``date`` whose ``today()`` is fixed — the services read the civil date through it."""

    frozen = date(2026, 12, 16)

    @classmethod
    def today(cls):  # type: ignore[override]
        return cls.frozen


def _set_changeover(value: str, actor_id: uuid.UUID) -> None:
    session = SessionLocal()
    try:
        app_settings.update(
            session, changes={"mandate_changeover": value}, actor_member_id=actor_id
        )
        session.commit()
    finally:
        session.close()


def _read_app(make_app):
    app, secret = make_app(code="etic_browser", sso_enabled=False)
    attach_app_permission(app, READ)
    return app, secret


def test_route_returns_the_current_mandate(client, make_app, make_member, monkeypatch):
    monkeypatch.setattr(mandates_service, "date", _FrozenDate)
    _set_changeover("04-01", make_member().id)
    app, secret = _read_app(make_app)

    resp = client.get(URL, headers=app_headers(app, secret))
    assert resp.status_code == 200
    assert resp.json() == {"mandate_year": "2026-2027", "start": "2026-04-01", "end": "2027-03-31"}


def test_route_follows_the_changeover_setting(client, make_app, make_member, monkeypatch):
    monkeypatch.setattr(mandates_service, "date", _FrozenDate)
    _set_changeover("12-17", make_member().id)  # tomorrow: still the previous mandate
    app, secret = _read_app(make_app)

    body = client.get(URL, headers=app_headers(app, secret)).json()
    assert body == {"mandate_year": "2025-2026", "start": "2025-12-17", "end": "2026-12-16"}


def test_route_without_the_scope_is_refused(client, make_app):
    app, secret = make_app(code="etic_browser", sso_enabled=False)  # no scope attached
    resp = client.get(URL, headers=app_headers(app, secret))
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["required_permission"] == READ


def test_route_requires_app_credentials(client):
    assert client.get(URL).status_code == 401
