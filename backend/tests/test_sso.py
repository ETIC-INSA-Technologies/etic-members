"""SSO tests: authorize → code → token → introspection, and the API/token boundaries.

Covers the full satellite login flow, every documented failure mode, the app-scoped
permission filtering (no cross-app leak, wildcard expansion) and the sealing between the
admin API (session tokens) and the external API (app tokens).
"""

from __future__ import annotations

import json
import time
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlsplit

import jwt
import pytest

from app.auth import app_tokens
from app.auth.google import TokenVerificationError
from app.auth.tokens import verify_token
from app.core.config import settings
from app.core.db import SessionLocal
from app.core.errors import AppError
from app.main import _RATE_LIMIT_RULES
from app.models import (
    Application,
    Log,
    Member,
    SsoAuthorizationCode,
    SsoRefreshToken,
)
from app.services import sso as sso_service
from tests.conftest import (
    REDIRECT,
    app_headers,
    attach_app_permission,
    auth_headers,
    establish_cookie,
    https_client,
    pkce_pair,
)
from tests.conftest import (
    SSO_INTERNAL_SECRET as INTERNAL_SECRET,
)
from tests.conftest import (
    SSO_SESSION_SECRET as SESSION_SECRET,
)

AUTHORIZE = "/api/v1/auth/sso/authorize"
STATE = "state-0123456789abcdef"


pytestmark = pytest.mark.usefixtures("sso_secrets")


def authorize(client, member, *, app_code="cave", redirect_uri=REDIRECT, state=STATE, **params):
    """``GET /auth/sso/authorize`` the way a browser does it: session in the SSO cookie
    (set through ``POST /auth/sso/session`` over https), no Bearer, redirects not followed.
    ``client`` only lends its app: the navigation needs an https client for the cookie.
    The profile-completion hold is skipped (marker already set): it has its own tests in
    test_sso_authorize.py and would otherwise catch any member with profile rights."""
    https = https_client(client.app)
    establish_cookie(https, member)
    query = {
        "app": app_code,
        "redirect_uri": redirect_uri,
        "state": state,
        "_profile_prompted": "1",
        **params,
    }
    return https.get(AUTHORIZE, params=query, follow_redirects=False)


def obtain_code(client, member, **kwargs) -> str:
    resp = authorize(client, member, **kwargs)
    assert resp.status_code == 302, resp.text
    query = parse_qs(urlsplit(resp.headers["location"]).query)
    return query["code"][0]


def redeem(client, app, secret, code, redirect_uri=REDIRECT, **body):
    return client.post(
        "/api/ext/v1/sso/token",
        json={"code": code, "redirect_uri": redirect_uri, **body},
        headers=app_headers(app, secret),
    )


def introspect(client, app, secret, token):
    return client.post(
        "/api/ext/v1/sso/introspect", json={"token": token}, headers=app_headers(app, secret)
    )


# --- Happy path ----------------------------------------------------------------


