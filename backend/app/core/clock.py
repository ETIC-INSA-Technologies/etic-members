"""One clock for the auth code, so a test can move time for a whole feature at once.

Code that computes or compares an instant calls ``clock.now()`` through the module
(``from app.core import clock``), never ``from app.core.clock import now``: a test then
patches ``app.core.clock.now`` once and every caller — SSO codes, refresh tokens,
application-secret overlap — sees the same moved time. Two helpers that each owned a private
``_now`` used to let a test move one clock and not the other.
"""

from __future__ import annotations

from datetime import UTC, datetime


def now() -> datetime:
    """The current instant, timezone-aware (UTC)."""
    return datetime.now(UTC)


def as_utc(value: datetime) -> datetime:
    """Normalise a datetime read from the database to an aware UTC value.

    SQLite (tests) returns naive datetimes for ``DateTime(timezone=True)`` columns, where
    PostgreSQL returns aware ones; comparing the two raises. A naive value is UTC by
    construction here: every write goes through :func:`now`.
    """
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)
