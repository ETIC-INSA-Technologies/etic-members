"""CRON parsing/scheduling tests (app.core.cron).

This module is the single source of truth for when the backup services run and for
whether the admin page calls a backup late, so its edge cases are worth pinning down.
"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from app.core import cron

WEEKLY_SUNDAY_3AM = "0 3 * * 0"


def at(iso: str) -> datetime:
    return datetime.fromisoformat(iso).replace(tzinfo=UTC)


def test_validate_normalises_whitespace():
    assert cron.validate("  0   3 * * 0 ") == WEEKLY_SUNDAY_3AM


@pytest.mark.parametrize(
    "expr",
    [
        "",
        "0 3 * *",  # 4 fields
        "0 3 * * * *",  # 6 fields
        "60 3 * * *",  # minute out of range
        "0 24 * * *",  # hour out of range
        "0 3 0 * *",  # day-of-month is 1-based
        "0 3 * 13 *",  # month out of range
        "0 3 * * 8",  # day-of-week is 0-7
        "a b c d e",
        "*/0 * * * *",  # zero step
        "5-1 * * * *",  # descending range
    ],
)
def test_validate_rejects_malformed(expr):
    with pytest.raises(cron.CronError):
        cron.validate(expr)


def test_next_and_previous_are_strict():
    """An instant that matches is neither its own next nor its own previous occurrence.

    ``wait`` relies on this: a cycle finishing within its trigger minute must not fire
    again, and an on-time backup must not look overdue against its own run.
    """
    noon_daily = "0 12 * * *"
    assert cron.next_occurrence(noon_daily, at("2026-07-09T12:00")) == at("2026-07-10T12:00")
    assert cron.previous_occurrence(noon_daily, at("2026-07-09T12:00")) == at("2026-07-08T12:00")


def test_weekly_expression_lands_on_sunday():
    # 2026-07-09 is a Thursday; the surrounding Sundays are the 5th and the 12th.
    assert cron.next_occurrence(WEEKLY_SUNDAY_3AM, at("2026-07-09T12:00")) == at("2026-07-12T03:00")
    assert cron.previous_occurrence(WEEKLY_SUNDAY_3AM, at("2026-07-09T12:00")) == at(
        "2026-07-05T03:00"
    )


def test_sunday_accepts_seven_as_alias_of_zero():
    assert cron.next_occurrence("0 3 * * 7", at("2026-07-09T12:00")) == at("2026-07-12T03:00")


def test_steps_lists_and_ranges():
    assert cron.next_occurrence("*/15 * * * *", at("2026-07-09T12:07")) == at("2026-07-09T12:15")
    assert cron.next_occurrence("0 0 1,15 * *", at("2026-07-09T12:00")) == at("2026-07-15T00:00")
    # 1-30/10 selects the 1st, 11th and 21st.
    assert cron.next_occurrence("0 0 1-30/10 * *", at("2026-07-09T12:00")) == at("2026-07-11T00:00")


def test_day_of_month_or_day_of_week_when_both_restricted():
    """POSIX quirk: with both day fields restricted, EITHER matching selects the day."""
    # "the 13th, or any Friday" — Friday 6 November 2026 comes before the 13th.
    assert cron.next_occurrence("0 3 13 * 5", at("2026-11-01T12:00")) == at("2026-11-06T03:00")


def test_matches_is_minute_resolution():
    assert cron.matches(WEEKLY_SUNDAY_3AM, at("2026-07-12T03:00"))
    assert not cron.matches(WEEKLY_SUNDAY_3AM, at("2026-07-12T03:01"))


def test_rare_date_is_found_across_leap_years():
    # 2027 is not a leap year: the next 29 February is in 2028.
    assert cron.next_occurrence("0 3 29 2 *", at("2026-07-09T12:00")) == at("2028-02-29T03:00")
