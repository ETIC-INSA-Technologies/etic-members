"""Error envelope, exception net, request id and log redaction (core/errors.py, core/logging.py)."""

from __future__ import annotations

import logging
import uuid

import pytest
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.testclient import TestClient

from app.core.db import SessionLocal
from app.models import ServerEvent

ORIGIN = "https://admin.example.org"


@pytest.fixture(scope="module")
def cors_app():
    """An app whose CORS allows ``ORIGIN`` (the suite runs with no allowed origin), with a
    route that crashes and one that raises a 503."""
    from app.core.config import settings
    from app.main import create_app

    saved = settings.ALLOWED_ORIGINS
    settings.ALLOWED_ORIGINS = ORIGIN
    try:
        app = create_app()
    finally:
        settings.ALLOWED_ORIGINS = saved

    @app.get("/api/v1/_crash_test")
    def _crash():
        raise RuntimeError("kaboom token=leak123")

    @app.get("/api/v1/_unavailable_test")
    def _unavailable():
        raise StarletteHTTPException(503, "pool exhausted at 10.0.0.3:5432")

    return app


def _incidents(path: str) -> list[ServerEvent]:
    with SessionLocal() as db:
        return db.query(ServerEvent).filter_by(source="exception", path=path).all()


# --- Exception net --------------------------------------------------------------------------


def test_a_crash_is_an_enveloped_500_with_cors_security_headers_and_one_incident(cors_app):
    """The 500 used to be produced by Starlette's ServerErrorMiddleware, outside every
    middleware: no CORS header, so the admin saw an opaque network error."""
    path = "/api/v1/_crash_test"
    before = len(_incidents(path))
    client = TestClient(cors_app, raise_server_exceptions=False)

    resp = client.get(path, headers={"Origin": ORIGIN, "X-Request-ID": "crash-1"})

    assert resp.status_code == 500
    assert resp.json() == {
        "error": {"code": "internal_error", "message": "Erreur interne du serveur.", "details": {}}
    }
    assert resp.headers["access-control-allow-origin"] == ORIGIN
    assert resp.headers["x-content-type-options"] == "nosniff"
    assert resp.headers["cache-control"] == "no-store"
    assert "content-security-policy" in resp.headers
    assert resp.headers["x-request-id"] == "crash-1"

    incidents = _incidents(path)
    assert len(incidents) == before + 1  # exactly one: the handler saw the net's marker
    incident = max(incidents, key=lambda e: e.created_at)
    assert incident.level == "critical"
    assert incident.status_code == 500
    assert "RuntimeError" in incident.detail  # the trace is kept
    assert "leak123" not in incident.message + incident.detail
    assert incident.context == {"request_id": "crash-1"}


def test_the_crash_is_still_relayed_to_the_server(cors_app):
    """After answering, the net re-raises: the server (and TestClient) still see it."""
    with pytest.raises(RuntimeError, match="kaboom"):
        TestClient(cors_app).get("/api/v1/_crash_test")


# --- HTTPException handler ------------------------------------------------------------------


def test_a_405_keeps_its_allow_header(client):
    resp = client.delete("/api/health")
    assert resp.status_code == 405
    assert resp.json()["error"]["code"] == "method_not_allowed"
    assert resp.headers["allow"] == "GET"


def test_a_5xx_http_exception_does_not_leak_its_detail(cors_app):
    resp = TestClient(cors_app).get("/api/v1/_unavailable_test")
    assert resp.status_code == 503
    assert resp.json()["error"]["message"] == "Erreur interne du serveur."
    assert "10.0.0.3" not in resp.text


def test_details_is_always_present(client):
    resp = client.get("/api/v1/_no_such_route")
    assert resp.status_code == 404
    assert resp.json()["error"]["details"] == {}


# --- Request id -----------------------------------------------------------------------------


def test_request_id_is_echoed_sanitized_or_generated(client):
    echoed = client.get("/api/health", headers={"X-Request-ID": "abc-123"})
    assert echoed.headers["x-request-id"] == "abc-123"
    # A line break or a quote could forge a log line: only [A-Za-z0-9._-] survive, 64 max.
    forged = client.get("/api/health", headers={"X-Request-ID": 'a"b\tc' + "x" * 100})
    assert forged.headers["x-request-id"] == "abc" + "x" * 61
    generated = client.get("/api/health").headers["x-request-id"]
    assert uuid.UUID(generated)


def test_request_id_is_readable_by_the_admin(cors_app):
    resp = TestClient(cors_app).get("/api/health", headers={"Origin": ORIGIN})
    assert "x-request-id" in resp.headers["access-control-expose-headers"].lower()


def test_every_log_line_carries_the_request_id():
    from app.core.logging import RedactionFilter, _request_id

    def record() -> logging.LogRecord:
        return logging.LogRecord("app", logging.INFO, __file__, 0, "hello", (), None)

    outside = record()
    RedactionFilter().filter(outside)
    assert outside.request_id == "-"

    token = _request_id.set("req-42")
    try:
        inside = record()
        RedactionFilter().filter(inside)
    finally:
        _request_id.reset(token)
    assert inside.request_id == "req-42"


def test_tracebacks_are_redacted_too():
    from app.core.logging import RedactionFilter

    try:
        raise RuntimeError("kaboom token=leak123 /api?search=alice")
    except RuntimeError:
        import sys

        record = logging.LogRecord("app", logging.ERROR, __file__, 0, "crash", (), sys.exc_info())
    RedactionFilter().filter(record)
    rendered = logging.Formatter().format(record)
    assert "RuntimeError" in rendered
    assert "leak123" not in rendered
    assert "alice" not in rendered


def test_uvicorn_lines_go_through_the_redacting_handler():
    """uvicorn gives its loggers their own handlers: they would bypass redaction."""
    from app.core.logging import configure_logging

    access = logging.getLogger("uvicorn.access")
    access.addHandler(logging.NullHandler())
    access.propagate = False
    configure_logging()
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        assert logging.getLogger(name).handlers == []
        assert logging.getLogger(name).propagate


# --- Query-string redaction ----------------------------------------------------------------


def test_redact_masks_every_query_string_value():
    from app.core.logging import redact

    line = '1.2.3.4:5 - "GET /api/v1/members?search=alice&limit=20&flag HTTP/1.1" 200'
    assert redact(line) == (
        '1.2.3.4:5 - "GET /api/v1/members'
        '?search=[REDACTED]&limit=[REDACTED]&[REDACTED] HTTP/1.1" 200'
    )
    # Prose with a question mark is left alone.
    assert redact("Pourquoi ? Parce que.") == "Pourquoi ? Parce que."


def test_redact_structure_keeps_urls_whole():
    """The audit journal keeps its exact SENSITIVE_KEYS behaviour: a redirect URI's query
    string is configuration, not a value to mask."""
    from app.core.logging import REDACTED, redact_structure

    uri = "https://app.example.org/callback?tenant=etic"
    assert redact_structure({"redirect_uri": uri}) == {"redirect_uri": uri}
    assert redact_structure({"note": "token=leak"}) == {"note": f"token={REDACTED}"}
