"""Server-side SSO authorization (``GET /api/v1/auth/sso/authorize``) and its cookie.

The endpoint is a browser navigation: no Bearer ever reaches it, the session comes from the
path-restricted SSO cookie set at login. What is tested: the full flow with the cookie
alone, the anonymous bounce to the SPA login (and its anti-loop marker), validation before
any redirect, the profile-completion hold, and that the cookie buys nothing anywhere else.

The client talks ``https://`` on purpose: the cookie is ``Secure`` and httpx's jar would
neither store nor send it over plain http.
"""

from __future__ import annotations

import time
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient

from app.api.v1 import auth as auth_api
from app.auth.google import GoogleIdentity
from app.auth.sso_cookie import COOKIE_NAME
from app.core.config import settings
from app.core.db import SessionLocal
from app.models import Member
from tests.conftest import REDIRECT, app_headers, auth_headers

ADMIN_URL = "https://admin.test"
API_URL = "https://auth.test"
AUTHORIZE = "/api/v1/auth/sso/authorize"


@pytest.fixture(autouse=True)
def _settings(monkeypatch):
    monkeypatch.setattr(settings, "INTERNAL_JWT_SECRET", "unit-test-internal-secret")
    monkeypatch.setattr(settings, "SESSION_SECRET", "unit-test-session-secret")
    monkeypatch.setattr(settings, "ADMIN_FRONTEND_URL", ADMIN_URL)
    monkeypatch.setattr(settings, "API_PUBLIC_URL", API_URL)


@pytest.fixture()
def https(app):
    return TestClient(app, base_url="https://testserver")


def establish_cookie(https, member, **claims):
    """Mock-mode login: the SPA holds a Bearer and asks the API to set the SSO cookie."""
    resp = https.post(
        "/api/v1/auth/sso/session", headers=auth_headers(member.google_sub, member.email, **claims)
    )
    assert resp.status_code == 204, resp.text
    assert https.cookies.get(COOKIE_NAME)
    return resp


def authorize(https, **params):
    query = {"app": "cave", "redirect_uri": REDIRECT, "state": "xyz", **params}
    return https.get(AUTHORIZE, params=query, follow_redirects=False)


# --- Happy path -------------------------------------------------------------------------


def test_cookie_alone_gets_a_code_that_exchanges_normally(https, make_member, make_app):
    app, secret = make_app()
    member = make_member()
    establish_cookie(https, member)

    resp = authorize(https)
    assert resp.status_code == 302, resp.text
    location = resp.headers["location"]
    assert location.startswith(REDIRECT + "?")
    query = parse_qs(urlsplit(location).query)
    assert query["state"] == ["xyz"]
    code = query["code"][0]

    # No Authorization header was ever sent; the code is a normal one.
    exchanged = https.post(
        "/api/ext/v1/sso/token",
        json={"code": code, "redirect_uri": REDIRECT},
        headers=app_headers(app, secret),
    )
    assert exchanged.status_code == 200
    assert exchanged.json()["member"]["id"] == str(member.id)


def test_state_is_optional(https, make_member, make_app):
    make_app()
    establish_cookie(https, make_member())
    resp = https.get(
        AUTHORIZE, params={"app": "cave", "redirect_uri": REDIRECT}, follow_redirects=False
    )
    assert resp.status_code == 302
    assert "state=" not in resp.headers["location"]


# --- Anonymous: bounce to the SPA login, once ---------------------------------------------


def test_anonymous_is_sent_to_login_with_an_exact_resume_url(https, make_app):
    make_app()
    resp = authorize(https)
    assert resp.status_code == 302
    location = urlsplit(resp.headers["location"])
    assert f"{location.scheme}://{location.netloc}{location.path}" == f"{ADMIN_URL}/login"
    (resume,) = parse_qs(location.query)["resume"]
    # The resume URL is THIS endpoint, absolute, public host, same parameters + marker.
    parts = urlsplit(resume)
    assert f"{parts.scheme}://{parts.netloc}{parts.path}" == f"{API_URL}{AUTHORIZE}"
    assert parse_qs(parts.query) == {
        "app": ["cave"],
        "redirect_uri": [REDIRECT],
        "state": ["xyz"],
        "_sso_attempt": ["1"],
    }


def test_second_pass_without_cookie_is_an_error_not_a_loop(https, make_app):
    make_app()
    resp = authorize(https, _sso_attempt="1")
    assert resp.status_code == 400
    assert "location" not in resp.headers
    assert resp.json()["error"]["code"] == "sso_cookie_unavailable"


def test_marker_does_not_matter_once_the_cookie_is_there(https, make_member, make_app):
    make_app()
    establish_cookie(https, make_member())
    resp = authorize(https, _sso_attempt="1")
    assert resp.status_code == 302 and resp.headers["location"].startswith(REDIRECT)


