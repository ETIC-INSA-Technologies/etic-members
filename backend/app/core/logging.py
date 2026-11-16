"""Structured logging with redaction of tokens, secrets and authorization headers.

The cahier (§18.6, §21.6) forbids tokens/secrets/personal data from appearing in logs.
We install a logging filter that scrubs sensitive substrings from every emitted record.
"""

from __future__ import annotations

import logging
import re
import sys
import uuid
from contextvars import ContextVar
from typing import Any

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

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

# Query string cited in a log line: from ``?`` to the first blank, quote or fragment. That is its
# shape in uvicorn's access line (``"GET /api/v1/members?search=alice HTTP/1.1"``) as in an
# exception message quoting a URL.
_QUERY_STRING_PATTERN = re.compile(r"\?([^\s\"'#<>]+)")


def _mask_query_params(match: re.Match[str]) -> str:
    """``?search=alice&limit=20`` → ``?search=[REDACTED]&limit=[REDACTED]``: the names stay
    (enough to diagnose), the values go."""
    params = []
    for param in match.group(1).split("&"):
        if not param:
            params.append(param)
        elif "=" in param:
            params.append(f"{param.split('=', 1)[0]}={REDACTED}")
        else:
            # A segment without ``=`` can be a value on its own (``?alice%40etic-insa.com``).
            params.append(REDACTED)
    return "?" + "&".join(params)


def _redact_secrets(text: str) -> str:
    text = _BEARER_PATTERN.sub("Bearer " + REDACTED, text)
    return _KV_PATTERN.sub(lambda m: f"{m.group(1)}{m.group(2)}{m.group(3)}{REDACTED}", text)


def redact(text: str) -> str:
    """Return a log line with sensitive values masked. Safe on non-string input.

    On top of the ``SENSITIVE_KEYS`` rules, masks the value of EVERY query-string parameter
    cited in the text — not a list of sensitive parameters: such a list goes stale as soon as a
    route adds its own (``search=<e-mail>`` of the members list or the directory, ``member_id=``
    of the rights read), whereas the parameter names suffice to diagnose. Log lines and
    incidents only: ``redact_structure`` (audit journal) keeps URLs whole — a redirect URI's
    query string is configuration, not personal data.
    """
    if not isinstance(text, str):
        text = str(text)
    text = _redact_secrets(text)
    if "?" in text:
        text = _QUERY_STRING_PATTERN.sub(_mask_query_params, text)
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
        return _redact_secrets(value)
    return value


# --- Request id (correlation) -------------------------------------------------------------

# Read on the way in, re-emitted on the way out. ``X-Request-ID`` is the reverse proxies'
# convention: a request can be followed from Traefik down to an incident row.
REQUEST_ID_HEADER = "X-Request-ID"

# ``default=None``, not a generated value: a line logged outside any request (startup, hourly
# sweep) must show as such, not carry an invented id that correlates nothing.
_request_id: ContextVar[str | None] = ContextVar("request_id", default=None)

# A client-supplied id ends up in every log line: restricted to a safe alphabet and a bounded
# length, so it cannot inject a line break or forge another line.
_REQUEST_ID_FORBIDDEN = re.compile(r"[^A-Za-z0-9._-]")
_REQUEST_ID_MAX_LENGTH = 64


def get_request_id() -> str | None:
    """Id of the current request, or ``None`` outside one."""
    return _request_id.get()


def _sanitize_request_id(raw: str | None) -> str:
    """The client's id cleaned up, or a fresh one when nothing usable is left."""
    cleaned = _REQUEST_ID_FORBIDDEN.sub("", raw or "")[:_REQUEST_ID_MAX_LENGTH]
    return cleaned or uuid.uuid4().hex


