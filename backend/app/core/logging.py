"""Structured logging with redaction of tokens, secrets and authorization headers.

The cahier (§18.6, §21.6) forbids tokens/secrets/personal data from appearing in logs.
We install a logging filter that scrubs sensitive substrings from every emitted record.
"""

from __future__ import annotations

import logging
import re
import sys

from app.core.config import settings

# Keys / header names whose *values* must never be logged.
SENSITIVE_KEYS = (
    "authorization",
    "token",
    "id_token",
    "access_token",
    "refresh_token",
    "secret",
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
)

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
    level = getattr(logging, settings.LOG_LEVEL.upper(), logging.INFO)
    handler = logging.StreamHandler(sys.stdout)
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
