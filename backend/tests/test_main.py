"""Application factory: security headers, rate-limit rules, client IP, hourly sweep."""

from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from starlette.testclient import TestClient

from app import main
from app.core.db import SessionLocal
from app.main import _RATE_LIMIT_RULES, RateLimitMiddleware
from app.models import SsoAuthorizationCode, SsoRefreshToken
from app.services import sso as sso_service
from tests.conftest import REDIRECT, app_headers

# --- Cache-Control -----------------------------------------------------------------------


def test_no_response_is_cacheable(client):
    """RFC 6749 §5.1 for the token responses, and nothing served here is cachable anyway."""
    assert client.get("/api/health").headers["cache-control"] == "no-store"
    assert client.get("/api/v1/me").headers["cache-control"] == "no-store"  # even a 401


def test_hsts_is_sent_in_production_only(client, monkeypatch):
    """The Dokploy proxy does not send HSTS: the API must, but only in production."""
    from app.core.config import settings

    assert "strict-transport-security" not in client.get("/api/health").headers
    monkeypatch.setattr(settings, "APP_ENV", "production")
    assert client.get("/api/health").headers["strict-transport-security"] == "max-age=31536000"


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


# --- Rate limiter: per-IP refusals stay out of the global cap ----------------------------


@pytest.mark.parametrize("path", ["/api/ext/v1/directory/officers", "/api/v1/auth/google/token"])
def test_one_ip_over_its_cap_does_not_block_the_path_for_everyone(path, monkeypatch):
    """One machine hammering a path as hard as the global cap allows (2/s on officers): only
    its first ``per_ip`` calls reach the app, the rest are refused by its own cap — and do
    not count globally, so every other caller (a satellite's VPS) still gets through."""
    monkeypatch.setattr(main.time, "monotonic", lambda: 1000.0)
    rule = _RATE_LIMIT_RULES[path]
    limiter = RateLimitMiddleware(app=None)
    verdicts = [limiter._check(path, "198.51.100.1") for _ in range(rule.per_endpoint)]
    assert verdicts.count(None) == rule.per_ip
    assert limiter._check(path, "198.51.100.2") is None


def test_global_cap_still_holds_across_distinct_ips():
    """The anti-botnet net, on a path without an application secret: ``per_endpoint`` calls
    from as many IPs, each well under its own cap, fill the path — the next caller waits,
    whatever its IP."""
    path = "/api/v1/auth/google/token"
    rule = _RATE_LIMIT_RULES[path]
    limiter = RateLimitMiddleware(app=None)
    assert all(
        limiter._check(path, f"10.0.{i // 256}.{i % 256}") is None for i in range(rule.per_endpoint)
    )
    assert limiter._check(path, "198.51.100.1") is not None


def test_a_call_refused_by_the_global_cap_does_not_use_the_ip_quota():
    """The other way round: refused because the path is full, a call is not recorded under
    its IP either, so that IP keeps its whole quota once the path frees up."""
    limiter = RateLimitMiddleware(
        app=None, rules={"/p": main.RateLimitRule(per_ip=2, per_endpoint=3)}
    )
    for ip in ("10.0.0.1", "10.0.0.2", "10.0.0.3"):
        assert limiter._check("/p", ip) is None
    assert all(limiter._check("/p", "10.0.0.4") is not None for _ in range(5))
    assert ("10.0.0.4", "/p") not in limiter._hits
    assert len(limiter._hits[("", "/p")]) == 3


