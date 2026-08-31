"""Structured logging with redaction of tokens, secrets and authorization headers.

The cahier (§18.6, §21.6) forbids tokens/secrets/personal data from appearing in logs.
We install a logging filter that scrubs sensitive substrings from every emitted record.
"""

from __future__ import annotations

import logging
import re
import sys
from typing import Any

from app.core.config import settings

# Keys / header names whose *values* must never be logged. Single source of truth: the
# logging filter, the audit writer and the incident recorder all redact against this list,
# so adding a key here protects every sink at once.
SENSITIVE_KEYS = (
    "authorization",
    "token",
    "id_token",
    "access_token",
    "refresh_token",
    "secret",
    "secret_hash",
    "client_secret",
    "password",
    "session_secret",
    "internal_jwt_secret",
    "x-application-secret",
    "x-app-secret",
    "cookie",
    "set-cookie",
    "api_key",
    "apikey",
    # Stockage des sauvegardes (S3) : identifiants du bucket, clé de chiffrement des
    # artefacts, mot de passe du rôle etic_backup (PGPASSWORD du service backup).
    "pgpassword",
    "backup_pgpassword",
    "secret_access_key",
    "aws_secret_access_key",
    "backup_s3_secret_access_key",
    "encryption_key",
    "backup_s3_encryption_key",
)
_SENSITIVE_KEY_SET = frozenset(SENSITIVE_KEYS)

REDACTED = "[REDACTED]"

# Match `key=value`, `key: value`, `"key": "value"` up to a delimiter.
_KV_PATTERN = re.compile(
    r"(?i)\b(" + "|".join(re.escape(k) for k in SENSITIVE_KEYS) + r")"
    r"(\s*[=:]\s*)(\"?)([^\s,;\"'}]+)"
)
# Bearer tokens in free text.
_BEARER_PATTERN = re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._\-]+")


def redact(text: str) -> str:
    """Return ``text`` with sensitive values masked. Safe on non-string input."""
    if not isinstance(text, str):
        text = str(text)
    text = _BEARER_PATTERN.sub("Bearer " + REDACTED, text)
    text = _KV_PATTERN.sub(lambda m: f"{m.group(1)}{m.group(2)}{m.group(3)}{REDACTED}", text)
    return text


def redact_structure(value: Any) -> Any:
    """Recursively mask sensitive keys in dict/list payloads and scrub sensitive
    substrings inside string values. Used by the audit writer (old_value/new_value) and
    the incident recorder (context) so both redact identically."""
    if isinstance(value, dict):
        return {
            k: (REDACTED if str(k).lower() in _SENSITIVE_KEY_SET else redact_structure(v))
            for k, v in value.items()
        }
    if isinstance(value, list):
        return [redact_structure(v) for v in value]
    if isinstance(value, str):
        return redact(value)
    return value


class RedactionFilter(logging.Filter):
    """Scrub the rendered message of every log record."""

    def filter(self, record: logging.LogRecord) -> bool:  # noqa: A003
        try:
            record.msg = redact(record.getMessage())
            record.args = ()
        except Exception:  # never let logging break the request
            pass
        return True


def configure_logging() -> None:
    # stderr, PAS stdout : `app.maintenance.schedule` est un CLI dont les scripts shell
    # capturent la sortie standard (`MAX_COUNT="$($SCHEDULE get …)"`, `RUN_ID="$($SCHEDULE
    # wait …)"`). Une ligne de log sur stdout se retrouverait dans ces variables et ferait
    # exploser le calcul de rétention. La sortie applicative va sur stdout, la journalisation
    # sur stderr : les deux canaux restent lisibles dans `docker logs`.
    level = getattr(logging, settings.LOG_LEVEL.upper(), logging.INFO)
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
    handler.addFilter(RedactionFilter())

    root = logging.getLogger()
    root.handlers.clear()
    root.addHandler(handler)
    root.setLevel(level)

    # Tame noisy third-party loggers a little.
    logging.getLogger("uvicorn.access").setLevel(max(level, logging.INFO))


def get_logger(name: str) -> logging.Logger:
    return logging.getLogger(name)
