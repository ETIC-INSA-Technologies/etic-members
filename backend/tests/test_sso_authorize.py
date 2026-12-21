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

from app.api.v1 import auth as auth_api
from app.auth.google import GoogleIdentity
from app.auth.sso_cookie import COOKIE_NAME, account_cookie_name
from app.core.config import (
    PLACEHOLDER_SECRETS,
    Settings,
    StartupConfigurationError,
    check_startup_configuration,
    settings,
)
from app.core.db import SessionLocal
from app.models import Member
from app.services import members as members_service
from tests.conftest import REDIRECT, app_headers, auth_headers, establish_cookie, pkce_pair

ADMIN_URL = "https://admin.test"
API_URL = "https://auth.test"
AUTHORIZE = "/api/v1/auth/sso/authorize"
STATE = "state-0123456789abcdef"  # the 16-character minimum, and then some


@pytest.fixture(autouse=True)
def _settings(monkeypatch, sso_secrets):
    monkeypatch.setattr(settings, "ADMIN_FRONTEND_URL", ADMIN_URL)
    monkeypatch.setattr(settings, "API_PUBLIC_URL", API_URL)


def authorize(https, **params):
    query = {"app": "cave", "redirect_uri": REDIRECT, "state": STATE, **params}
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
    assert query["state"] == [STATE]
    code = query["code"][0]

    # No Authorization header was ever sent; the code is a normal one.
    exchanged = https.post(
        "/api/ext/v1/sso/token",
        json={"code": code, "redirect_uri": REDIRECT},
        headers=app_headers(app, secret),
    )
    assert exchanged.status_code == 200
    assert exchanged.json()["member"]["id"] == str(member.id)


def test_state_is_mandatory_and_not_trivial(https, make_member, make_app):
    """``state`` is the satellite's CSRF binding of its callback: an absent or short one is a
    422 on this page, never a code."""
    make_app()
    establish_cookie(https, make_member())
    resp = https.get(
        AUTHORIZE, params={"app": "cave", "redirect_uri": REDIRECT}, follow_redirects=False
    )
    assert resp.status_code == 422 and "location" not in resp.headers
    resp = authorize(https, state="xyz")
    assert resp.status_code == 422 and "location" not in resp.headers
    resp = authorize(https, state="x" * 16)
    assert resp.status_code == 302 and resp.headers["location"].startswith(REDIRECT + "?")


# --- PKCE (optional, S256 only) -----------------------------------------------------------


def test_pkce_challenge_is_bound_to_the_code(https, make_member, make_app):
    app, secret = make_app()
    establish_cookie(https, make_member())
    verifier, challenge = pkce_pair()
    resp = authorize(https, code_challenge=challenge, code_challenge_method="S256")
    assert resp.status_code == 302, resp.text
    code = parse_qs(urlsplit(resp.headers["location"]).query)["code"][0]

    resp = https.post(
        "/api/ext/v1/sso/token",
        json={"code": code, "redirect_uri": REDIRECT, "code_verifier": verifier},
        headers=app_headers(app, secret),
    )
    assert resp.status_code == 200, resp.text


@pytest.mark.parametrize(
    "params",
    [
        pytest.param({"code_challenge_method": "plain"}, id="plain-refused"),
        pytest.param({"code_challenge_method": "s256"}, id="case-sensitive"),
        pytest.param({}, id="method-omitted-means-plain"),
    ],
)
def test_pkce_accepts_s256_only(https, make_member, make_app, params):
    make_app()
    establish_cookie(https, make_member())
    _verifier, challenge = pkce_pair()
    resp = authorize(https, code_challenge=challenge, **params)
    assert resp.status_code == 400 and "location" not in resp.headers
    assert resp.json()["error"]["code"] == "invalid_request"


def test_pkce_method_without_challenge_is_refused(https, make_member, make_app):
    make_app()
    establish_cookie(https, make_member())
    resp = authorize(https, code_challenge_method="S256")
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_request"


@pytest.mark.parametrize("challenge", ["x" * 42, "x" * 129, "a" * 43 + "!"])
def test_pkce_challenge_shape_is_validated(https, make_member, make_app, challenge):
    make_app()
    establish_cookie(https, make_member())
    resp = authorize(https, code_challenge=challenge, code_challenge_method="S256")
    assert resp.status_code == 422