def test_the_longest_of_the_two_delays_is_returned(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(main.time, "monotonic", lambda: now[0])
    limiter = RateLimitMiddleware(
        app=None, rules={"/p": main.RateLimitRule(per_ip=2, per_endpoint=3)}
    )
    assert limiter._check("/p", "b") is None  # t=0: frees the global at t=60
    now[0] += 30
    assert limiter._check("/p", "a") is None and limiter._check("/p", "a") is None  # path full
    now[0] += 10
    assert limiter._check("/p", "a") == pytest.approx(50)  # its IP frees at t=90, after the path
    assert limiter._check("/p", "c") == pytest.approx(20)  # only the path is full


def test_the_per_ip_table_reset_keeps_the_global_and_application_counters(monkeypatch):
    """Past ``_MAX_TRACKED_KEYS`` (a source rotating its IP), the per-IP table starts over —
    never the global one, which keeps protecting the server, nor the per-application ones,
    or rotating IPs would hand a stolen secret its quota back."""
    monkeypatch.setattr(main, "_MAX_TRACKED_KEYS", 5)
    limiter = RateLimitMiddleware(
        app=None,
        rules={
            "/p": main.RateLimitRule(per_ip=5, per_endpoint=4),
            "/ext": main.RateLimitRule(per_ip=5, per_endpoint=9, per_app=1),
        },
    )
    assert limiter.check_application("/ext", "app-1") is None  # 2 keys: app + global
    for i in range(4):  # the 4th call finds 6 keys tracked: reset before it is counted
        assert limiter._check("/p", f"10.0.0.{i}") is None
    assert set(limiter._hits) == {
        ("", "/p"),
        ("", "/ext"),
        ("app:app-1", "/ext"),
        ("10.0.0.3", "/p"),
    }
    assert limiter._check("/p", "10.0.0.9") is not None  # the path is still full
    assert limiter.check_application("/ext", "app-1") is not None  # and so is the app


# --- Rate limiter: global and per-application caps after the application secret ----------


def test_ext_paths_count_their_global_after_the_application_secret():
    """Every /api/ext path carries ``per_app`` (= ``per_ip``: a satellite calls from one IP),
    which moves its global cap after the secret check; the others keep it in the middleware."""
    for path, rule in _RATE_LIMIT_RULES.items():
        if path.startswith("/api/ext/"):
            assert rule.per_app == rule.per_ip, path
        else:
            assert rule.per_app is None, path


def test_middleware_leaves_the_global_of_an_ext_path_untouched():
    path = "/api/ext/v1/sso/introspect"
    limiter = RateLimitMiddleware(app=None)
    assert limiter._check(path, "198.51.100.1") is None
    assert ("", path) not in limiter._hits


def test_application_check_ignores_paths_without_per_app():
    limiter = RateLimitMiddleware(app=None)
    assert limiter.check_application("/api/v1/auth/google/token", "app-1") is None
    assert limiter.check_application("/api/ext/v1/me", "app-1") is None
    assert not limiter._hits


_INTROSPECT = "/api/ext/v1/sso/introspect"


def _introspect_from(app_under_test, ip, headers):
    caller = TestClient(app_under_test, client=(ip, 50000))
    return caller.post(_INTROSPECT, json={"token": "x"}, headers=headers)


def test_bad_credentials_from_many_ips_never_fill_the_global(
    app, make_app, sso_secrets, monkeypatch
):
    """The botnet without a secret: each IP stays under its own cap, together they send far
    more than the global cap — all 401, none counted, and the satellite still gets through."""
    monkeypatch.setitem(
        _RATE_LIMIT_RULES, _INTROSPECT, main.RateLimitRule(per_ip=2, per_endpoint=3, per_app=3)
    )
    satellite_app, secret = make_app()
    bad = app_headers(satellite_app, "wrong-secret")
    statuses = [
        _introspect_from(app, f"203.0.113.{i}", bad).status_code for i in range(5) for _ in range(2)
    ]
    assert statuses == [401] * 10
    assert (
        _introspect_from(app, "198.51.100.7", app_headers(satellite_app, secret)).status_code == 200
    )


def test_per_application_cap_holds_across_ips_and_spares_other_apps(
    app, make_app, sso_secrets, monkeypatch
):
    """A leaked secret used from several IPs: its application is capped (same 429 as the
    middleware's, ``Retry-After`` included), other applications are not; a wrong secret
    still gets its 401, never a 429 it did not earn."""
    monkeypatch.setitem(
        _RATE_LIMIT_RULES, _INTROSPECT, main.RateLimitRule(per_ip=50, per_endpoint=50, per_app=2)
    )
    leaked, leaked_secret = make_app("cave")
    other, other_secret = make_app("docs")
    headers = app_headers(leaked, leaked_secret)
    assert _introspect_from(app, "203.0.113.1", headers).status_code == 200
    assert _introspect_from(app, "203.0.113.2", headers).status_code == 200

    resp = _introspect_from(app, "203.0.113.3", headers)
    assert resp.status_code == 429
    retry_after = int(resp.headers["Retry-After"])
    assert 1 <= retry_after <= 61
    assert resp.json() == {
        "error": {
            "code": "rate_limited",
            "message": "Trop de tentatives. Réessayez dans quelques instants.",
            "details": {"retry_after_seconds": retry_after},
        }
    }
    assert resp.headers["cache-control"] == "no-store"
    assert _introspect_from(app, "203.0.113.3", app_headers(other, other_secret)).status_code == 200
    assert _introspect_from(app, "203.0.113.4", app_headers(leaked, "wrong")).status_code == 401


def test_post_authentication_global_holds_across_applications(
    app, make_app, sso_secrets, monkeypatch
):
    monkeypatch.setitem(
        _RATE_LIMIT_RULES, _INTROSPECT, main.RateLimitRule(per_ip=50, per_endpoint=3, per_app=2)
    )
    apps = [make_app(code) for code in ("cave", "docs", "crm")]
    assert _introspect_from(app, "203.0.113.1", app_headers(*apps[0])).status_code == 200
    assert _introspect_from(app, "203.0.113.1", app_headers(*apps[0])).status_code == 200
    assert _introspect_from(app, "203.0.113.2", app_headers(*apps[1])).status_code == 200
    assert _introspect_from(app, "203.0.113.3", app_headers(*apps[2])).status_code == 429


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
