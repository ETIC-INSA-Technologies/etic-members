"""Application factory: security headers, rate-limit rules, client IP, hourly sweep."""

from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime, timedelta

import pytest

from app import main
from app.core.db import SessionLocal
from app.main import _RATE_LIMIT_RULES, RateLimitMiddleware
from app.models import SsoAuthorizationCode, SsoRefreshToken
from app.services import sso as sso_service
from tests.conftest import REDIRECT

# --- Cache-Control -----------------------------------------------------------------------


def test_no_response_is_cacheable(client):
    """RFC 6749 §5.1 for the token responses, and nothing served here is cachable anyway."""
    assert client.get("/health").headers["cache-control"] == "no-store"
    assert client.get("/api/v1/me").headers["cache-control"] == "no-store"  # even a 401


def test_hsts_is_sent_in_production_only(client, monkeypatch):
    """The Dokploy proxy does not send HSTS: the API must, but only in production."""
    from app.core.config import settings

    assert "strict-transport-security" not in client.get("/health").headers
    monkeypatch.setattr(settings, "APP_ENV", "production")
    assert client.get("/health").headers["strict-transport-security"] == "max-age=31536000"


def test_docs_are_still_served_with_no_store(client):
    """The header is added with ``setdefault``: it must not break the Swagger pages, which
    are the only responses with their own CSP exemption."""
    resp = client.get("/openapi.json")
    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "no-store"
    assert "Content-Security-Policy" not in resp.headers


# --- Rate-limit rules --------------------------------------------------------------------


@pytest.mark.parametrize(
    "path",
    ["/api/ext/v1/sso/introspect", "/api/v1/auth/sso/authorize", "/api/v1/auth/sso/session"],
)
def test_new_sensitive_paths_are_rate_limited_per_ip(path):
    """Each rule: exactly ``per_ip`` calls pass for one IP, the next one waits, and another
    IP is untouched. Checked on the decision logic directly — introspect allows 600/min,
    which would be a slow HTTP test for no extra coverage."""
    rule = _RATE_LIMIT_RULES[path]
    limiter = RateLimitMiddleware(app=None)
    assert all(limiter._check(path, "198.51.100.1") is None for _ in range(rule.per_ip))
    assert limiter._check(path, "198.51.100.1") is not None
    assert limiter._check(path, "198.51.100.2") is None


def test_introspect_rule_is_wide_enough_for_a_satellite():
    """One introspection per user request, cached 30-60 s at best: the cap bounds a burst,
    not normal traffic, so it is an order of magnitude above the token exchange."""
    assert _RATE_LIMIT_RULES["/api/ext/v1/sso/introspect"].per_ip >= 600
    assert (
        _RATE_LIMIT_RULES["/api/ext/v1/sso/introspect"].per_endpoint
        > _RATE_LIMIT_RULES["/api/ext/v1/sso/token"].per_endpoint
    )


def test_sso_authorize_burst_is_rate_limited(client):
    """The browser navigation endpoint is reachable anonymously (it bounces to /login)."""
    rule = _RATE_LIMIT_RULES["/api/v1/auth/sso/authorize"]
    params = {"app": "cave", "redirect_uri": REDIRECT, "state": "xyz"}
    statuses = [
        client.get("/api/v1/auth/sso/authorize", params=params, follow_redirects=False).status_code
        for _ in range(rule.per_ip + 1)
    ]
    assert 429 not in statuses[: rule.per_ip]
    assert statuses[rule.per_ip] == 429


def test_sso_session_burst_is_rate_limited(client):
    """Without a Bearer the endpoint still verifies a signature and hits the database."""
    rule = _RATE_LIMIT_RULES["/api/v1/auth/sso/session"]
    statuses = [client.post("/api/v1/auth/sso/session").status_code for _ in range(rule.per_ip + 1)]
    assert statuses[: rule.per_ip] == [401] * rule.per_ip
    assert statuses[rule.per_ip] == 429
    resp = client.post("/api/v1/auth/sso/session")
    assert resp.json()["error"]["code"] == "rate_limited"