def test_pkce_parameters_survive_the_login_round_trip(https, make_app):
    """The anonymous bounce must carry the challenge in the resume URL, or the code issued
    on the way back would not be bound to it."""
    make_app()
    _verifier, challenge = pkce_pair()
    resp = authorize(https, code_challenge=challenge, code_challenge_method="S256")
    assert resp.status_code == 302
    (resume,) = parse_qs(urlsplit(resp.headers["location"]).query)["resume"]
    query = parse_qs(urlsplit(resume).query)
    assert query["code_challenge"] == [challenge]
    assert query["code_challenge_method"] == ["S256"]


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
        "state": [STATE],
        "_sso_attempt": ["1"],
    }


def test_second_pass_without_cookie_lands_on_the_spa_error_not_a_loop(https, make_app):
    """Cookies blocked: the browser is sent to the SPA login with an error code it can
    explain — a page, not a raw JSON body — and without a ``resume`` (no third pass)."""
    make_app()
    resp = authorize(https, _sso_attempt="1")
    assert resp.status_code == 302
    location = urlsplit(resp.headers["location"])
    assert f"{location.scheme}://{location.netloc}{location.path}" == f"{ADMIN_URL}/login"
    assert parse_qs(location.query) == {"error": ["sso_cookie_unavailable"]}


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
        # Through the real path, which also revokes the session (``token_version``): the
        # contract's 403 still wins over the 401 the admin API answers then.
        members_service.set_status(session, session.get(Member, member.id), "disabled")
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
    name = account_cookie_name(member.google_sub)
    token = https.cookies.get(name)
    for cookies in ({name: token}, {COOKIE_NAME: token}):
        resp = https.get("/api/v1/me", cookies=cookies)
        assert resp.status_code == 401
        resp = https.post("/api/v1/auth/logout", cookies=cookies)
        assert resp.status_code == 401
    # The legacy POST /sso/authorize is gone: the path only answers navigations.
    resp = https.post(AUTHORIZE, json={"app_code": "cave", "redirect_uri": REDIRECT})
    assert resp.status_code == 405


def test_cookie_attributes_are_locked_down(https, make_member):
    member = make_member()
    resp = establish_cookie(https, member, exp=int(time.time()) + 600)
    header = resp.headers["set-cookie"].lower()
    assert header.startswith(f"{account_cookie_name(member.google_sub)}=")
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
    headers = [h.lower() for h in resp.headers.get_list("set-cookie")]
    # The account's own cookie, and the single cookie of earlier versions.
    assert [h.split("=")[0] for h in headers] == [
        account_cookie_name(member.google_sub),
        COOKIE_NAME,
    ]
    assert all("max-age=0" in h and "path=/api/v1/auth/sso" in h for h in headers)
    assert not https.cookies
    assert authorize(https).headers["location"].startswith(f"{ADMIN_URL}/login?")


def test_logout_of_a_disabled_member_still_clears_the_cookie(https, make_member, make_app):
    """Disabling revoked the session: logout has nothing left to revoke (no bump, which a
    revoked token must not be able to trigger), but the SSO cookie must not outlive it."""
    make_app()
    member = make_member()
    establish_cookie(https, member)
    session = SessionLocal()
    try:
        members_service.set_status(session, session.get(Member, member.id), "disabled")
        session.commit()
        version = session.get(Member, member.id).token_version
    finally:
        session.close()
    resp = https.post("/api/v1/auth/logout", headers=auth_headers(member.google_sub, member.email))
    assert resp.status_code == 204, resp.text
    assert "max-age=0" in resp.headers["set-cookie"].lower()
    assert not https.cookies
    session = SessionLocal()
    try:
        assert session.get(Member, member.id).token_version == version
    finally:
        session.close()


def test_logout_with_a_forged_token_is_refused(https):
    resp = https.post("/api/v1/auth/logout", headers={"Authorization": "Bearer pas-un-jeton"})
    assert resp.status_code == 401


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
    assert https.cookies.get(account_cookie_name(identity.sub)) == resp.json()["access_token"]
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


# --- Several accounts in one browser ----------------------------------------------------------


ACCOUNTS = "/api/v1/auth/sso/accounts"


