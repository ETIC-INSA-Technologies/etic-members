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
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from typing import Any

from fastapi import Request
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.core import cron
from app.core.config import settings
from app.core.constants import MAX_MANDATE_YEAR, MIN_MANDATE_YEAR
from app.core.errors import AppError
from app.core.logging import get_logger
from app.models import AppSetting
from app.services import audit

logger = get_logger("services.app_settings")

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
    if not (MIN_MANDATE_YEAR <= value <= MAX_MANDATE_YEAR):
        raise AppError(
            "validation_error",
            f"L'année doit être comprise entre {MIN_MANDATE_YEAR} et {MAX_MANDATE_YEAR}.",
            422,
            {"field": key},
        )
    return value


def _coerce_cron(key: str, raw: Any) -> str:
    """Validate a standard 5-field CRON expression (minute hour dom month dow).

    Parsed by the very module that schedules the backup services (``core.cron``), so a
    value accepted here is guaranteed to be one they can act on — y compris le fait qu'elle
    se déclenche AU MOINS UNE FOIS. Valider les cinq champs indépendamment ne suffit pas :
    « 0 0 30 2 * » (30 février) a cinq champs parfaitement valides et ne se produit jamais.
    Acceptée, elle faisait tourner la boucle d'attente des services de sauvegarde à l'infini
    — plus aucune sauvegarde, définitivement, sans le moindre message d'erreur.
    ``cron.validate`` calcule donc une occurrence réelle et refuse (422) une expression
    inatteignable.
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


_MIN_BYTE_SIZE = 1024  # 1 KiB — below this every upload would fail, so refuse it.

# Plafond DUR des plafonds : aucune valeur saisie dans « Paramètres » ne peut le dépasser.
#
# POURQUOI. ``max_request_body_bytes`` est lu à chaud par ``BodySizeLimitMiddleware``
# (main.py), dont le rôle est justement d'empêcher qu'un corps démesuré soit tamponné. Sans
# borne supérieure ici, un détenteur de ``eticmembers.settings.manage`` pouvait porter ce
# plafond à plusieurs gigaoctets depuis l'interface — et DÉSARMER ainsi, d'un champ de
# formulaire, la protection structurelle qui borne la mémoire et le disque du serveur. Un
# réglage d'interface ne doit jamais pouvoir annuler une garde du code : il peut la resserrer,
# jamais la lever.
#
# La valeur est délibérément très au-dessus de tout usage légitime (un bulletin scanné ou une
# photo de profil font quelques Mio, cf. MAX_PHOTO_SIZE_BYTES) et très en dessous de ce qu'il
# faudrait pour nuire au serveur. Elle borne aussi les plafonds par fichier, qui ne peuvent de
# toute façon pas excéder le plafond global (cf. _validate_consistency).
_MAX_BYTE_SIZE = 64 * 1024 * 1024  # 64 Mio


def _coerce_byte_size(key: str, raw: Any) -> int:
    """A size in bytes: an integer between 1 KiB and :data:`_MAX_BYTE_SIZE`."""
    value = _coerce_positive_int(key, raw)
    if value < _MIN_BYTE_SIZE:
        raise AppError(
            "validation_error",
            "La taille maximale doit valoir au moins 1 Kio (1024 octets).",
            422,
            {"field": key, "min_bytes": _MIN_BYTE_SIZE},
        )
    if value > _MAX_BYTE_SIZE:
        raise AppError(
            "validation_error",
            f"La taille maximale ne peut pas dépasser {_MAX_BYTE_SIZE // (1024 * 1024)} Mio : "
            "au-delà, le plafond ne protège plus le serveur contre un envoi démesuré.",
            422,
            {"field": key, "max_bytes": _MAX_BYTE_SIZE},
        )
    return value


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
    _Setting("max_photo_size_bytes", "MAX_PHOTO_SIZE_BYTES", _coerce_byte_size),
    _Setting("max_membership_form_size_bytes", "MAX_MEMBERSHIP_FORM_SIZE_BYTES", _coerce_byte_size),
    _Setting("max_request_body_bytes", "MAX_REQUEST_BODY_BYTES", _coerce_byte_size),
)

_BY_KEY: dict[str, _Setting] = {s.key: s for s in REGISTRY}

# Per-file caps that can never exceed the global request-body cap: the body limit is
# enforced by the ASGI middleware *before* the per-file check runs, so a per-file cap
# above it would silently make every such upload fail with a 413.
_FILE_SIZE_KEYS = ("max_photo_size_bytes", "max_membership_form_size_bytes")


def _validate_consistency(values: dict[str, Any]) -> None:
    body_cap = values["max_request_body_bytes"]
    for key in _FILE_SIZE_KEYS:
        if values[key] > body_cap:
            raise AppError(
                "validation_error",
                "Le plafond global du corps de requête doit être supérieur ou égal à chaque "
                "plafond de fichier, sinon aucun envoi ne peut aboutir.",
                422,
                {"field": key, "max_request_body_bytes": body_cap, key: values[key]},
            )


# Ultime filet de sécurité : si le ``.env`` LUI-MÊME porte une cadence impossible (« 0 0 30
# 2 * »), ``default()`` lèverait, et la voie de repli de ``get_all``/``get_value`` — qui
# appelle justement ``default()`` — lèverait à son tour : plus de page « Paramètres », plus
# de service de sauvegarde, un 500 partout. On retombe alors sur une cadence sûre, et
# ``services/system.check_backup_health`` en fait un incident critique explicite. Une
# mauvaise configuration doit dégrader le service, pas l'abattre.
_SAFE_CRON_FALLBACK = "0 3 * * 0"  # dimanche 03:00 UTC


def _safe_default(s: _Setting) -> Any:
    """Le défaut ``.env`` d'un réglage, en refusant de tomber sur une valeur inexploitable.

    Même raisonnement que pour la cadence CRON ci-dessus, appliqué aux tailles : depuis que
    ``_coerce_byte_size`` impose un plafond dur, un ``.env`` qui déclare (par exemple)
    ``MAX_REQUEST_BODY_BYTES=1073741824`` ferait lever ``default()`` — et donc la voie de repli
    de ``get_all``/``get_value``, qui l'appelle. Un 500 sur la page « Paramètres » ET sur tout
    lecteur de réglage, pour une valeur qui était acceptée hier : on borne, on journalise, on
    continue.
    """
    try:
        return s.default()
    except AppError:
        if s.coerce is _coerce_cron:
            return _SAFE_CRON_FALLBACK
        if s.coerce is _coerce_byte_size:
            raw = getattr(settings, s.config_attr)
            clamped = min(max(_coerce_positive_int(s.key, raw), _MIN_BYTE_SIZE), _MAX_BYTE_SIZE)
            logger.warning(
                "Réglage %s : la valeur du .env (%s) est hors bornes, repli sur %d octets.",
                s.key,
                raw,
                clamped,
            )
            return clamped
        raise


def get_defaults() -> dict[str, Any]:
    """The ``.env`` default (typed) for every setting."""
    return {s.key: _safe_default(s) for s in REGISTRY}


def _stored_values(db: Session) -> dict[str, str]:
    rows = db.execute(select(AppSetting.key, AppSetting.value)).all()
    return {key: value for key, value in rows}


def raw_value(db: Session, key: str) -> str:
    """La valeur BRUTE telle qu'elle est configurée : la ligne ``app_settings`` si elle
    existe, sinon la chaîne du ``.env``.

    ``get_value`` masque volontairement une valeur illisible en retombant sur le défaut —
    c'est ce qui empêche une ligne éditée à la main de faire tomber un lecteur. Mais ce
    masquage est SILENCIEUX : la surveillance (``system.check_backup_health``) a besoin de
    voir la valeur réellement configurée pour pouvoir dire « votre cadence est impossible,
    c'est la cadence de repli qui s'applique ».
    """
    if key not in _BY_KEY:
        raise KeyError(key)
    row = db.get(AppSetting, key)
    if row is not None:
        return row.value
    return str(getattr(settings, _BY_KEY[key].config_attr))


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
                result[s.key] = _safe_default(s)
        else:
            result[s.key] = _safe_default(s)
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
        return _safe_default(setting)
    # Same defensive semantics as ``get_all``: a manually-edited row never crashes a
    # reader — fall back to the .env default when coercion fails.
    try:
        return setting.coerce(key, row.value)
    except AppError:
        return _safe_default(setting)


# The ASGI body-size middleware runs on *every* request and has no DB session, so it
# cannot call ``get_value``. Cache the effective values for a short while instead: an
# admin change takes effect within the TTL (immediately in the process that wrote it,
# which invalidates the cache once the change is committed — see :func:`update`).
#
# Only values actually READ from the database are ever cached. When the database is
# unreachable, :func:`get_all_cached` degrades to the ``.env`` defaults for its own caller
# but does not store them: otherwise the RBAC hot path (:func:`get_value_cached`, via the
# current mandate year) would be served those defaults for a whole TTL after a single
# transient error — a wrong changeover day, hence a wrong mandate year, hence wrong
# inherited groups — even though its caller's own session could read the real row.
_CACHE_TTL_SECONDS = 30.0
_cached_values: dict[str, Any] | None = None
_cached_at: float = 0.0


def invalidate_cache() -> None:
    global _cached_values
    _cached_values = None


def _invalidate_cache_after_commit(db: Session) -> None:
    """Drop the cache when ``db``'s transaction COMMITS, not when the change is flushed.

    Invalidating at flush time leaves a window until the commit where a concurrent reader
    (another session, not seeing the uncommitted row) refills the cache with the OLD value —
    which then survives the commit for a whole TTL. A rollback changes nothing in the
    database, so nothing to invalidate then."""
    event.listen(db, "after_commit", lambda _session: invalidate_cache(), once=True)


def get_all_cached() -> dict[str, Any]:
    """Effective values, memoised for ``_CACHE_TTL_SECONDS``.

    Opens its own session. Degrades to the ``.env`` defaults if the database is
    unreachable — a transient DB outage must not turn every request into a 500 — without
    caching them (see the note above ``_CACHE_TTL_SECONDS``).
    """
    global _cached_values, _cached_at
    now = time.monotonic()
    if _cached_values is not None and now - _cached_at < _CACHE_TTL_SECONDS:
        return _cached_values

    from app.core.db import SessionLocal

    try:
        with SessionLocal() as db:
            values = get_all(db)
    except Exception:  # noqa: BLE001 — never fail a request on a settings read
        return get_defaults()
    _cached_values = values
    _cached_at = now
    return values


def get_value_cached(db: Session, key: str) -> Any:
    """Effective value of a single setting, served from the same process-wide cache as
    :func:`get_all_cached` (same TTL, same :func:`invalidate_cache`).

    Made for the RBAC hot path: every permission check needs the current mandate year, i.e.
    ``mandate_changeover`` — read from the table on *each* call, it was the single most
    repeated query of the external SSO routes (introspection, ``/ext/me``, authz). Unlike
    :func:`get_all_cached`, a cache miss is filled through the caller's ``db`` rather than a
    second session: no extra connection, and no interference with the request's transaction.

    Coherence: the writing process invalidates on commit; another process sees the
    change within ``_CACHE_TTL_SECONDS`` — for a changeover *day*, a 30 s lag is nothing.
    """
    global _cached_values, _cached_at
    if key not in _BY_KEY:
        raise KeyError(key)
    now = time.monotonic()
    if _cached_values is None or now - _cached_at >= _CACHE_TTL_SECONDS:
        _cached_values = get_all(db)
        _cached_at = now
    return _cached_values[key]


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
        invalidate_cache()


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

    # Validate + coerce every incoming value first, then check the cross-field rules on
    # the resulting state, so a partial update can never leave an inconsistent set.
    coerced_changes = {key: _BY_KEY[key].coerce(key, raw) for key, raw in changes.items()}
    _validate_consistency({**before, **coerced_changes})

    old_value: dict[str, Any] = {}
    new_value: dict[str, Any] = {}
    for key, coerced in coerced_changes.items():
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
        _invalidate_cache_after_commit(db)

    if "mandate_changeover" in new_value:
        # The changeover day *is* the day the next mandate year begins, so the statuses a
        # committed handover deferred to that day must follow it. Imported here: the
        # handover service reads settings, so the dependency only holds one way at import.
        from app.services import handover

        moved = handover.resync_pending_apply_dates(db)
        if moved:
            audit.record(
                db,
                actor_member_id=actor_member_id,
                action="mandate.status_changes_rescheduled",
                resource_type="handover",
                old_value={"mandate_changeover": old_value["mandate_changeover"]},
                new_value={
                    "mandate_changeover": new_value["mandate_changeover"],
                    "rescheduled": moved,
                },
                request=request,
            )

    return get_all(db)
