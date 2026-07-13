"""Minimal standard 5-field CRON support (stdlib only).

``minute hour day-of-month month day-of-week``, with ``*``, lists (``1,15``), ranges
(``1-5``), steps (``*/10``, ``1-30/2``) and Sunday written either ``0`` or ``7``.

This is the single implementation of the schedule an admin sets in the "Paramètres"
page. Three readers share it, which is why it lives in ``core`` rather than next to
any one of them:

- ``services/app_settings`` validates the expression on write;
- ``maintenance/schedule`` (run by the backup services) waits for the next occurrence;
- ``services/system`` derives "backup overdue" and "next run" for the admin page.

All times are UTC: the containers run on UTC and the API compares against
``datetime.now(UTC)``, so "0 3 * * 0" means Sunday 03:00 UTC everywhere.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from functools import lru_cache

# (low, high) per field, in CRON order. Day-of-week accepts 7 as an alias for Sunday
# (0); ``_parse_field`` normalises it away.
_BOUNDS: tuple[tuple[int, int], ...] = ((0, 59), (0, 23), (1, 31), (1, 12), (0, 7))

# A day-of-month/month pair such as "29 2" (29 February) recurs at most every 8 years.
_MAX_SEARCH_DAYS = 366 * 8 + 1


class CronError(ValueError):
    """Malformed CRON expression."""


def _to_int(raw: str) -> int:
    try:
        return int(raw)
    except ValueError:
        raise CronError(f"« {raw} » n'est pas un entier") from None


def _parse_field(raw: str, low: int, high: int) -> frozenset[int]:
    values: set[int] = set()
    for part in raw.split(","):
        if not part:
            raise CronError(f"champ vide dans « {raw} »")
        base, has_step, step_raw = part.partition("/")
        step = _to_int(step_raw) if has_step else 1
        if step < 1:
            raise CronError(f"pas invalide dans « {part} »")
        if base == "*":
            start, end = low, high
        elif "-" in base:
            start_raw, _, end_raw = base.partition("-")
            start, end = _to_int(start_raw), _to_int(end_raw)
        else:
            start = _to_int(base)
            # Vixie cron reads a bare "5/2" as "from 5 to the end of the range, every 2".
            end = high if has_step else start
        if start > end:
            raise CronError(f"intervalle décroissant dans « {part} »")
        if start < low or end > high:
            raise CronError(f"« {part} » sort des bornes {low}-{high}")
        values.update(range(start, end + 1, step))
    return frozenset(values)


class _Schedule:
    """A parsed expression, ready to be matched against a datetime."""

    __slots__ = ("minutes", "hours", "days", "months", "weekdays", "_day_or")

    def __init__(self, expr: str) -> None:
        fields = expr.split()
        if len(fields) != 5:
            raise CronError("une expression CRON comporte 5 champs")
        minute, hour, day, month, weekday = (
            _parse_field(f, low, high) for f, (low, high) in zip(fields, _BOUNDS, strict=True)
        )
        self.minutes = minute
        self.hours = hour
        self.days = day
        self.months = month
        self.weekdays = frozenset(0 if v == 7 else v for v in weekday)
        if not self.minutes or not self.hours or not self.days or not self.months:
            raise CronError("un champ ne sélectionne aucune valeur")
        # POSIX quirk: when BOTH day-of-month and day-of-week are restricted, a day
        # matches if EITHER does (so "0 3 13 * 5" is the 13th *or* any Friday).
        self._day_or = fields[2].strip() != "*" and fields[4].strip() != "*"

    def matches_day(self, moment: datetime) -> bool:
        if moment.month not in self.months:
            return False
        weekday = (moment.weekday() + 1) % 7  # Python Monday=0 -> CRON Sunday=0
        day_hit = moment.day in self.days
        weekday_hit = weekday in self.weekdays
        return day_hit or weekday_hit if self._day_or else day_hit and weekday_hit

    def matches(self, moment: datetime) -> bool:
        return (
            moment.minute in self.minutes and moment.hour in self.hours and self.matches_day(moment)
        )


@lru_cache(maxsize=32)
def _compile(expr: str) -> _Schedule:
    return _Schedule(expr)


# Point de départ fixe (et donc mémoïsable) de la preuve d'atteignabilité ci-dessous.
# Une année bissextile, pour qu'un « 29 février » soit trouvé sans dépendre de la date du
# jour : la validation doit être déterministe, sinon la même expression pourrait être
# acceptée aujourd'hui et refusée demain.
_REACHABILITY_PROBE = datetime(2000, 1, 1, tzinfo=UTC)


@lru_cache(maxsize=32)
def _assert_reachable(expr: str) -> None:
    """Lève :class:`CronError` si l'expression, bien que syntaxiquement correcte, ne peut
    JAMAIS se déclencher (« 0 0 30 2 * » : le 30 février n'existe pas).

    Les champs sont validés indépendamment les uns des autres ; seul un calcul d'occurrence
    réelle révèle une combinaison jour/mois impossible. Sans ce garde-fou, une telle
    expression est acceptée par l'API puis fait boucler la boucle d'attente des services de
    sauvegarde à l'infini — plus aucune sauvegarde, définitivement.
    """
    next_occurrence(expr, _REACHABILITY_PROBE)


def is_reachable(expr: str) -> bool:
    """Whether ``expr`` is well-formed AND actually fires at least once."""
    try:
        _assert_reachable(" ".join(expr.split()))
    except CronError:
        return False
    return True


def validate(expr: str) -> str:
    """Return the normalised expression, or raise :class:`CronError`.

    Validates the *shape* of each field AND that the expression is reachable — a CRON that
    never fires is not a schedule, it is a disabled backup.
    """
    normalised = " ".join(expr.split())
    _compile(normalised)
    _assert_reachable(normalised)
    return normalised


def matches(expr: str, moment: datetime) -> bool:
    """Whether ``moment`` (minute resolution) is a scheduled instant."""
    return _compile(expr).matches(moment)


def _floor_minute(moment: datetime) -> datetime:
    return moment.replace(second=0, microsecond=0)


def next_occurrence(expr: str, after: datetime) -> datetime:
    """The first scheduled instant strictly after ``after``."""
    schedule = _compile(expr)
    cursor = _floor_minute(after) + timedelta(minutes=1)
    for _ in range(_MAX_SEARCH_DAYS):
        if schedule.matches_day(cursor):
            for hour in sorted(schedule.hours):
                if hour < cursor.hour:
                    continue
                for minute in sorted(schedule.minutes):
                    if hour == cursor.hour and minute < cursor.minute:
                        continue
                    return cursor.replace(hour=hour, minute=minute)
        cursor = (cursor + timedelta(days=1)).replace(hour=0, minute=0)
    raise CronError(f"« {expr} » ne se déclenche jamais")


def previous_occurrence(expr: str, before: datetime) -> datetime:
    """The last scheduled instant strictly before ``before``."""
    schedule = _compile(expr)
    cursor = _floor_minute(before) - timedelta(minutes=1)
    for _ in range(_MAX_SEARCH_DAYS):
        if schedule.matches_day(cursor):
            for hour in sorted(schedule.hours, reverse=True):
                if hour > cursor.hour:
                    continue
                for minute in sorted(schedule.minutes, reverse=True):
                    if hour == cursor.hour and minute > cursor.minute:
                        continue
                    return cursor.replace(hour=hour, minute=minute)
        cursor = (cursor - timedelta(days=1)).replace(hour=23, minute=59)
    raise CronError(f"« {expr} » ne se déclenche jamais")


def next_run_at(expr: str, *, now: datetime | None = None) -> datetime:
    return next_occurrence(expr, now or datetime.now(UTC))