def _member_of_code(https, resp, app, secret) -> str:
    """The member the code in ``resp``'s redirect was issued for."""
    assert resp.status_code == 302 and resp.headers["location"].startswith(REDIRECT + "?")
    code = parse_qs(urlsplit(resp.headers["location"]).query)["code"][0]
    exchanged = https.post(
        "/api/ext/v1/sso/token",
        json={"code": code, "redirect_uri": REDIRECT},
        headers=app_headers(app, secret),
    )
    assert exchanged.status_code == 200, exchanged.text
    return exchanged.json()["member"]["id"]


def _chooser_resume(resp) -> str:
    """The resume URL of a redirect to the SPA's account chooser."""
    assert resp.status_code == 302
    location = urlsplit(resp.headers["location"])
    assert f"{location.scheme}://{location.netloc}{location.path}" == f"{ADMIN_URL}/login"
    query = parse_qs(location.query)
    assert query["choose_account"] == ["1"]
    return query["resume"][0]


def test_two_accounts_are_asked_for_then_the_chosen_one_is_used(https, make_member, make_app):
    """The point of the feature: one browser, one account per application. Never a silent
    pick between two identities, and choosing one leaves the other connected."""
    app, secret = make_app()
    person, role = make_member(), make_member()
    establish_cookie(https, person)
    establish_cookie(https, role)

    resume = _chooser_resume(authorize(https))
    assert "account" not in parse_qs(urlsplit(resume).query)
    for member in (role, person):
        resp = https.get(
            f"{resume.replace(API_URL, '')}&account={member.id}", follow_redirects=False
        )
        assert _member_of_code(https, resp, app, secret) == str(member.id)


def test_only_the_account_used_counts_as_a_login(https, make_member, make_app):
    make_app()
    used, other = make_member(), make_member()
    establish_cookie(https, used)
    establish_cookie(https, other)
    session = SessionLocal()
    try:
        for member in (used, other):
            session.get(Member, member.id).last_login_at = None
        session.commit()
        authorize(https, account=str(used.id))
        session.expire_all()
        assert session.get(Member, used.id).last_login_at is not None
        assert session.get(Member, other.id).last_login_at is None
    finally:
        session.close()


def test_prompt_select_account_asks_even_with_one_account(https, make_member, make_app):
    make_app()
    establish_cookie(https, make_member())
    resume = _chooser_resume(authorize(https, prompt="select_account"))
    assert "prompt" not in parse_qs(urlsplit(resume).query)


def test_prompt_select_account_without_session_is_a_plain_login(https, make_app):
    make_app()
    resp = authorize(https, prompt="select_account")
    assert set(parse_qs(urlsplit(resp.headers["location"]).query)) == {"resume"}


def test_unknown_prompt_is_refused(https, make_app):
    make_app()
    assert authorize(https, prompt="none").status_code == 422


def test_account_grants_nothing_without_its_cookie(https, make_member, make_app):
    """``account`` only selects among the sessions proven by cookie."""
    make_app()
    connected, stranger = make_member(), make_member()
    resp = authorize(https, account=str(stranger.id))
    assert resp.headers["location"].startswith(f"{ADMIN_URL}/login?resume=")
    establish_cookie(https, connected)
    # Not a "cookies blocked" error either, marker or not: a session is there, just not this one.
    _chooser_resume(authorize(https, account=str(stranger.id), _sso_attempt="1"))


def test_disabled_account_does_not_block_the_other(https, make_member, make_app):
    app, secret = make_app()
    disabled, active = make_member(), make_member()
    establish_cookie(https, disabled)
    session = SessionLocal()
    try:
        members_service.set_status(session, session.get(Member, disabled.id), "disabled")
        session.commit()
    finally:
        session.close()
    # Alone, it can still be left for another account.
    resp = authorize(https, prompt="select_account")
    assert resp.status_code == 302
    establish_cookie(https, active)
    assert _member_of_code(https, authorize(https), app, secret) == str(active.id)


def test_logout_leaves_the_other_account_connected(https, make_member, make_app):
    app, secret = make_app()
    leaving, staying = make_member(), make_member()
    establish_cookie(https, leaving)
    establish_cookie(https, staying)
    resp = https.post(
        "/api/v1/auth/logout", headers=auth_headers(leaving.google_sub, leaving.email)
    )
    assert resp.status_code == 204
    assert _member_of_code(https, authorize(https), app, secret) == str(staying.id)