# --- Validation before any redirect -------------------------------------------------------


@pytest.mark.parametrize(
    "redirect_uri",
    ["https://evil.example.com/cb", REDIRECT + "/", REDIRECT + "?x=1"],
)
def test_non_whitelisted_redirect_uri_is_400_never_a_redirect(
    https, make_member, make_app, redirect_uri
):
    make_app()
    # Anonymous AND logged in: neither is redirected anywhere.
    resp = authorize(https, redirect_uri=redirect_uri)
    assert resp.status_code == 400 and "location" not in resp.headers
    assert resp.json()["error"]["code"] == "invalid_redirect_uri"
    establish_cookie(https, make_member())
    resp = authorize(https, redirect_uri=redirect_uri)
    assert resp.status_code == 400 and "location" not in resp.headers


def test_unknown_app_is_404_and_sso_disabled_is_403(https, make_member, make_app):
    make_app("nosso", sso_enabled=False)
    establish_cookie(https, make_member())
    assert authorize(https, app="nope").status_code == 404
    assert authorize(https, app="nosso").status_code == 403


def test_missing_parameters_are_422(https, make_app):
    make_app()
    assert https.get(AUTHORIZE, follow_redirects=False).status_code == 422


# --- Session state --------------------------------------------------------------------


def test_disabled_member_is_403(https, make_member, make_app):
    make_app()
    member = make_member()
    establish_cookie(https, member)
    session = SessionLocal()
    try:
        session.get(Member, member.id).status = "disabled"
        session.commit()
    finally:
        session.close()
    resp = authorize(https)
    assert resp.status_code == 403 and "location" not in resp.headers


def test_revoked_session_is_anonymous(https, make_member, make_app):
    """A session token whose ``token_version`` no longer matches (logout elsewhere) is not a
    session: the browser is sent to login, not served a code."""
    from app.auth.session import mint_session_token

    make_app()
    member = make_member()
    identity = GoogleIdentity(
        sub=member.google_sub,
        email=member.email,
        email_verified=True,
        first_name="Test",
        last_name="Member",
        picture=None,
    )
    token, _ttl = mint_session_token(identity, settings, token_version=1)
    https.cookies.set(COOKIE_NAME, token)
    assert authorize(https).status_code == 302  # sanity: valid now

    session = SessionLocal()
    try:
        session.get(Member, member.id).token_version = 2
        session.commit()
    finally:
        session.close()
    resp = authorize(https)
    assert resp.status_code == 302
    assert resp.headers["location"].startswith(f"{ADMIN_URL}/login?")


def test_garbage_cookie_is_anonymous(https, make_app):
    make_app()
    https.cookies.set(COOKIE_NAME, "not-a-token")
    resp = authorize(https)
    assert resp.status_code == 302 and resp.headers["location"].startswith(f"{ADMIN_URL}/login?")


# --- The cookie buys nothing elsewhere --------------------------------------------------


def test_cookie_is_not_accepted_by_any_other_route(https, make_member):
    member = make_member()
    establish_cookie(https, member)
    # Force the cookie onto a path the browser would never send it to.
    token = https.cookies.get(COOKIE_NAME)
    resp = https.get("/api/v1/me", cookies={COOKIE_NAME: token})
    assert resp.status_code == 401
    resp = https.post("/api/v1/auth/logout", cookies={COOKIE_NAME: token})
    assert resp.status_code == 401
    # The legacy POST /sso/authorize is Bearer-only too, cookie or not.
    resp = https.post(
        "/api/v1/auth/sso/authorize", json={"app_code": "cave", "redirect_uri": REDIRECT}
    )
    assert resp.status_code == 401


def test_cookie_attributes_are_locked_down(https, make_member):
    member = make_member()
    resp = establish_cookie(https, member, exp=int(time.time()) + 600)
    header = resp.headers["set-cookie"].lower()
    assert header.startswith(f"{COOKIE_NAME}=")
    assert "httponly" in header and "secure" in header and "samesite=lax" in header
    assert "path=/api/v1/auth/sso" in header
    assert "domain=" not in header  # host cookie
    max_age = int(header.split("max-age=")[1].split(";")[0])
    assert 590 <= max_age <= 600  # the token's own remaining lifetime


def test_session_endpoint_requires_a_bearer(https):
    assert https.post("/api/v1/auth/sso/session").status_code == 401