def test_full_flow_authorize_token_introspect_me(client, make_member, make_app, grant_permission):
    app, secret = make_app()
    grant_permission("caveurs", "cave.stock.read")
    member = make_member(groups=["caveurs"])

    # 1. authorize: code + state in the redirect URL, towards the whitelisted URI.
    resp = authorize(client, member)
    assert resp.status_code == 302
    location = resp.headers["location"]
    assert location.startswith(REDIRECT + "?")
    query = parse_qs(urlsplit(location).query)
    assert query["state"] == [STATE]
    code = query["code"][0]

    # 2. code → app token.
    resp = redeem(client, app, secret, code)
    assert resp.status_code == 200
    token_body = resp.json()
    assert token_body["token_type"] == "Bearer"
    assert token_body["expires_in"] == settings.APP_TOKEN_TTL_SECONDS
    assert token_body["member"]["email"] == member.email
    token = token_body["access_token"]

    claims = jwt.decode(token, options={"verify_signature": False})
    assert claims["iss"] == "etic-members-sso"
    assert claims["aud"] == "cave"
    assert claims["sub"] == str(member.id)
    assert claims["exp"] - claims["iat"] == settings.APP_TOKEN_TTL_SECONDS
    # One display claim; identities come from the token response and introspection, not
    # from a base64 payload that transits through the satellite's logs.
    assert claims["name"] == "Test Member"
    assert not {"email", "given_name", "family_name"} & claims.keys()

    # 3. introspection: fresh identity + app-scoped permissions.
    resp = introspect(client, app, secret, token)
    assert resp.status_code == 200
    data = resp.json()
    assert data["active"] is True
    assert data["member_id"] == str(member.id)
    assert data["permissions"] == ["cave.stock.read"]
    assert data["is_superadmin"] is False
    assert data["app_code"] == "cave"

    # 4. /me on the external API.
    resp = client.get(
        "/api/ext/v1/me",
        headers={**app_headers(app, secret), "Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    me = resp.json()
    assert me["member_id"] == str(member.id)
    assert me["permissions"] == ["cave.stock.read"]
    assert [g["code"] for g in me["groups"]] == ["caveurs"]
    assert me["current_mandate"] is None
    assert "google_sub" not in me

    # 5. lightweight permissions endpoint.
    resp = client.get(
        "/api/ext/v1/me/permissions",
        headers={**app_headers(app, secret), "Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["permissions"] == ["cave.stock.read"]


def test_ext_me_includes_current_mandate_and_inherited_groups(
    client, make_member, make_app, make_position, db
):
    from app.models import Mandate
    from app.services.mandates import current_mandate_year

    app, secret = make_app()
    member = make_member()
    position = make_position(code="respo_cave", pole="cave_pole", groups=["bureau_cave"])
    session = SessionLocal()
    try:
        session.add(
            Mandate(
                member_id=member.id,
                position_id=position.id,
                mandate_year=current_mandate_year(session),
            )
        )
        session.commit()
    finally:
        session.close()

    code = obtain_code(client, member)
    token = redeem(client, app, secret, code).json()["access_token"]
    me = client.get(
        "/api/ext/v1/me",
        headers={**app_headers(app, secret), "Authorization": f"Bearer {token}"},
    ).json()
    assert me["current_mandate"]["position"]["code"] == "respo_cave"
    assert me["current_mandate"]["pole"]["code"] == "cave_pole"
    assert [g["code"] for g in me["groups"]] == ["bureau_cave"]  # inherited, not direct


# --- display_name (libellé d'affichage) ------------------------------------------
# Le contrat SSO ne transporte ni ``role`` ni ``account_type`` : sans ``display_name``, un
# satellite ne pourrait pas nommer un compte fonctionnel (first_name/last_name NULL) et
# afficherait une chaîne vide. Ces tests fixent la règle sur les trois surfaces + le jeton.


@pytest.mark.parametrize(
    ("kwargs", "expected"),
    [
        pytest.param({}, "Test Member", id="person"),
        pytest.param(
            {"first_name": None, "last_name": None},
            "sans-nom@etic-insa.com",
            id="person-without-name-falls-back-to-email",
        ),
        pytest.param(
            {"account_type": "functional", "first_name": None, "last_name": None, "role": "DSI"},
            "DSI",
            id="functional-uses-its-role",
        ),
        pytest.param(
            {"account_type": "functional", "first_name": None, "last_name": None},
            "sans-nom@etic-insa.com",
            id="functional-without-role-falls-back-to-email",
        ),
    ],
)
def test_display_name_on_every_sso_surface(client, make_member, make_app, kwargs, expected):
    app, secret = make_app()
    member = make_member(email="sans-nom@etic-insa.com", **kwargs)

    token_body = redeem(client, app, secret, obtain_code(client, member)).json()
    assert token_body["member"]["display_name"] == expected

    token = token_body["access_token"]
    # Claim OIDC ``name`` : un satellite qui décode le jeton a le même libellé.
    assert jwt.decode(token, options={"verify_signature": False})["name"] == expected

    data = introspect(client, app, secret, token).json()
    assert data["display_name"] == expected

    me = client.get(
        "/api/ext/v1/me",
        headers={**app_headers(app, secret), "Authorization": f"Bearer {token}"},
    ).json()
    assert me["display_name"] == expected


def test_display_name_survives_exclude_none_on_introspection(client, make_member, make_app):
    """``/introspect`` est sérialisé en ``exclude_none`` : sur un compte fonctionnel,
    ``first_name``/``last_name`` disparaissent du JSON. ``display_name``, lui, n'est jamais
    nul — c'est ce qui en fait un champ sur lequel un satellite peut compter."""
    app, secret = make_app()
    member = make_member(
        account_type="functional", first_name=None, last_name=None, role="Responsable DSI"
    )

    token = redeem(client, app, secret, obtain_code(client, member)).json()["access_token"]
    data = introspect(client, app, secret, token).json()

    assert "first_name" not in data
    assert "last_name" not in data
    assert data["display_name"] == "Responsable DSI"


def test_display_name_follows_the_member_after_a_rename(client, make_member, make_app):
    """Le libellé du jeton est figé à l'émission (claim ``name``) ; l'introspection, elle,
    relit le membre — c'est la source de vérité pour l'affichage."""
    app, secret = make_app()
    member = make_member(first_name="Ada", last_name="Lovelace")

    token = redeem(client, app, secret, obtain_code(client, member)).json()["access_token"]
    assert introspect(client, app, secret, token).json()["display_name"] == "Ada Lovelace"

    session = SessionLocal()
    try:
        session.get(Member, member.id).last_name = "Byron"
        session.commit()
    finally:
        session.close()

    assert introspect(client, app, secret, token).json()["display_name"] == "Ada Byron"


# --- authorize errors ------------------------------------------------------------


def test_legacy_post_authorize_is_gone(client, make_member, make_app):
    """The Bearer-authenticated ``POST /auth/sso/authorize`` no longer exists: the path
    only answers browser navigations (test_sso_authorize.py)."""
    make_app()
    member = make_member()
    resp = client.post(
        AUTHORIZE,
        json={"app_code": "cave", "redirect_uri": REDIRECT, "state": STATE},
        headers=auth_headers(member.google_sub, member.email),
    )
    assert resp.status_code == 405


def test_authorize_unknown_app(client, make_member):
    resp = authorize(client, make_member(), app_code="nope")
    assert resp.status_code == 404


def test_authorize_revoked_app(client, make_member, make_app):
    make_app(is_active=False)
    resp = authorize(client, make_member())
    assert resp.status_code == 403


def test_authorize_sso_disabled(client, make_member, make_app):
    make_app(sso_enabled=False)
    resp = authorize(client, make_member())
    assert resp.status_code == 403


@pytest.mark.parametrize(
    "redirect_uri",
    [
        "https://evil.example.com/auth/callback",
        REDIRECT + "/",  # trailing slash: exact match only
        REDIRECT + "?next=x",  # added query
        "https://cave.etic-insa.com/other",
    ],
)
def test_authorize_rejects_non_whitelisted_redirect_uri(
    client, make_member, make_app, redirect_uri
):
    make_app()
    resp = authorize(client, make_member(), redirect_uri=redirect_uri)
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_redirect_uri"


# --- token exchange errors --------------------------------------------------------


def test_code_is_single_use(client, make_member, make_app):
    app, secret = make_app()
    code = obtain_code(client, make_member())
    assert redeem(client, app, secret, code).status_code == 200
    second = redeem(client, app, secret, code)
    assert second.status_code == 400
    assert second.json()["error"]["code"] == "invalid_grant"


def test_expired_code_refused(client, make_member, make_app):
    app, secret = make_app()
    code = obtain_code(client, make_member())
    session = SessionLocal()
    try:
        row = session.query(SsoAuthorizationCode).one()
        row.expires_at = datetime.now(UTC) - timedelta(seconds=5)
        session.commit()
    finally:
        session.close()
    assert redeem(client, app, secret, code).status_code == 400


def test_code_of_another_application_refused(client, make_member, make_app):
    make_app("cave")
    other, other_secret = make_app("autreapp")
    code = obtain_code(client, make_member())  # issued for cave
    resp = redeem(client, other, other_secret, code)
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_grant"


def test_redirect_uri_mismatch_refused(client, make_member, make_app):
    second = "https://cave.etic-insa.com/alt/callback"
    app, secret = make_app(redirect_uris=[REDIRECT, second])
    code = obtain_code(client, make_member(), redirect_uri=REDIRECT)
    assert redeem(client, app, secret, code, redirect_uri=second).status_code == 400


def test_exchange_requires_valid_app_credentials(client, make_member, make_app):
    app, _secret = make_app()
    code = obtain_code(client, make_member())
    resp = redeem(client, app, "wrong-secret", code)
    assert resp.status_code == 401
    # Missing headers entirely.
    resp = client.post("/api/ext/v1/sso/token", json={"code": code, "redirect_uri": REDIRECT})
    assert resp.status_code == 401


def test_exchange_burst_is_rate_limited(client, make_app):
    """L'échange SSO est joignable par n'importe qui : présenter un secret d'application ne
    coûte rien à l'attaquant mais déclenche hachage + requêtes SQL chez nous. Le limiteur
    (main.RateLimitMiddleware) plafonne la rafale bien avant que ça devienne un levier de
    déni de service — et il compte les échecs, sinon un bruteforce passerait sous le radar.
    """
    app, _secret = make_app()
    statuses = [redeem(client, app, "wrong-secret", "no-such-code").status_code for _ in range(35)]
    assert 429 in statuses
    assert statuses[:30] == [401] * 30  # les 30 premières sont bien traitées, puis coupées

    resp = redeem(client, app, "wrong-secret", "no-such-code")
    assert resp.json()["error"]["code"] == "rate_limited"


def test_app_revoked_between_code_and_exchange(client, make_member, make_app):
    app, secret = make_app()
    code = obtain_code(client, make_member())
    session = SessionLocal()
    try:
        session.get(Application, app.id).is_active = False
        session.commit()
    finally:
        session.close()
    resp = redeem(client, app, secret, code)
    assert resp.status_code == 403
    assert resp.json()["error"] == {
        "code": "application_revoked",
        "message": "Application révoquée.",
        "details": {},
    }


def test_member_disabled_between_code_and_exchange(client, make_member, make_app):
    app, secret = make_app()
    member = make_member()
    code = obtain_code(client, member)
    session = SessionLocal()
    try:
        session.get(Member, member.id).status = "disabled"
        session.commit()
    finally:
        session.close()
    resp = redeem(client, app, secret, code)
    assert resp.status_code == 403
    assert resp.json()["error"] == {
        "code": "member_disabled",
        "message": "Compte désactivé.",
        "details": {},
    }
    assert _failure_reasons("sso.token_exchange_failed") == ["member_disabled"]


def _failure_reasons(action: str) -> list[str]:
    session = SessionLocal()
    try:
        logs = session.query(Log).filter_by(action=action).order_by(Log.created_at).all()
        return [log.new_value["reason"] for log in logs]
    finally:
        session.close()


def test_sso_disabled_between_code_and_exchange(client, make_member, make_app):
    """The application row is re-read at the exchange: switching SSO off ends the flow
    there too, not only at the next authorize."""
    app, secret = make_app()
    code = obtain_code(client, make_member())
    session = SessionLocal()
    try:
        session.get(Application, app.id).sso_enabled = False
        session.commit()
    finally:
        session.close()
    resp = redeem(client, app, secret, code)
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_grant"
    assert _failure_reasons("sso.token_exchange_failed") == ["sso_disabled"]


def test_logout_between_code_and_exchange_burns_the_code(client, make_member, make_app):
    """The code freezes the member's ``token_version``: a logout in between (the member
    closed ETIC Members before the satellite redeemed) must not open a satellite session."""
    app, secret = make_app()
    member = make_member()
    code = obtain_code(client, member)
    _logout(client, member)
    resp = redeem(client, app, secret, code)
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_grant"
    assert _failure_reasons("sso.token_exchange_failed") == ["token_version_mismatch"]


def test_exchange_failures_are_deduplicated_per_reason(client, make_member, make_app):
    """A satellite retrying a dead code in a loop leaves one journal row per (app, reason)
    over the dedup window — but distinct reasons are each traced."""
    app, secret = make_app()
    code = obtain_code(client, make_member())
    assert redeem(client, app, secret, code).status_code == 200
    for _ in range(3):
        assert redeem(client, app, secret, code).status_code == 400
    assert _failure_reasons("sso.token_exchange_failed") == ["code_unknown_or_reused"]

    other = obtain_code(client, make_member())
    assert redeem(client, app, secret, other, redirect_uri=REDIRECT + "x").status_code == 400
    assert _failure_reasons("sso.token_exchange_failed") == [
        "code_unknown_or_reused",
        "redirect_uri_mismatch",
    ]


# --- PKCE at the exchange -----------------------------------------------------------


def _pkce_code(client, member) -> tuple[str, str]:
    verifier, challenge = pkce_pair()
    code = obtain_code(client, member, code_challenge=challenge, code_challenge_method="S256")
    return code, verifier


def test_pkce_exchange_with_the_right_verifier(client, make_member, make_app):
    app, secret = make_app()
    code, verifier = _pkce_code(client, make_member())
    resp = redeem(client, app, secret, code, code_verifier=verifier)
    assert resp.status_code == 200, resp.text
    assert resp.json()["access_token"]


def test_pkce_exchange_with_a_wrong_verifier_is_invalid_grant(client, make_member, make_app):
    app, secret = make_app()
    code, _verifier = _pkce_code(client, make_member())
    other_verifier, _ = pkce_pair()
    resp = redeem(client, app, secret, code, code_verifier=other_verifier)
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_grant"
    assert _failure_reasons("sso.token_exchange_failed") == ["pkce_mismatch"]
    # Burnt: the right verifier does not resurrect it.
    assert redeem(client, app, secret, code, code_verifier=_verifier).status_code == 400


def test_pkce_exchange_without_verifier_is_invalid_grant(client, make_member, make_app):
    app, secret = make_app()
    code, _verifier = _pkce_code(client, make_member())
    resp = redeem(client, app, secret, code)
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_grant"
    assert _failure_reasons("sso.token_exchange_failed") == ["pkce_mismatch"]


def test_verifier_is_ignored_for_a_code_issued_without_challenge(client, make_member, make_app):
    """Phase 1: PKCE is opt-in per authorization request; a satellite that sends a verifier
    with a challenge-less code (mixed deployment) is not penalised."""
    app, secret = make_app()
    code = obtain_code(client, make_member())
    verifier, _ = pkce_pair()
    assert redeem(client, app, secret, code, code_verifier=verifier).status_code == 200


@pytest.mark.parametrize("verifier", ["x" * 42, "x" * 129, "a" * 43 + "/"])
def test_verifier_shape_is_validated(client, make_member, make_app, verifier):
    app, secret = make_app()
    code = obtain_code(client, make_member())
    assert redeem(client, app, secret, code, code_verifier=verifier).status_code == 422


# --- Request shape ------------------------------------------------------------------


def test_code_length_is_bounded(client, make_app):
    app, secret = make_app()
    assert redeem(client, app, secret, "c" * 256).status_code == 400  # hashed, unknown
    assert redeem(client, app, secret, "c" * 257).status_code == 422


def test_body_with_both_code_and_refresh_token_needs_a_grant_type(client, make_app):
    app, secret = make_app()
    resp = client.post(
        "/api/ext/v1/sso/token",
        json={"code": "c", "redirect_uri": REDIRECT, "refresh_token": "r"},
        headers=app_headers(app, secret),
    )
    assert resp.status_code == 422


def test_exchange_claim_is_single_winner_at_service_level(client, make_member, make_app):
    """The atomic UPDATE claim: once a code row is claimed, a second exchange loses."""
    app, secret = make_app()
    code = obtain_code(client, make_member())
    session = SessionLocal()
    try:
        app_row = session.get(Application, app.id)
        sso_service.exchange_code(session, app_row, code=code, redirect_uri=REDIRECT)
        with pytest.raises(AppError) as exc:
            sso_service.exchange_code(session, app_row, code=code, redirect_uri=REDIRECT)
        assert exc.value.code == "invalid_grant"
    finally:
        session.close()


# --- introspection -----------------------------------------------------------------


def _get_token(client, make_member, app, secret, **member_kwargs):
    member = make_member(**member_kwargs)
    code = obtain_code(client, member, app_code=app.code)
    return member, redeem(client, app, secret, code).json()["access_token"]


def test_introspect_rejects_forged_and_foreign_tokens(client, make_member, make_app):
    app, secret = make_app()
    member = make_member()

    # Signed with the SESSION secret (a stolen admin-session signing attempt).
    forged = jwt.encode(
        {
            "iss": "etic-members-sso",
            "aud": app.code,
            "sub": str(member.id),
            "iat": int(time.time()),
            "exp": int(time.time()) + 600,
        },
        SESSION_SECRET,
        algorithm="HS256",
    )
    assert introspect(client, app, secret, forged).json() == {"active": False}

    # Expired app token.
    expired = jwt.encode(
        {
            "iss": "etic-members-sso",
            "aud": app.code,
            "sub": str(member.id),
            "iat": int(time.time()) - 7200,
            "exp": int(time.time()) - 3600,
        },
        INTERNAL_SECRET,
        algorithm="HS256",
    )
    assert introspect(client, app, secret, expired).json() == {"active": False}

    # Garbage.
    assert introspect(client, app, secret, "not-a-jwt").json() == {"active": False}


def test_introspect_other_apps_token_inactive(client, make_member, make_app):
    app_a, secret_a = make_app("cave")
    app_b, secret_b = make_app("autreapp")
    _member, token_a = _get_token(client, make_member, app_a, secret_a)
    # App B cannot use (or validate) a token minted for app A.
    assert introspect(client, app_b, secret_b, token_a).json() == {"active": False}


def test_introspect_disabled_member_inactive(client, make_member, make_app):
    app, secret = make_app()
    member, token = _get_token(client, make_member, app, secret)
    session = SessionLocal()
    try:
        session.get(Member, member.id).status = "disabled"
        session.commit()
    finally:
        session.close()
    # Revocation: the still-unexpired token dies at the next introspection.
    assert introspect(client, app, secret, token).json() == {"active": False}


def test_introspect_inactive_once_sso_is_disabled_on_the_app(client, make_member, make_app):
    app, secret = make_app()
    _member, token = _get_token(client, make_member, app, secret)
    session = SessionLocal()
    try:
        session.get(Application, app.id).sso_enabled = False
        session.commit()
    finally:
        session.close()
    assert introspect(client, app, secret, token).json() == {"active": False}
    assert _failure_reasons("sso.introspection_failed") == ["sso_disabled"]


@pytest.mark.parametrize(
    ("path", "param"),
    [
        pytest.param("introspect", "token", id="introspect-token"),
        pytest.param("introspect", "access_token", id="introspect-access_token"),
        pytest.param("introspect", "id_token", id="introspect-id_token"),
        pytest.param("token", "refresh_token", id="token-refresh_token"),
        pytest.param("token", "code", id="token-code"),
        pytest.param("token", "code_verifier", id="token-code_verifier"),
        pytest.param("revoke", "token", id="revoke-token"),
    ],
)
def test_sso_back_channel_refuses_a_secret_in_the_query_string(
    client, make_member, make_app, path, param
):
    """Router-wide (auth/deps.py ``reject_token_in_query``): the value in the URL is refused
    even when the body is valid, before any grant logic — nothing consumed, nothing revoked."""
    app, secret = make_app()
    member, token = _get_token(client, make_member, app, secret)
    body = {"introspect": {"token": token}, "revoke": {"token": token}}.get(
        path, {"code": obtain_code(client, member), "redirect_uri": REDIRECT}
    )
    resp = client.post(
        f"/api/ext/v1/sso/{path}?{param}=leaked", json=body, headers=app_headers(app, secret)
    )
    assert resp.status_code == 400, resp.text
    assert resp.json()["error"]["code"] == "invalid_request"
    assert introspect(client, app, secret, token).json()["active"] is True
    assert all(row.revoked_at is None for row in _refresh_rows())


def _refresh_rows() -> list[SsoRefreshToken]:
    session = SessionLocal()
    try:
        return session.query(SsoRefreshToken).all()
    finally:
        session.close()


def _logout(client, member) -> None:
    resp = client.post("/api/v1/auth/logout", headers=auth_headers(member.google_sub, member.email))
    assert resp.status_code == 204


def _set_token_version(member_id, value: int) -> None:
    session = SessionLocal()
    try:
        session.get(Member, member_id).token_version = value
        session.commit()
    finally:
        session.close()


def _forge_app_token(app, member, **extra_claims) -> str:
    now = int(time.time())
    claims = {
        "iss": "etic-members-sso",
        "aud": app.code,
        "sub": str(member.id),
        "iat": now,
        "exp": now + 600,
        **extra_claims,
    }
    return jwt.encode(claims, INTERNAL_SECRET, algorithm="HS256")


def test_introspect_inactive_after_admin_logout(client, make_member, make_app):
    """« Se déconnecter » dans l'admin coupe le jeton satellite dès l'introspection, sans
    attendre ``exp`` ni un rafraîchissement : le jeton porte ``tv``, le logout l'a dépassé."""
    app, secret = make_app()
    member, token = _get_token(client, make_member, app, secret)
    assert introspect(client, app, secret, token).json()["active"] is True

    _logout(client, member)
    assert introspect(client, app, secret, token).json() == {"active": False}

    session = SessionLocal()
    try:
        reasons = [
            log.new_value["reason"]
            for log in session.query(Log).filter_by(action="sso.introspection_failed").all()
        ]
    finally:
        session.close()
    assert reasons == ["token_version_mismatch"]


def _ext_me(client, app, secret, token, method="GET"):
    headers = {**app_headers(app, secret), "Authorization": f"Bearer {token}"}
    if method == "PATCH":
        return client.patch("/api/ext/v1/me", json={"hubspot_id": "83871199"}, headers=headers)
    return client.get("/api/ext/v1/me", headers=headers)


def _assert_invalid_app_token(resp) -> None:
    assert resp.status_code == 401, resp.text
    assert resp.json()["error"] == {
        "code": "unauthenticated",
        "message": "Jeton applicatif invalide.",
        "details": {},
    }


@pytest.mark.parametrize("method", ["GET", "PATCH"])
def test_ext_me_refuses_the_token_after_admin_logout(client, make_member, make_app, method):
    """``/ext/me`` resolves the Bearer through the same resolver as introspection: the
    admin logout that makes it ``active: false`` also closes ``/ext/me`` (it used to keep
    answering until ``exp``)."""
    app, secret = make_app()
    attach_app_permission(app, "eticmembers.directory.link")
    member, token = _get_token(client, make_member, app, secret)
    assert _ext_me(client, app, secret, token).status_code == 200

    _logout(client, member)
    _assert_invalid_app_token(_ext_me(client, app, secret, token, method))
    session = SessionLocal()
    try:
        assert session.get(Member, member.id).hubspot_id is None
    finally:
        session.close()


@pytest.mark.parametrize("method", ["GET", "PATCH"])
def test_ext_me_refuses_the_token_once_sso_is_disabled(client, make_member, make_app, method):
    app, secret = make_app()
    attach_app_permission(app, "eticmembers.directory.link")
    _member, token = _get_token(client, make_member, app, secret)
    session = SessionLocal()
    try:
        session.get(Application, app.id).sso_enabled = False
        session.commit()
    finally:
        session.close()
    _assert_invalid_app_token(_ext_me(client, app, secret, token, method))


def test_ext_me_disabled_member_is_403(client, make_member, make_app):
    app, secret = make_app()
    member, token = _get_token(client, make_member, app, secret)
    session = SessionLocal()
    try:
        session.get(Member, member.id).status = "disabled"
        session.commit()
    finally:
        session.close()
    resp = _ext_me(client, app, secret, token)
    assert resp.status_code == 403
    assert resp.json()["error"] == {
        "code": "member_disabled",
        "message": "Compte désactivé.",
        "details": {},
    }


def test_ext_me_refuses_forged_and_non_integer_tv_tokens(client, make_member, make_app):
    app, secret = make_app()
    member = make_member()
    _assert_invalid_app_token(_ext_me(client, app, secret, "not-a-jwt"))
    _assert_invalid_app_token(_ext_me(client, app, secret, _forge_app_token(app, member, tv="1")))
    # A token without ``tv`` still counts as the default generation, as on introspection.
    assert _ext_me(client, app, secret, _forge_app_token(app, member)).status_code == 200


def test_introspect_unaffected_by_another_members_logout(client, make_member, make_app):
    app, secret = make_app()
    _member, token = _get_token(client, make_member, app, secret)
    other = make_member()
    _logout(client, other)
    assert introspect(client, app, secret, token).json()["active"] is True


def test_introspect_token_without_tv_counts_as_default_generation(client, make_member, make_app):
    """Jetons émis avant la claim ``tv`` : valides tant que le membre ne s'est jamais
    déconnecté, refusés sinon — même règle que pour les sessions admin."""
    app, secret = make_app()
    member = make_member()
    legacy = _forge_app_token(app, member)

    _set_token_version(member.id, 1)
    assert introspect(client, app, secret, legacy).json()["active"] is True

    _set_token_version(member.id, 2)
    assert introspect(client, app, secret, legacy).json() == {"active": False}


def test_introspect_refuses_non_integer_tv(client, make_member, make_app):
    app, secret = make_app()
    member = make_member()
    token = _forge_app_token(app, member, tv="1")
    assert introspect(client, app, secret, token).json() == {"active": False}


# --- app-scoped permission filtering (no cross-app leak) ---------------------------


def test_permissions_filtered_to_calling_app(client, make_member, make_app, grant_permission):
    app, secret = make_app("cave")
    make_app("autreapp")
    grant_permission("polyvalents", "cave.stock.read")
    grant_permission("polyvalents", "autreapp.machin.read")
    grant_permission("polyvalents", "eticmembers.members.read")
    member = make_member(groups=["polyvalents"])
    token = redeem(client, app, secret, obtain_code(client, member)).json()["access_token"]

    data = introspect(client, app, secret, token).json()
    # Own prefix only: no other app's codes, no core codes without an explicit grant.
    assert data["permissions"] == ["cave.stock.read"]

    # Attaching a core permission to the app (declared scope) makes it visible…
    attach_app_permission(app, "eticmembers.members.read")
    data = introspect(client, app, secret, token).json()
    assert data["permissions"] == ["cave.stock.read", "eticmembers.members.read"]
    # …but another app's code never appears.
    assert "autreapp.machin.read" not in data["permissions"]


def test_superadmin_wildcard_expanded_never_exposed(
    client, make_member, make_app, grant_permission
):
    app, secret = make_app("cave")
    grant_permission("root", "*")
    grant_permission("someone_else", "cave.stock.read")  # ensures the code exists
    grant_permission("someone_else", "autreapp.machin.read")
    member = make_member(groups=["root"])
    token = redeem(client, app, secret, obtain_code(client, member)).json()["access_token"]

    data = introspect(client, app, secret, token).json()
    assert data["is_superadmin"] is True
    assert data["permissions"] == ["cave.stock.read"]  # expanded to app-visible codes
    assert "*" not in data["permissions"]
    assert "autreapp.machin.read" not in data["permissions"]


# --- sealing between admin API and external API -------------------------------------


def test_app_token_refused_on_admin_api(client, make_member, make_app):
    app, secret = make_app()
    _member, token = _get_token(client, make_member, app, secret)
    resp = client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 401


def test_app_token_never_reaches_the_session_verifier():
    """Unit-level: verify_token routes an app-issuer token away from the session path."""
    fake = jwt.encode(
        {"iss": "etic-members-sso", "aud": "cave", "sub": "x", "iat": 1, "exp": 2**31},
        INTERNAL_SECRET,
        algorithm="HS256",
    )
    with pytest.raises(TokenVerificationError):
        verify_token(fake, settings)


def test_session_style_token_refused_on_ext_api(client, make_member, make_app):
    app, secret = make_app()
    member = make_member()
    # An admin-session-shaped token (right signature for sessions, wrong API).
    session_token = jwt.encode(
        {
            "iss": "etic-members",
            "aud": "etic-admin",
            "sub": member.google_sub,
            "email": member.email,
            "email_verified": True,
            "iat": int(time.time()),
            "exp": int(time.time()) + 600,
        },
        SESSION_SECRET,
        algorithm="HS256",
    )
    resp = client.get(
        "/api/ext/v1/me",
        headers={**app_headers(app, secret), "Authorization": f"Bearer {session_token}"},
    )
    assert resp.status_code == 401


def test_ext_api_refuses_token_in_query_string(client, make_member, make_app):
    app, secret = make_app()
    _member, token = _get_token(client, make_member, app, secret)
    resp = client.get(
        f"/api/ext/v1/me?access_token={token}",
        headers={**app_headers(app, secret), "Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 401


def test_ext_me_requires_app_credentials_even_with_valid_token(client, make_member, make_app):
    app, secret = make_app()
    _member, token = _get_token(client, make_member, app, secret)
    resp = client.get("/api/ext/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 401


# --- Missing signing key: a named 500, never a silent "inactive" ---------------------


def test_mint_requires_internal_secret(monkeypatch, make_member, make_app):
    app, _secret = make_app()
    member = make_member()
    monkeypatch.setattr(settings, "INTERNAL_JWT_SECRET", "")
    with pytest.raises(app_tokens.InternalSecretUnavailable):
        app_tokens.mint_app_token(member, app, settings, token_version=1)


def test_exchange_without_internal_secret_is_server_misconfigured(
    monkeypatch, make_member, make_app, client
):
    app, secret = make_app()
    code = obtain_code(client, make_member())
    monkeypatch.setattr(settings, "INTERNAL_JWT_SECRET", "")
    resp = redeem(client, app, secret, code)
    assert resp.status_code == 500
    assert resp.json()["error"]["code"] == "server_misconfigured"
    # Nothing was consumed: the code is still redeemable once the key is back.
    monkeypatch.setattr(settings, "INTERNAL_JWT_SECRET", INTERNAL_SECRET)
    assert redeem(client, app, secret, code).status_code == 200


def test_introspect_without_internal_secret_is_server_misconfigured(
    monkeypatch, make_member, make_app, client
):
    """An operator's mistake must not read as "session revoked" on the satellite side."""
    app, secret = make_app()
    _member, token = _get_token(client, make_member, app, secret)
    monkeypatch.setattr(settings, "INTERNAL_JWT_SECRET", "change-me")
    resp = introspect(client, app, secret, token)
    assert resp.status_code == 500
    assert resp.json()["error"]["code"] == "server_misconfigured"
    assert _failure_reasons("sso.introspection_failed") == []


def test_ext_me_without_internal_secret_is_server_misconfigured(
    monkeypatch, make_member, make_app, client
):
    """Same resolver, same answer: a missing key is the named 500, not a 401 that would
    send every user of the satellite back through the login."""
    app, secret = make_app()
    _member, token = _get_token(client, make_member, app, secret)
    monkeypatch.setattr(settings, "INTERNAL_JWT_SECRET", "change-me")
    resp = _ext_me(client, app, secret, token)
    assert resp.status_code == 500
    assert resp.json()["error"]["code"] == "server_misconfigured"


# --- Hard-deleted member, deleted application: the schema's cascades ------------------


def _members_admin(make_member, grant_permission):
    grant_permission("membres_admin", "eticmembers.members.manage")
    return make_member(groups=["membres_admin"])


def _sso_rows(**filters) -> tuple[int, int]:
    """``(authorization codes, refresh tokens)`` matching ``filters``."""
    session = SessionLocal()
    try:
        return (
            session.query(SsoAuthorizationCode).filter_by(**filters).count(),
            session.query(SsoRefreshToken).filter_by(**filters).count(),
        )
    finally:
        session.close()


def test_hard_deleted_member_cascades_sso_rows_and_every_token_dies(
    client, make_member, make_app, grant_permission
):
    """``DELETE /members/{id}`` is a hard delete: with the foreign keys enforced (SQLite
    here as PostgreSQL in production) the member's codes and refresh-token families go with
    the row, and everything issued before — a code not yet redeemed, a refresh token, an
    access token — is refused afterwards; the journal keeps its rows, detached from the
    vanished actor."""
    app, secret = make_app()
    admin = _members_admin(make_member, grant_permission)
    member = make_member()
    pending_code = obtain_code(client, member)
    body = redeem(client, app, secret, obtain_code(client, member)).json()
    assert introspect(client, app, secret, body["access_token"]).json()["active"] is True
    assert _sso_rows(member_id=member.id) == (2, 1)

    resp = client.delete(
        f"/api/v1/members/{member.id}", headers=auth_headers(admin.google_sub, admin.email)
    )
    assert resp.status_code == 204, resp.text
    assert _sso_rows(member_id=member.id) == (0, 0)
    session = SessionLocal()
    try:
        issued = session.query(Log).filter_by(action="sso.token_issued").one()
        assert issued.actor_member_id is None and issued.application_id == app.id
    finally:
        session.close()

    resp = redeem(client, app, secret, pending_code)
    assert resp.status_code == 400 and resp.json()["error"]["code"] == "invalid_grant"
    resp = client.post(
        "/api/ext/v1/sso/token",
        json={"grant_type": "refresh_token", "refresh_token": body["refresh_token"]},
        headers=app_headers(app, secret),
    )
    assert resp.status_code == 400 and resp.json()["error"]["code"] == "invalid_grant"
    assert introspect(client, app, secret, body["access_token"]).json() == {"active": False}
    assert _failure_reasons("sso.token_exchange_failed") == ["code_unknown_or_reused"]
    assert _failure_reasons("sso.refresh_failed") == ["refresh_unknown"]
    assert _failure_reasons("sso.introspection_failed") == ["member_missing"]


def test_deleting_an_application_row_cascades_its_sso_rows_only(client, make_member, make_app):
    """Applications are revoked, never deleted, through the API; should an operator drop
    the row anyway, the schema copes: its codes and refresh tokens cascade, another
    application's rows are untouched, and the journal keeps its rows with
    ``application_id`` set to NULL."""
    app, secret = make_app()
    other, other_secret = make_app("autreapp")
    member = make_member()
    obtain_code(client, member)  # pending, for cave
    assert redeem(client, app, secret, obtain_code(client, member)).status_code == 200
    assert (
        redeem(
            client, other, other_secret, obtain_code(client, member, app_code="autreapp")
        ).status_code
        == 200
    )
    assert _sso_rows(application_id=app.id) == (2, 1)

    session = SessionLocal()
    try:
        session.delete(session.get(Application, app.id))
        session.commit()
        journal = session.query(Log).filter_by(resource_id=app.id).all()
        assert journal and all(log.application_id is None for log in journal)
        assert all(
            log.application_id == other.id
            for log in session.query(Log).filter_by(resource_id=other.id).all()
        )
    finally:
        session.close()
    assert _sso_rows(application_id=app.id) == (0, 0)
    assert _sso_rows(application_id=other.id) == (1, 1)
    # The surviving satellite is unaffected.
    code = obtain_code(client, member, app_code="autreapp")
    assert redeem(client, other, other_secret, code).status_code == 200


# --- Audit of failed exchanges: every reason, never the code ----------------------------


def _exchange_failures() -> list[Log]:
    session = SessionLocal()
    try:
        return (
            session.query(Log)
            .filter_by(action="sso.token_exchange_failed")
            .order_by(Log.created_at)
            .all()
        )
    finally:
        session.close()


def assert_journal_holds_none_of(logs: list[Log], *secrets: str) -> None:
    """No journal value may carry even a prefix of a code, a token or an application
    secret — the hashes are what the tables hold, the journal must not undo that."""
    for log in logs:
        dumped = json.dumps([log.old_value, log.new_value])
        for secret in secrets:
            assert secret and secret[:8] not in dumped, (log.action, log.new_value)


ALT_REDIRECT = "https://cave.etic-insa.com/alt/callback"


@pytest.mark.parametrize(
    "reason",
    [
        "code_unknown_or_reused",
        "code_expired",
        "redirect_uri_mismatch",
        "code_for_other_application",
        "sso_disabled",
        "token_version_mismatch",
        "pkce_mismatch",
    ],
)
def test_every_exchange_failure_is_audited_with_its_reason_and_without_the_code(
    client, make_member, make_app, reason
):
    """The caller only ever sees ``invalid_grant``; the journal has the reason, the calling
    application, and never the code itself (nor a prefix of it)."""
    app, secret = make_app(redirect_uris=[REDIRECT, ALT_REDIRECT])
    member = make_member()
    caller, caller_secret = app, secret
    redeem_kwargs: dict[str, str] = {}

    if reason == "pkce_mismatch":
        code, _verifier = _pkce_code(client, member)
        redeem_kwargs["code_verifier"], _challenge = pkce_pair()
    else:
        code = obtain_code(client, member)
    if reason == "code_unknown_or_reused":
        assert redeem(client, app, secret, code).status_code == 200
    elif reason == "code_expired":
        session = SessionLocal()
        try:
            session.query(SsoAuthorizationCode).one().expires_at = datetime.now(UTC) - timedelta(
                seconds=5
            )
            session.commit()
        finally:
            session.close()
    elif reason == "redirect_uri_mismatch":
        redeem_kwargs["redirect_uri"] = ALT_REDIRECT
    elif reason == "code_for_other_application":
        caller, caller_secret = make_app("autreapp")
    elif reason == "sso_disabled":
        session = SessionLocal()
        try:
            session.get(Application, app.id).sso_enabled = False
            session.commit()
        finally:
            session.close()
    elif reason == "token_version_mismatch":
        _logout(client, member)

    resp = redeem(client, caller, caller_secret, code, **redeem_kwargs)
    assert resp.status_code == 400, resp.text
    assert resp.json()["error"]["code"] == "invalid_grant"

    (entry,) = _exchange_failures()
    assert entry.new_value["reason"] == reason
    assert entry.application_id == caller.id and entry.resource_id == caller.id
    assert entry.resource_type == "application"
    assert_journal_holds_none_of([entry], code, secret, caller_secret)


# --- Introspection failures are deduplicated ----------------------------------------------


def test_introspection_failures_are_deduplicated_per_app_and_reason(client, make_member, make_app):
    """A satellite re-introspects a dead token on every poll: one journal row per
    (application, reason) inside the window, not one per call — but another application's
    polls, and a distinct reason, are each traced."""
    app, secret = make_app()
    other, other_secret = make_app("autreapp")
    for _ in range(3):
        assert introspect(client, app, secret, "not-a-jwt").json() == {"active": False}
    session = SessionLocal()
    try:
        (entry,) = session.query(Log).filter_by(action="sso.introspection_failed").all()
        assert entry.new_value == {"reason": "token_invalid"}
        assert entry.application_id == app.id and entry.actor_member_id is None
    finally:
        session.close()

    introspect(client, other, other_secret, "not-a-jwt")
    member, token = _get_token(client, make_member, app, secret)
    _set_token_version(member.id, 7)
    introspect(client, app, secret, token)
    introspect(client, app, secret, token)
    session = SessionLocal()
    try:
        entries = (
            session.query(Log)
            .filter_by(action="sso.introspection_failed")
            .order_by(Log.created_at)
            .all()
        )
        assert [(e.application_id, e.new_value["reason"]) for e in entries] == [
            (app.id, "token_invalid"),
            (other.id, "token_invalid"),
            (app.id, "token_version_mismatch"),
        ]
    finally:
        session.close()


# --- Rate limiting: the 429 itself -------------------------------------------------------


def test_exchange_rate_limit_response_carries_retry_after_and_the_error_envelope(client, make_app):
    """A satellite that hits the cap must be told how long to wait, in the header RFC 6585
    prescribes AND in the usual error envelope its client code already parses."""
    app, _secret = make_app()
    rule = _RATE_LIMIT_RULES["/api/ext/v1/sso/token"]
    for _ in range(rule.per_ip):
        assert redeem(client, app, "wrong-secret", "no-such-code").status_code == 401
    resp = redeem(client, app, "wrong-secret", "no-such-code")
    assert resp.status_code == 429
    retry_after = int(resp.headers["Retry-After"])
    assert 1 <= retry_after <= rule.window_seconds + 1
    assert resp.json() == {
        "error": {
            "code": "rate_limited",
            "message": "Trop de tentatives. Réessayez dans quelques instants.",
            "details": {"retry_after_seconds": retry_after},
        }
    }
    # The limiter sits under the security-headers middleware: a 429 is not cacheable either.
    assert resp.headers["cache-control"] == "no-store"