class RequestIdMiddleware:
    """Sets the request id for the duration of the request and returns it in the response.

    Pure ASGI on purpose: ``BaseHTTPMiddleware`` runs the downstream app in a separate anyio
    task, which would cut the ``ContextVar`` off from the layers that log.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request_id = _sanitize_request_id(Headers(scope=scope).get(REQUEST_ID_HEADER))
        token = _request_id.set(request_id)

        async def send_with_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)[REQUEST_ID_HEADER] = request_id
            await send(message)

        try:
            await self.app(scope, receive, send_with_id)
        finally:
            _request_id.reset(token)


class RedactionFilter(logging.Filter):
    """Scrub the rendered message of every log record, and stamp it with the request id."""

    def filter(self, record: logging.LogRecord) -> bool:  # noqa: A003
        record.request_id = get_request_id() or "-"
        try:
            record.msg = redact(record.getMessage())
            record.args = ()
            # The traceback is appended by the Formatter from ``exc_info``, after this filter:
            # rendered and redacted here (the Formatter reuses a set ``exc_text``), or an
            # exception message quoting a token or a URL would reach stderr whole.
            if record.exc_info and not record.exc_text:
                record.exc_text = logging.Formatter().formatException(record.exc_info)
            if record.exc_text:
                record.exc_text = redact(record.exc_text)
        except Exception:  # never let logging break the request
            pass
        return True


# Machine-to-machine traffic that satellites generate continuously (introspection on every
# user request, rights reads on every CRM card render, directory syncs) and the health
# probe: one uvicorn access line per call would bury everything else in `docker logs`.
# Only their SUCCESSES are dropped — a 4xx/5xx (bad secret, rate limit, crash) still
# prints — and the audit journal keeps its own bounded trace of who read what.
_QUIET_ACCESS_PREFIXES = ("/api/ext/v1/", "/api/v1/health")


class QuietSatelliteAccessFilter(logging.Filter):
    """Drop uvicorn access lines of successful satellite / health calls."""

    def filter(self, record: logging.LogRecord) -> bool:  # noqa: A003
        # uvicorn.access args: (client_addr, method, full_path, http_version, status_code).
        args = record.args
        if not isinstance(args, tuple) or len(args) != 5:
            return True
        path, status = args[2], args[4]
        if not isinstance(path, str) or not isinstance(status, int):
            return True
        return not (status < 400 and path.startswith(_QUIET_ACCESS_PREFIXES))


def configure_logging() -> None:
    # stderr, PAS stdout : `app.maintenance.schedule` est un CLI dont les scripts shell
    # capturent la sortie standard (`MAX_COUNT="$($SCHEDULE get …)"`, `RUN_ID="$($SCHEDULE
    # wait …)"`). Une ligne de log sur stdout se retrouverait dans ces variables et ferait
    # exploser le calcul de rétention. La sortie applicative va sur stdout, la journalisation
    # sur stderr : les deux canaux restent lisibles dans `docker logs`.
    level = getattr(logging, settings.LOG_LEVEL.upper(), logging.INFO)
    handler = logging.StreamHandler(sys.stderr)
    # ``[request_id]`` : ``-`` outside a request (see RedactionFilter).
    handler.setFormatter(
        logging.Formatter("%(asctime)s %(levelname)s %(name)s [%(request_id)s] %(message)s")
    )
    handler.addFilter(RedactionFilter())

    root = logging.getLogger()
    root.handlers.clear()
    root.addHandler(handler)
    root.setLevel(level)

    # uvicorn configures its loggers with their OWN handlers and ``propagate=False`` (access on
    # stdout, the rest on stderr), before importing this app. Left so, its lines — the access
    # line with its query string, the traceback of an exception relayed by the exception net
    # (core/errors.py) — would bypass the redaction and the request id. Sent to the root handler
    # instead: one format, one filter, stderr for every log line.
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        uvicorn_logger = logging.getLogger(name)
        uvicorn_logger.handlers.clear()
        uvicorn_logger.propagate = True

    # Tame noisy third-party loggers a little.
    access = logging.getLogger("uvicorn.access")
    access.setLevel(max(level, logging.INFO))
    if not any(isinstance(f, QuietSatelliteAccessFilter) for f in access.filters):
        access.addFilter(QuietSatelliteAccessFilter())


def get_logger(name: str) -> logging.Logger:
    return logging.getLogger(name)
