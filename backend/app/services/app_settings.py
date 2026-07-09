"""Application-settings business logic.

The *live* value of each admin-overridable setting is stored as a string in the
``app_settings`` table; its **default** comes from ``app.core.config.settings`` (i.e.
the ``.env``). A key absent from the table therefore transparently falls back to the
``.env`` default — nothing is ever lost on a redeploy, and an admin change persists.

A single ``REGISTRY`` is the source of truth: it maps each public setting key to the
config attribute holding its default and to a validator/coercer. The API
(``api/v1/settings.py``), the startup seeding and the backup scripts all read effective
values through here, so the set of settings and their validation live in one place.
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from typing import Any

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import cron
from app.core.config import settings
from app.core.errors import AppError
from app.models import AppSetting
from app.services import audit

# --- Value validators / coercers --------------------------------------------------
# Each returns the parsed Python value or raises AppError(422). They accept ``str``
# (from the DB / API payload) as well as the already-typed default from config.


def _coerce_positive_int(key: str, raw: Any) -> int:
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        raise AppError(
            "validation_error",
            "La valeur doit être un entier.",
            422,
            {"field": key},
        ) from None
    if value < 1:
        raise AppError(
            "validation_error",
            "La valeur doit être un entier supérieur ou égal à 1.",
            422,
            {"field": key},
        )
    return value


def _coerce_year(key: str, raw: Any) -> int:
    """Validate a 4-digit calendar year (the mandate dropdown's starting year)."""
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        raise AppError(
            "validation_error",
            "L'année doit être un entier à quatre chiffres.",
            422,
            {"field": key},
        ) from None
    if not (1900 <= value <= 2999):
        raise AppError(
            "validation_error",
            "L'année doit être comprise entre 1900 et 2999.",
            422,
            {"field": key},
        )
    return value


def _coerce_cron(key: str, raw: Any) -> str:
    """Validate a standard 5-field CRON expression (minute hour dom month dow).

    Parsed by the very module that schedules the backup services (``core.cron``), so a
    value accepted here is guaranteed to be one they can act on.
    """
    value = str(raw).strip()
    try:
        return cron.validate(value)
    except cron.CronError as exc:
        raise AppError(
            "validation_error",
            f"Expression CRON invalide ({exc}). Exemple attendu : « 0 3 * * 0 ».",
            422,
            {"field": key, "value": value},
        ) from None


def _coerce_mmdd(key: str, raw: Any) -> str:
    """Validate a ``MM-DD`` day-of-year (year-agnostic; a leap year is used to allow 02-29)."""
    value = str(raw).strip()
    match = re.match(r"^(\d{2})-(\d{2})$", value)
    if match:
        try:
            date(2000, int(match.group(1)), int(match.group(2)))  # 2000 is a leap year
            return value
        except ValueError:
            pass
    raise AppError(
        "validation_error",
        "La date doit être au format MM-JJ et correspondre à un jour valide (ex. « 04-01 »).",
        422,
        {"field": key, "value": value},
    )


@dataclass(frozen=True)
class _Setting:
    key: str
    config_attr: str  # attribute on ``settings`` holding the .env default
    coerce: Callable[[str, Any], Any]

    def default(self) -> Any:
        return self.coerce(self.key, getattr(settings, self.config_attr))


# Public settings, in display order. Adding a setting = one entry here + one env var.
REGISTRY: tuple[_Setting, ...] = (
    _Setting("db_backup_max_count", "BACKUP_MAX_COUNT", _coerce_positive_int),
    _Setting("media_backup_max_count", "MEDIA_BACKUP_SNAPSHOTS", _coerce_positive_int),
    _Setting("db_backup_cron", "BACKUP_DB_CRON", _coerce_cron),
    _Setting("media_backup_cron", "BACKUP_MEDIA_CRON", _coerce_cron),
    _Setting("mandate_changeover", "MANDATE_CHANGEOVER", _coerce_mmdd),
    _Setting("mandate_start_year", "MANDATE_START_YEAR", _coerce_year),
)

_BY_KEY: dict[str, _Setting] = {s.key: s for s in REGISTRY}


# --- Reads ------------------------------------------------------------------------


def get_defaults() -> dict[str, Any]:
    """The ``.env`` default (typed) for every setting."""
    return {s.key: s.default() for s in REGISTRY}


def _stored_values(db: Session) -> dict[str, str]:
    rows = db.execute(select(AppSetting.key, AppSetting.value)).all()
    return {key: value for key, value in rows}


def get_all(db: Session) -> dict[str, Any]:
    """Effective (typed) value of every setting: DB override if present, else .env default."""
    stored = _stored_values(db)
    result: dict[str, Any] = {}
    for s in REGISTRY:
        if s.key in stored:
            # Stored values were validated on write; coerce again defensively so a
            # manually-edited row can never crash a reader (fall back to the default).
            try:
                result[s.key] = s.coerce(s.key, stored[s.key])
            except AppError:
                result[s.key] = s.default()
        else:
            result[s.key] = s.default()
    return result


def get_value(db: Session, key: str) -> Any:
    """Effective value of a single setting (raises if the key is unknown).

    Reads only the requested row — this sits on the hot path of every permission
    check (via ``current_mandate_year``), so it must not scan the whole table.
    """
    if key not in _BY_KEY:
        raise KeyError(key)
    setting = _BY_KEY[key]
    row = db.get(AppSetting, key)
    if row is None:
        return setting.default()
    # Same defensive semantics as ``get_all``: a manually-edited row never crashes a
    # reader — fall back to the .env default when coercion fails.
    try:
        return setting.coerce(key, row.value)
    except AppError:
        return setting.default()


# --- Writes -----------------------------------------------------------------------


def ensure_defaults(db: Session) -> None:
    """Insert any missing setting with its ``.env`` default (idempotent).

    Keeps the table self-describing and lets external readers (backup scripts) always
    find a row. Never overwrites an existing admin override.
    """
    existing = set(_stored_values(db).keys())
    added = False
    for s in REGISTRY:
        if s.key not in existing:
            db.add(AppSetting(key=s.key, value=str(getattr(settings, s.config_attr))))
            added = True
    if added:
        db.commit()


def update(
    db: Session,
    *,
    changes: dict[str, Any],
    actor_member_id: uuid.UUID,
    request: Request | None = None,
) -> dict[str, Any]:
    """Validate and persist a partial update; audits the diff. Returns all effective values."""
    unknown = set(changes) - set(_BY_KEY)
    if unknown:
        raise AppError(
            "validation_error",
            "Paramètre(s) inconnu(s).",
            422,
            {"unknown": sorted(unknown)},
        )

    before = get_all(db)
    old_value: dict[str, Any] = {}
    new_value: dict[str, Any] = {}
    for key, raw in changes.items():
        setting = _BY_KEY[key]
        coerced = setting.coerce(key, raw)  # validates; raises 422 on bad input
        if coerced == before[key]:
            continue  # no-op change, skip
        row = db.get(AppSetting, key)
        if row is None:
            db.add(AppSetting(key=key, value=str(coerced)))
        else:
            row.value = str(coerced)
        old_value[key] = before[key]
        new_value[key] = coerced

    if new_value:
        db.flush()
        audit.record(
            db,
            actor_member_id=actor_member_id,
            action="settings.updated",
            resource_type="settings",
            old_value=old_value,
            new_value=new_value,
            request=request,
        )

    return get_all(db)