def test_logout_clears_the_cookie(https, make_member, make_app):
    make_app()
    member = make_member()
    establish_cookie(https, member)
    resp = https.post("/api/v1/auth/logout", headers=auth_headers(member.google_sub, member.email))
    assert resp.status_code == 204
    header = resp.headers["set-cookie"].lower()
    assert header.startswith(f"{COOKIE_NAME}=") and "max-age=0" in header
    assert "path=/api/v1/auth/sso" in header
    assert not https.cookies.get(COOKIE_NAME)
    assert authorize(https).headers["location"].startswith(f"{ADMIN_URL}/login?")


# --- Google login sets the cookie -----------------------------------------------------------


class _FakeGoogleResponse:
    status_code = 200

    @staticmethod
    def json() -> dict:
        return {"id_token": "google-id-token-we-never-hand-back"}


def test_google_login_sets_the_cookie_with_the_session_token(https, monkeypatch, make_app):
    make_app()
    identity = GoogleIdentity(
        sub="google-sub-1",
        email="jean@etic-insa.com",
        email_verified=True,
        first_name="Jean",
        last_name="Dupont",
        picture=None,
    )
    monkeypatch.setattr(settings, "AUTH_MODE", "google")
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_SECRET", "test-client-secret")
    monkeypatch.setattr(auth_api.httpx, "post", lambda *a, **kw: _FakeGoogleResponse())
    monkeypatch.setattr(auth_api, "verify_google_id_token", lambda token, settings: identity)

    resp = https.post(
        "/api/v1/auth/google/token",
        json={
            "code": "auth-code",
            "code_verifier": "pkce-verifier",
            "redirect_uri": "https://admin.etic-insa.com/auth/callback",
            "remember_me": True,
        },
    )
    assert resp.status_code == 200
    assert https.cookies.get(COOKIE_NAME) == resp.json()["access_token"]
    header = resp.headers["set-cookie"].lower()
    assert f"max-age={settings.SESSION_REMEMBER_ME_TTL_SECONDS}" in header
    assert "httponly" in header and "path=/api/v1/auth/sso" in header


# --- Profile completion hold ----------------------------------------------------------------


def test_incomplete_profile_is_sent_to_the_spa_profile_first(
    https, make_member, make_app, grant_permission
):
    make_app()
    grant_permission("membres", "eticmembers.profile.read")
    grant_permission("membres", "eticmembers.profile.update")
    member = make_member(groups=["membres"])  # no phone/gender/birth date: incomplete
    establish_cookie(https, member)

    resp = authorize(https)
    assert resp.status_code == 302
    location = urlsplit(resp.headers["location"])
    assert f"{location.scheme}://{location.netloc}{location.path}" == f"{ADMIN_URL}/profile"
    (resume,) = parse_qs(location.query)["resume"]
    parts = urlsplit(resume)
    assert f"{parts.scheme}://{parts.netloc}{parts.path}" == f"{API_URL}{AUTHORIZE}"
    assert parse_qs(parts.query)["_profile_prompted"] == ["1"]

    # Coming back with the marker (saved or ignored): the code is issued.
    resp = https.get(resume.replace(API_URL, ""), follow_redirects=False)
    assert resp.status_code == 302 and resp.headers["location"].startswith(REDIRECT + "?")


def test_profile_hold_needs_read_and_update_rights(https, make_member, make_app, grant_permission):
    """Without profile.read (or without any way to save), the SPA never prompts — nor do we."""
    make_app()
    grant_permission("lecteurs", "eticmembers.profile.read")
    establish_cookie(https, make_member(groups=["lecteurs"]))
    assert authorize(https).headers["location"].startswith(REDIRECT + "?")


def test_complete_profile_is_not_held(https, make_member, make_app, grant_permission):
    from datetime import date

    make_app()
    grant_permission("membres", "eticmembers.profile.read")
    grant_permission("membres", "eticmembers.profile.update")
    member = make_member(groups=["membres"], gender="male")
    session = SessionLocal()
    try:
        row = session.get(Member, member.id)
        row.phone = "+33600000000"
        row.birth_date = date(2000, 1, 1)
        session.commit()
    finally:
        session.close()
    establish_cookie(https, member)
    assert authorize(https).headers["location"].startswith(REDIRECT + "?")


# --- Startup guard ----------------------------------------------------------------------------


def test_wildcard_cors_origin_is_refused_at_startup():
    """The SPA sends its login/logout with credentials: a ``*`` origin would break them in
    browsers, and would be a silent misconfiguration — so it is a loud one."""
    from app.core.config import Settings, StartupConfigurationError, check_startup_configuration

    cfg = Settings(
        APP_ENV="test",
        SESSION_SECRET="x" * 40,
        INTERNAL_JWT_SECRET="y" * 40,
        ALLOWED_ORIGINS="https://admin.etic-insa.com, *",
    )
    with pytest.raises(StartupConfigurationError, match="ALLOWED_ORIGINS"):
        check_startup_configuration(cfg)