def test_profile_hold_is_about_the_chosen_account_only(
    https, make_member, make_app, grant_permission
):
    """Several accounts connected: the one going to the application decides, and the resume
    names it — the SPA prompts for it, and the way back does not ask which account again."""
    app, secret = make_app()
    grant_permission("membres", "eticmembers.profile.read")
    grant_permission("membres", "eticmembers.profile.update")
    incomplete = make_member(groups=["membres"])
    other = make_member()  # no permission to complete anything: never held
    establish_cookie(https, incomplete)
    establish_cookie(https, other)

    resp = authorize(https, account=str(other.id))
    assert _member_of_code(https, resp, app, secret) == str(other.id)

    resp = authorize(https, account=str(incomplete.id))
    location = urlsplit(resp.headers["location"])
    assert f"{location.scheme}://{location.netloc}{location.path}" == f"{ADMIN_URL}/profile"
    resume = parse_qs(location.query)["resume"][0]
    assert parse_qs(urlsplit(resume).query)["account"] == [str(incomplete.id)]
    resp = https.get(resume.replace(API_URL, ""), follow_redirects=False)
    assert _member_of_code(https, resp, app, secret) == str(incomplete.id)


LOGOUT_ALL = "/api/v1/auth/sso/logout"


def test_logout_all_disconnects_every_account_of_the_browser(https, make_member, make_app):
    """Including an account the SPA holds no token for any more: only its cookie tells."""
    make_app()
    active, cookie_only = make_member(), make_member()
    establish_cookie(https, active)
    establish_cookie(https, cookie_only)

    resp = https.post(LOGOUT_ALL, headers=auth_headers(active.google_sub, active.email))
    assert resp.status_code == 204
    assert https.get(ACCOUNTS).json() == []
    assert authorize(https).headers["location"].startswith(f"{ADMIN_URL}/login?resume=")
    # Revoked, not only forgotten by this browser (a mock token carries no version to check).
    session = SessionLocal()
    try:
        for member in (active, cookie_only):
            assert session.get(Member, member.id).token_version > 1
    finally:
        session.close()


def test_logout_all_needs_more_than_the_cookies(https, make_member):
    """A page of a sibling subdomain is same-site: the browser would attach the cookies to its
    POST. Without a Bearer, nobody is logged out."""
    member = make_member()
    establish_cookie(https, member)
    assert https.post(LOGOUT_ALL).status_code == 401
    assert [a["member_id"] for a in https.get(ACCOUNTS).json()] == [str(member.id)]


def test_logout_all_ignores_unreadable_cookies(https, make_member):
    member, other = make_member(), make_member()
    establish_cookie(https, other)
    https.cookies.set(account_cookie_name("dead"), "not-a-token")
    resp = https.post(LOGOUT_ALL, headers=auth_headers(member.google_sub, member.email))
    assert resp.status_code == 204
    assert https.get(ACCOUNTS).json() == []


def test_accounts_lists_the_connected_accounts_without_any_token(https, make_member):
    assert https.get(ACCOUNTS).json() == []
    first, second = make_member(), make_member()
    establish_cookie(https, first)
    establish_cookie(https, second)
    resp = https.get(ACCOUNTS)
    assert resp.status_code == 200
    accounts = resp.json()
    assert {a["member_id"] for a in accounts} == {str(first.id), str(second.id)}
    assert all(set(a) == {"member_id", "email", "display_name"} for a in accounts)


def test_accounts_counts_the_earlier_single_cookie_once(https, make_member):
    """A session opened before the per-account cookies: still read, not listed twice."""
    member = make_member()
    establish_cookie(https, member)
    https.cookies.set(COOKIE_NAME, https.cookies.get(account_cookie_name(member.google_sub)))
    assert [a["member_id"] for a in https.get(ACCOUNTS).json()] == [str(member.id)]


# --- Startup guard ----------------------------------------------------------------------------


def test_wildcard_cors_origin_is_refused_at_startup():
    """The SPA sends its login/logout with credentials: a ``*`` origin would break them in
    browsers, and would be a silent misconfiguration — so it is a loud one."""
    cfg = Settings(
        APP_ENV="test",
        SESSION_SECRET="x" * 40,
        INTERNAL_JWT_SECRET="y" * 40,
        ALLOWED_ORIGINS="https://admin.etic-insa.com, *",
    )
    with pytest.raises(StartupConfigurationError, match="ALLOWED_ORIGINS"):
        check_startup_configuration(cfg)