# --- Client IP ----------------------------------------------------------------------------


def test_client_ip_is_the_asgi_client_never_a_self_parsed_xff():
    """The middleware trusts ``scope["client"]`` only: uvicorn's ProxyHeadersMiddleware
    rewrites it from X-Forwarded-For when — and only when — the connection comes from a
    proxy listed in FORWARDED_ALLOW_IPS. A client forging the header gets nothing."""
    scope = {
        "type": "http",
        "client": ("10.0.0.5", 43210),
        "headers": [(b"x-forwarded-for", b"203.0.113.7")],
    }
    assert RateLimitMiddleware._client_ip(scope) == "10.0.0.5"
    assert RateLimitMiddleware._client_ip({"type": "http", "headers": []}) == "unknown"


# --- Hourly sweep --------------------------------------------------------------------------


def test_sso_purge_runs_in_the_hourly_sweep(monkeypatch):
    """The per-request purges are gone from services/sso.py; the sweep is what runs them."""
    calls: list[str] = []

    def fake_purge(db) -> int:
        calls.append("purged")
        return 3

    monkeypatch.setattr(sso_service, "purge_stale", fake_purge)
    main._purge_sso_once()
    assert calls == ["purged"]


def test_a_failing_sweep_step_is_recorded_and_does_not_raise(monkeypatch):
    recorded: list[tuple[str, str]] = []

    def failing_step() -> None:
        raise RuntimeError("base injoignable")

    monkeypatch.setattr(
        main,
        "_record_sweep_failure",
        lambda source, message, detail: recorded.append((source, detail)),
    )
    asyncio.run(main._run_sweep_step(failing_step, source="sso", failure_message="Échec"))
    assert recorded == [("sso", "base injoignable")]


def _sso_rows() -> tuple[set[str], set[str]]:
    """``(code hashes, refresh-token hashes)`` still in the database."""
    session = SessionLocal()
    try:
        return (
            {row.code_hash for row in session.query(SsoAuthorizationCode).all()},
            {row.token_hash for row in session.query(SsoRefreshToken).all()},
        )
    finally:
        session.close()


def test_purge_sweep_deletes_stale_sso_rows_and_copes_with_empty_tables(make_member, make_app):
    """The sweep step itself, against the database: nothing to do is not an error, stale
    rows go, live ones stay, and running it again changes nothing."""
    main._purge_sso_once()  # empty tables

    app, _secret = make_app()
    member = make_member()
    now = datetime.now(UTC)
    session = SessionLocal()
    try:
        for hash_, expires_at in (("code-stale", now - timedelta(hours=2)), ("code-live", now)):
            session.add(
                SsoAuthorizationCode(
                    code_hash=hash_,
                    application_id=app.id,
                    member_id=member.id,
                    redirect_uri=REDIRECT,
                    token_version=1,
                    expires_at=expires_at + timedelta(seconds=60),
                )
            )
        for hash_, expires_at in (
            ("rt-dead", now - timedelta(days=1)),
            ("rt-live", now + timedelta(days=1)),
        ):
            session.add(
                SsoRefreshToken(
                    token_hash=hash_,
                    application_id=app.id,
                    member_id=member.id,
                    family_id=uuid.uuid4(),
                    token_version=1,
                    issued_at=now - timedelta(days=2),
                    expires_at=expires_at,
                )
            )
        session.commit()
    finally:
        session.close()
    assert _sso_rows() == ({"code-stale", "code-live"}, {"rt-dead", "rt-live"})

    main._purge_sso_once()
    assert _sso_rows() == ({"code-live"}, {"rt-live"})
    main._purge_sso_once()  # idempotent
    assert _sso_rows() == ({"code-live"}, {"rt-live"})