@pytest.mark.parametrize("value", sorted(PLACEHOLDER_SECRETS) + ["", " Change-Me "])
def test_placeholder_or_missing_internal_secret_is_refused_at_startup(value):
    """Same rule as SESSION_SECRET (tests/test_auth.py): the placeholder published in
    ``.env.example`` is a public value, refused whatever APP_ENV — an API that started with
    it would sign forgeable satellite tokens."""
    cfg = Settings(APP_ENV="development", SESSION_SECRET="x" * 40, INTERNAL_JWT_SECRET=value)
    with pytest.raises(StartupConfigurationError, match="INTERNAL_JWT_SECRET"):
        check_startup_configuration(cfg)
    cfg = Settings(APP_ENV="development", SESSION_SECRET="x" * 40, INTERNAL_JWT_SECRET="y" * 40)
    assert check_startup_configuration(cfg) == []


# --- Cookie lifetime, markers, resume URL, state bound -------------------------------------


def _max_age(resp) -> int:
    header = resp.headers["set-cookie"].lower()
    return int(header.split("max-age=")[1].split(";")[0])


def test_cookie_lifetime_falls_back_to_the_session_ttl_without_an_exp_claim(https, make_member):
    """A mock-mode token carries no ``exp``: the cookie then lives as long as a fresh
    session would, not one second (the ``max(1, …)`` floor) nor forever."""
    resp = establish_cookie(https, make_member())
    assert _max_age(resp) == settings.SESSION_TOKEN_TTL_SECONDS


def test_both_return_trip_markers_on_one_request(https, make_member, make_app, grant_permission):
    """The two markers are independent. Anonymous with both: the attempt marker decides
    (cookies blocked → the SPA error page, no third pass), the profile marker changes
    nothing. Logged in with an incomplete profile and both: the profile hold is skipped and
    the attempt marker is irrelevant — the code is issued, and neither marker leaks into
    the satellite's callback."""
    make_app()
    resp = authorize(https, _sso_attempt="1", _profile_prompted="1")
    assert resp.status_code == 302
    location = urlsplit(resp.headers["location"])
    assert f"{location.scheme}://{location.netloc}{location.path}" == f"{ADMIN_URL}/login"
    assert parse_qs(location.query) == {"error": ["sso_cookie_unavailable"]}

    grant_permission("membres", "eticmembers.profile.read")
    grant_permission("membres", "eticmembers.profile.update")
    establish_cookie(https, make_member(groups=["membres"]))  # incomplete profile
    resp = authorize(https, _sso_attempt="1", _profile_prompted="1")
    assert resp.status_code == 302
    location = urlsplit(resp.headers["location"])
    assert f"{location.scheme}://{location.netloc}{location.path}" == REDIRECT
    assert set(parse_qs(location.query)) == {"code", "state"}


def test_resume_url_falls_back_to_the_request_host_without_api_public_url(
    https, make_app, monkeypatch
):
    """Outside production API_PUBLIC_URL may be empty (the startup guard only requires it
    in production): the resume URL is then built from what the request itself says. A
    configured value wins, trailing slash or not."""
    make_app()
    monkeypatch.setattr(settings, "API_PUBLIC_URL", "")
    resp = authorize(https)
    (resume,) = parse_qs(urlsplit(resp.headers["location"]).query)["resume"]
    parts = urlsplit(resume)
    assert f"{parts.scheme}://{parts.netloc}{parts.path}" == f"https://testserver{AUTHORIZE}"
    assert parse_qs(parts.query)["_sso_attempt"] == ["1"]

    monkeypatch.setattr(settings, "API_PUBLIC_URL", f"{API_URL}/")
    resp = authorize(https)
    (resume,) = parse_qs(urlsplit(resp.headers["location"]).query)["resume"]
    assert resume.startswith(f"{API_URL}{AUTHORIZE}?")


def test_state_is_bounded_to_512_characters(https, make_member, make_app):
    """The satellite's ``state`` is echoed into a redirect URL: unbounded, it would let a
    caller pad the callback URL past what browsers and proxies accept."""
    make_app()
    establish_cookie(https, make_member())
    resp = authorize(https, state="s" * 513)
    assert resp.status_code == 422 and "location" not in resp.headers
    resp = authorize(https, state="s" * 512)
    assert resp.status_code == 302 and resp.headers["location"].startswith(REDIRECT + "?")
    assert parse_qs(urlsplit(resp.headers["location"]).query)["state"] == ["s" * 512]
