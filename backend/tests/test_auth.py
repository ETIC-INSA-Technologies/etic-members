"""Authentication tests (cahier §22.1, §22.4)."""

from __future__ import annotations

import base64
import json
import time

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from jwt.algorithms import RSAAlgorithm

from app.api.v1 import auth as auth_api
from app.auth import google
from app.auth import session as session_module
from app.auth.google import GoogleIdentity, TokenVerificationError, verify_google_id_token
from app.auth.session import (
    SessionSecretUnavailable,
    bump_token_version,
    check_token_version,
    is_session_token,
    mint_session_token,
    verify_session_token,
)
from app.auth.tokens import verify_token
from app.core.config import (
    Settings,
    StartupConfigurationError,
    check_startup_configuration,
    settings,
)
from app.core.db import SessionLocal
from app.models import Member
from app.services import members as members_service
from tests.conftest import SSO_SESSION_SECRET, auth_headers, mock_token

# --------------------------------------------------------------------------- #
# Mock-auth path (via HTTP), the mode used for local dev & the rest of tests.  #
# --------------------------------------------------------------------------- #


def test_missing_token_is_401(client):
    resp = client.get("/api/v1/me")
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "unauthenticated"


def test_unknown_account_is_404(client):
    resp = client.get("/api/v1/me", headers=auth_headers("nobody", "nobody@etic-insa.com"))
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "not_found"


def test_disabled_member_is_403(client, make_member):
    m = make_member(status="disabled")
    resp = client.get("/api/v1/me", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "forbidden"


def test_email_not_verified_is_refused(client, make_member):
    m = make_member()
    headers = auth_headers(m.google_sub, m.email, email_verified=False)
    resp = client.get("/api/v1/me", headers=headers)
    assert resp.status_code == 401


def test_expired_mock_token_is_refused(client, make_member):
    m = make_member()
    headers = auth_headers(m.google_sub, m.email, exp=int(time.time()) - 10)
    resp = client.get("/api/v1/me", headers=headers)
    assert resp.status_code == 401


def test_token_in_url_is_refused(client, make_member):
    m = make_member()
    resp = client.get(
        "/api/v1/me",
        params={"access_token": mock_token(m.google_sub, m.email)},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 401


def test_me_shape(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.profile.read")
    m = make_member(groups=["membre"])
    resp = client.get("/api/v1/me", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 200
    body = resp.json()
    assert body["member_id"] == str(m.id)
    assert body["google_sub"] == m.google_sub
    assert body["email"] == m.email
    assert body["status"] == "active"
    assert body["groups"] == ["membre"]
    assert body["permissions"] == ["eticmembers.profile.read"]
    assert body["is_superadmin"] is False
    # exact key set per cahier §11.3, plus role/account_type: the sidebar shows the
    # connected user's display label, which is the role for a functional account.
    assert set(body) == {
        "member_id",
        "google_sub",
        "email",
        "account_type",
        "status",
        "groups",
        "permissions",
        "is_superadmin",
        # Interface preferences (theme): served whatever the permissions, never personal data.
        "preferences",
        "profile",
    }
    # The personal data sits in `profile`, served only with `eticmembers.profile.read`.
    assert set(body["profile"]) == {
        "gender",
        "first_name",
        "last_name",
        "role",
        "phone",
        "birth_date",
        "notes",
        "profile_picture_url",
    }


def test_me_omits_profile_without_profile_read(client, make_member):
    """Without `profile.read`, the personal block is absent from the payload itself — the
    limit is enforced server-side, not by hiding fields in the UI. Identity and rights stay
    readable so the SPA can still boot and explain the situation."""
    m = make_member(groups=[])
    resp = client.get("/api/v1/me", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 200
    body = resp.json()
    assert body["profile"] is None
    assert body["permissions"] == []
    # No personal field leaks at the top level either.
    for leaked in ("first_name", "last_name", "phone", "birth_date", "gender", "notes"):
        assert leaked not in body


def test_me_serves_profile_with_members_read(client, make_member, grant_permission):
    """`members.read` is strictly broader than `profile.read`: an admin must not be locked
    out of their own profile just because they lack the self permission."""
    grant_permission("staff", "eticmembers.members.read")
    m = make_member(groups=["staff"], first_name="Ada")
    resp = client.get("/api/v1/me", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 200
    assert resp.json()["profile"]["first_name"] == "Ada"


def test_me_groups_and_permissions_endpoints(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.profile.read")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    g = client.get("/api/v1/me/groups", headers=h).json()
    assert g["member_id"] == str(m.id)
    assert g["groups"][0]["code"] == "membre"

    p = client.get("/api/v1/me/permissions", headers=h).json()
    assert p["permissions"] == ["eticmembers.profile.read"]


# --------------------------------------------------------------------------- #
# Real Google verification path (unit tests with a locally-signed token).      #
# --------------------------------------------------------------------------- #


@pytest.fixture(scope="module")
def rsa_keypair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private_pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode()
    public_pem = (
        key.public_key()
        .public_bytes(
            serialization.Encoding.PEM,
            serialization.PublicFormat.SubjectPublicKeyInfo,
        )
        .decode()
    )
    return private_pem, public_pem


@pytest.fixture(autouse=True)
def _inject_jwks(rsa_keypair):
    """Load the test public key into the Google JWKS cache so no network call happens."""
    _, public_pem = rsa_keypair
    public_key = serialization.load_pem_public_key(public_pem.encode())
    jwk_dict = RSAAlgorithm.to_jwk(public_key, as_dict=True)
    jwk_dict["alg"] = "RS256"
    jwk_dict["kid"] = "testkid"
    google._jwks_cache["keys"] = [jwk_dict]
    google._jwks_cache["fetched_at"] = time.time()
    yield
    google._jwks_cache["keys"] = None
    google._jwks_cache["fetched_at"] = 0.0


def _sign(private_pem: str, claims: dict) -> str:
    return jwt.encode(claims, private_pem, algorithm="RS256", headers={"kid": "testkid"})


def _base_claims() -> dict:
    now = int(time.time())
    return {
        "iss": "https://accounts.google.com",
        "aud": settings.GOOGLE_CLIENT_ID,
        "sub": "google-sub-123",
        "email": "jean@etic-insa.com",
        "email_verified": True,
        "iat": now,
        "exp": now + 3600,
    }


def test_google_valid_token(rsa_keypair):
    private_pem, _ = rsa_keypair
    identity = verify_google_id_token(_sign(private_pem, _base_claims()), settings)
    assert identity.sub == "google-sub-123"
    assert identity.email == "jean@etic-insa.com"


def test_google_token_with_at_hash_accepted(rsa_keypair):
    """Real Google authorization-code ID tokens carry an ``at_hash`` claim. We only
    consume the ID token (never the access token), so verification must not reject it
    with "No access_token provided to compare against at_hash claim." (regression)."""
    private_pem, _ = rsa_keypair
    claims = _base_claims() | {"at_hash": "some-access-token-hash"}
    identity = verify_google_id_token(_sign(private_pem, claims), settings)
    assert identity.sub == "google-sub-123"


def test_google_wrong_audience_refused(rsa_keypair):
    private_pem, _ = rsa_keypair
    claims = _base_claims() | {"aud": "some-other-client"}
    with pytest.raises(TokenVerificationError):
        verify_google_id_token(_sign(private_pem, claims), settings)


def test_google_expired_refused(rsa_keypair):
    private_pem, _ = rsa_keypair
    now = int(time.time())
    claims = _base_claims() | {"iat": now - 7200, "exp": now - 3600}
    with pytest.raises(TokenVerificationError):
        verify_google_id_token(_sign(private_pem, claims), settings)


def test_google_email_not_verified_refused(rsa_keypair):
    private_pem, _ = rsa_keypair
    claims = _base_claims() | {"email_verified": False}
    with pytest.raises(TokenVerificationError):
        verify_google_id_token(_sign(private_pem, claims), settings)


def test_google_access_token_shape_refused():
    """An opaque access token (not a JWT) must be refused as an unexpected token type."""
    with pytest.raises(TokenVerificationError):
        verify_google_id_token("ya29.a0AfH-not-a-jwt-opaque-token", settings)


def test_google_wrong_issuer_refused(rsa_keypair):
    private_pem, _ = rsa_keypair
    claims = _base_claims() | {"iss": "https://evil.example"}
    with pytest.raises(TokenVerificationError):
        verify_google_id_token(_sign(private_pem, claims), settings)


# --------------------------------------------------------------------------- #
# ETIC session tokens: the credential the frontend carries after login.        #
# --------------------------------------------------------------------------- #

# The suite-wide session key (conftest), not a second copy of it.
SESSION_SECRET = SSO_SESSION_SECRET


@pytest.fixture()
def session_secret(monkeypatch):
    monkeypatch.setattr(settings, "SESSION_SECRET", SESSION_SECRET)
    return SESSION_SECRET


def _identity() -> GoogleIdentity:
    return GoogleIdentity(
        sub="google-sub-123",
        email="jean@etic-insa.com",
        email_verified=True,
        first_name="Jean",
        last_name="Dupont",
        picture="https://lh3.googleusercontent.com/photo",
    )


def test_session_token_round_trip(session_secret):
    token, expires_in = mint_session_token(_identity(), settings)
    assert expires_in == settings.SESSION_TOKEN_TTL_SECONDS

    identity = verify_session_token(token, settings)
    assert identity.sub == "google-sub-123"
    assert identity.email == "jean@etic-insa.com"
    assert identity.email_verified is True
    assert identity.first_name == "Jean"
    assert identity.last_name == "Dupont"


def test_remember_me_extends_the_session(session_secret):
    _, short = mint_session_token(_identity(), settings, remember_me=False)
    _, long = mint_session_token(_identity(), settings, remember_me=True)
    assert short == 2 * 3600
    assert long == 30 * 24 * 3600


def test_expired_session_token_refused(session_secret, monkeypatch):
    monkeypatch.setattr(settings, "SESSION_TOKEN_TTL_SECONDS", -10)
    token, _ = mint_session_token(_identity(), settings)
    with pytest.raises(TokenVerificationError):
        verify_session_token(token, settings)


def test_session_token_signed_with_another_secret_refused(session_secret):
    forged = jwt.encode(
        {
            "iss": session_module.ISSUER,
            "aud": session_module.AUDIENCE,
            "sub": "attacker",
            "email_verified": True,
            "iat": int(time.time()),
            "exp": int(time.time()) + 3600,
        },
        "not-the-real-secret-0123456789abcdef",
        algorithm="HS256",
    )
    with pytest.raises(TokenVerificationError):
        verify_session_token(forged, settings)


def test_session_token_with_alg_none_refused(session_secret):
    """`alg: none` must never bypass the signature check.

    Hand-assembled, as an attacker would craft it — no library involved on their side.
    """

    def _segment(payload: dict) -> str:
        raw = json.dumps(payload).encode("utf-8")
        return base64.urlsafe_b64encode(raw).decode("utf-8").rstrip("=")

    now = int(time.time())
    header = _segment({"alg": "none", "typ": "JWT"})
    claims = _segment(
        {
            "iss": session_module.ISSUER,
            "aud": session_module.AUDIENCE,
            "sub": "attacker",
            "email_verified": True,
            "iat": now,
            "exp": now + 3600,
        }
    )
    unsigned = f"{header}.{claims}."

    assert is_session_token(unsigned) is True  # it does reach our verifier…
    with pytest.raises(TokenVerificationError):  # …and our verifier rejects it.
        verify_session_token(unsigned, settings)


def test_session_token_with_unverified_email_refused(session_secret):
    identity = GoogleIdentity(sub="s", email="a@b.c", email_verified=False)
    token, _ = mint_session_token(identity, settings)
    with pytest.raises(TokenVerificationError):
        verify_session_token(token, settings)


def test_missing_session_secret_is_refused_not_crashed(monkeypatch, session_secret):
    token, _ = mint_session_token(_identity(), settings)
    monkeypatch.setattr(settings, "SESSION_SECRET", "")
    with pytest.raises(TokenVerificationError):
        verify_session_token(token, settings)


def test_placeholder_session_secret_refused_in_production(monkeypatch):
    monkeypatch.setattr(settings, "SESSION_SECRET", "change-me")
    monkeypatch.setattr(settings, "APP_ENV", "production")
    with pytest.raises(SessionSecretUnavailable):
        mint_session_token(_identity(), settings)


def test_placeholder_session_secret_refused_in_every_environment(monkeypatch):
    """Le placeholder est publié dans le dépôt : le refuser ne doit PAS dépendre d'APP_ENV.

    C'est le cœur de la faille n°2 — avant, il suffisait qu'APP_ENV soit absent ou mal
    orthographié chez l'hébergeur pour que `change-me` redevienne un secret de signature
    acceptable, donc pour que n'importe qui puisse forger la session du superadmin.
    """
    monkeypatch.setattr(settings, "SESSION_SECRET", "change-me")
    for env in ("development", "test", "production"):
        monkeypatch.setattr(settings, "APP_ENV", env)
        with pytest.raises(SessionSecretUnavailable):
            mint_session_token(_identity(), settings)


# --- Dispatch (auth/tokens.py) --------------------------------------------- #


def test_is_session_token_only_matches_our_issuer(session_secret, rsa_keypair):
    private_pem, _ = rsa_keypair
    token, _ = mint_session_token(_identity(), settings)
    assert is_session_token(token) is True
    assert is_session_token(_sign(private_pem, _base_claims())) is False
    assert is_session_token(mock_token("sub-1")) is False
    assert is_session_token("ya29.opaque-access-token") is False


def test_session_token_wins_dispatch_over_mock_mode(session_secret):
    """A token claiming our issuer is verified as a session token, never as a mock one."""
    token, _ = mint_session_token(_identity(), settings)
    assert verify_token(token, settings).sub == "google-sub-123"

    # Same claims, no valid signature: mock mode must not rescue it.
    forged = jwt.encode(
        {
            "iss": session_module.ISSUER,
            "aud": session_module.AUDIENCE,
            "sub": "attacker",
            "email_verified": True,
            "iat": int(time.time()),
            "exp": int(time.time()) + 3600,
        },
        "wrong-session-secret-0123456789abcdef",
        algorithm="HS256",
    )
    with pytest.raises(TokenVerificationError):
        verify_token(forged, settings)


def test_session_token_authenticates_a_real_request(client, make_member, session_secret):
    member = make_member(sub="google-sub-123", email="jean@etic-insa.com")
    token, _ = mint_session_token(_identity(), settings)
    resp = client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 200
    assert resp.json()["email"] == member.email


def test_disabled_member_refused_despite_valid_session(client, make_member, session_secret):
    """A 30-day session must not outlive the member being disabled."""
    make_member(sub="google-sub-123", email="jean@etic-insa.com", status="disabled")
    token, _ = mint_session_token(_identity(), settings, remember_me=True)
    resp = client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 403


def test_disabling_ends_the_open_session_with_a_401(client, make_member, session_secret):
    """The session open when the member is disabled gets a 401, not a 403: the admin then
    ends it (« Session expirée »), whichever path disabled them — a 403 left it stuck."""
    member = make_member(sub="google-sub-123", email="jean@etic-insa.com")
    token, _ = mint_session_token(_identity(), settings, remember_me=True)
    headers = {"Authorization": f"Bearer {token}"}
    assert client.get("/api/v1/me", headers=headers).status_code == 200

    session = SessionLocal()
    try:
        members_service.set_status(session, session.get(Member, member.id), "disabled")
        session.commit()
    finally:
        session.close()

    resp = client.get("/api/v1/me", headers=headers)
    assert resp.status_code == 401, resp.text


# --------------------------------------------------------------------------- #
# The full login loop: POST /auth/google/token -> session token -> GET /me.    #
# --------------------------------------------------------------------------- #


class _FakeGoogleResponse:
    status_code = 200

    @staticmethod
    def json() -> dict:
        return {"id_token": "google-id-token-we-never-hand-back"}


@pytest.fixture()
def google_login(monkeypatch, session_secret):
    """Put the login endpoint in `google` mode with Google's two network calls stubbed."""
    monkeypatch.setattr(settings, "AUTH_MODE", "google")
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_SECRET", "test-client-secret")
    monkeypatch.setattr(auth_api.httpx, "post", lambda *a, **kw: _FakeGoogleResponse())
    monkeypatch.setattr(auth_api, "verify_google_id_token", lambda token, settings: _identity())


def _login(client, *, remember_me: bool):
    return client.post(
        "/api/v1/auth/google/token",
        json={
            "code": "auth-code",
            "code_verifier": "pkce-verifier",
            "redirect_uri": "https://admin.etic-insa.com/auth/callback",
            "remember_me": remember_me,
        },
    )


def test_login_returns_a_session_token_not_googles(client, google_login):
    resp = _login(client, remember_me=False)
    assert resp.status_code == 200
    body = resp.json()

    assert body["token_type"] == "Bearer"
    assert body["expires_in"] == 2 * 3600
    assert "id_token" not in body
    assert body["access_token"] != "google-id-token-we-never-hand-back"
    assert is_session_token(body["access_token"])


def test_login_with_remember_me_lasts_thirty_days(client, google_login, make_member):
    make_member(sub="google-sub-123", email="jean@etic-insa.com")

    resp = _login(client, remember_me=True)
    assert resp.status_code == 200
    assert resp.json()["expires_in"] == 30 * 24 * 3600

    # The token the login handed us really authenticates a subsequent request.
    token = resp.json()["access_token"]
    me = client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json()["email"] == "jean@etic-insa.com"


def test_login_defaults_to_the_short_session(client, google_login):
    """remember_me is opt-in: omitting it must not silently grant 30 days."""
    resp = client.post(
        "/api/v1/auth/google/token",
        json={
            "code": "auth-code",
            "code_verifier": "pkce-verifier",
            "redirect_uri": "https://admin.etic-insa.com/auth/callback",
        },
    )
    assert resp.status_code == 200
    assert resp.json()["expires_in"] == 2 * 3600


def test_login_refuses_an_id_token_google_should_not_have_issued(client, google_login, monkeypatch):
    def _reject(token, settings):
        raise TokenVerificationError("Domaine Google non autorisé.")

    monkeypatch.setattr(auth_api, "verify_google_id_token", _reject)
    resp = _login(client, remember_me=False)
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "oauth_exchange_failed"


def test_login_without_a_session_secret_is_a_server_error(client, google_login, monkeypatch):
    """Misconfiguration must surface as a 500, never as a session signed with ''."""
    monkeypatch.setattr(settings, "SESSION_SECRET", "")
    resp = _login(client, remember_me=False)
    assert resp.status_code == 500
    assert resp.json()["error"]["code"] == "server_misconfigured"


# --- PATCH /me (self-profile edit) --------------------------------------------


def test_patch_me_updates_own_phone(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.profile.update")
    grant_permission("membre", "eticmembers.profile.read")
    m = make_member(groups=["membre"])

    resp = client.patch(
        "/api/v1/me",
        json={"phone": "06 12 34 56 78"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 200
    # Normalised to E.164 by the shared phone validator.
    assert resp.json()["profile"]["phone"] == "+33612345678"


def test_patch_me_requires_profile_update(client, make_member):
    m = make_member()
    resp = client.patch(
        "/api/v1/me", json={"phone": "0612345678"}, headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["required_permission"] == "eticmembers.profile.update"


def test_patch_me_person_fills_profile_fields(client, make_member, grant_permission):
    """A person completes their own civility, name, phone and birth date — the exact payload
    the profile-completion dialog sends."""
    grant_permission("membre", "eticmembers.profile.update")
    grant_permission("membre", "eticmembers.profile.read")
    m = make_member(groups=["membre"])

    resp = client.patch(
        "/api/v1/me",
        json={
            "gender": "female",
            "first_name": "Ada",
            "last_name": "Lovelace",
            "phone": "06 12 34 56 78",
            "birth_date": "2003-05-14",
        },
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["profile"]["gender"] == "female"
    assert body["profile"]["first_name"] == "Ada"
    assert body["profile"]["last_name"] == "Lovelace"
    assert body["profile"]["phone"] == "+33612345678"
    assert body["profile"]["birth_date"] == "2003-05-14"


def test_patch_me_rejects_non_whitelisted_fields(client, make_member, grant_permission):
    """Only the self-editable fields are reachable: an attempt to raise one's own privileges
    or change identity through PATCH /me is rejected outright (extra="forbid"), never
    silently applied."""
    grant_permission("membre", "eticmembers.profile.update")
    grant_permission("membre", "eticmembers.profile.read")
    m = make_member(groups=["membre"], status="active")

    resp = client.patch(
        "/api/v1/me",
        json={
            "phone": "0612345678",
            "email": "attacker@evil.com",
            "status": "disabled",
            "account_type": "functional",
            "is_superadmin": True,
        },
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 422

    # Nothing was applied — not even the legitimate phone in the same payload.
    body = client.get("/api/v1/me", headers=auth_headers(m.google_sub, m.email)).json()
    assert body["email"] == m.email
    assert body["status"] == "active"
    assert body["account_type"] == "person"
    assert body["profile"]["phone"] is None
    assert body["is_superadmin"] is False


def test_patch_me_functional_fills_role(client, make_member, grant_permission):
    """A functional account's only self-editable field is its role (its display label)."""
    grant_permission("membre", "eticmembers.profile.update")
    grant_permission("membre", "eticmembers.profile.read")
    m = make_member(groups=["membre"], account_type="functional")

    resp = client.patch(
        "/api/v1/me",
        json={"role": "Responsable DSI"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 200
    assert resp.json()["profile"]["role"] == "Responsable DSI"


def test_patch_me_ignores_foreign_type_fields(client, make_member, grant_permission):
    """Fields of the other account type are ignored: a person cannot set `role`, a
    functional account cannot set person fields."""
    grant_permission("membre", "eticmembers.profile.update")
    grant_permission("membre", "eticmembers.profile.read")
    person = make_member(groups=["membre"])
    functional = make_member(groups=["membre"], account_type="functional")

    resp = client.patch(
        "/api/v1/me",
        json={"role": "Président"},
        headers=auth_headers(person.google_sub, person.email),
    )
    assert resp.status_code == 200
    assert resp.json()["profile"]["role"] is None

    resp = client.patch(
        "/api/v1/me",
        json={"first_name": "Sneaky", "phone": "0612345678"},
        headers=auth_headers(functional.google_sub, functional.email),
    )
    assert resp.status_code == 200
    assert resp.json()["profile"]["phone"] is None
    assert resp.json()["profile"]["first_name"] != "Sneaky"


def test_patch_me_updates_own_notes(client, make_member, grant_permission):
    """The free-form note is self-editable for both account types (it belongs to neither
    exclusively), unlike the person/functional fields above."""
    grant_permission("membre", "eticmembers.profile.update")
    grant_permission("membre", "eticmembers.profile.read")
    person = make_member(groups=["membre"])
    functional = make_member(groups=["membre"], account_type="functional")

    for m in (person, functional):
        resp = client.patch(
            "/api/v1/me",
            json={"notes": "Disponible le mardi soir."},
            headers=auth_headers(m.google_sub, m.email),
        )
        assert resp.status_code == 200
        assert resp.json()["profile"]["notes"] == "Disponible le mardi soir."


def test_patch_me_rejects_notes_too_long(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.profile.update")
    grant_permission("membre", "eticmembers.profile.read")
    m = make_member(groups=["membre"])

    resp = client.patch(
        "/api/v1/me",
        json={"notes": "x" * 801},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 422


def test_patch_me_rejects_invalid_phone(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.profile.update")
    grant_permission("membre", "eticmembers.profile.read")
    m = make_member(groups=["membre"])

    resp = client.patch(
        "/api/v1/me", json={"phone": "not-a-phone"}, headers=auth_headers(m.google_sub, m.email)
    )
    assert resp.status_code == 422


def test_patch_me_rejects_an_empty_gender(client, make_member, grant_permission):
    """An empty string is not a civility, and must not slip through unvalidated: it would
    reach the column's CHECK constraint and surface as a 500. Clearing the field is done
    with an explicit null (below), never with ""."""
    grant_permission("membre", "eticmembers.profile.update")
    grant_permission("membre", "eticmembers.profile.read")
    m = make_member(groups=["membre"])
    h = auth_headers(m.google_sub, m.email)

    assert client.patch("/api/v1/me", json={"gender": ""}, headers=h).status_code == 422
    assert client.patch("/api/v1/me", json={"gender": "licorne"}, headers=h).status_code == 422

    resp = client.patch("/api/v1/me", json={"gender": None}, headers=h)
    assert resp.status_code == 200
    assert resp.json()["profile"]["gender"] is None


# --------------------------------------------------------------------------- #
# Garde de démarrage (faille n°2) : refuser de démarrer plutôt que de démarrer  #
# forgeable. Aucun de ces contrôles ne doit dépendre d'APP_ENV.                 #
# --------------------------------------------------------------------------- #


def _valid_settings(**overrides) -> Settings:
    """Settings minimalement valides, sans lire .env ni l'environnement du processus."""
    base = {
        "APP_ENV": "production",
        "SESSION_SECRET": "a" * 64,
        "INTERNAL_JWT_SECRET": "b" * 64,
        "GOOGLE_CLIENT_ID": "id",
        "GOOGLE_CLIENT_SECRET": "secret",
        "ALLOWED_ORIGINS": "https://admin.etic-insa.com",
        "API_PUBLIC_URL": "https://auth.etic-insa.com",
        # Sous-réseau de Traefik : avec le défaut 127.0.0.1, la production avertit.
        "FORWARDED_ALLOW_IPS": "10.0.1.0/24",
        "AUTH_MODE": "google",
        # Stockage des sauvegardes configuré : en production, son absence est un avertissement.
        "BACKUP_S3_ENDPOINT_URL": "https://s3.example.test/",
        "BACKUP_S3_BUCKET": "etic-data-backups",
        "BACKUP_S3_ACCESS_KEY_ID": "key",
        "BACKUP_S3_SECRET_ACCESS_KEY": "secret",
        "BACKUP_S3_ENCRYPTION_KEY": "c" * 64,
    }
    return Settings(_env_file=None, **(base | overrides))


def test_startup_accepts_a_correct_configuration():
    assert check_startup_configuration(_valid_settings()) == []


def test_startup_warns_without_backup_storage_in_production():
    """Sans bucket S3, il n'existe AUCUNE sauvegarde : l'API le dit au démarrage plutôt que
    de laisser découvrir le vide un jour de sinistre."""
    warnings = check_startup_configuration(_valid_settings(BACKUP_S3_BUCKET=""))
    assert any("BACKUP_S3_BUCKET" in w for w in warnings)
    # Hors production (dev local), aucun bruit.
    assert (
        check_startup_configuration(_valid_settings(APP_ENV="development", BACKUP_S3_BUCKET=""))
        == []
    )


def test_startup_warns_on_an_inoperative_backup_storage_configuration():
    """Bucket renseigné mais clé de chiffrement absente : rien ne partira — à dire d'emblée."""
    warnings = check_startup_configuration(_valid_settings(BACKUP_S3_ENCRYPTION_KEY=""))
    assert any("ENCRYPTION_KEY" in w for w in warnings)


@pytest.mark.parametrize("env", ["development", "test", "production"])
def test_startup_refused_on_placeholder_secret(env):
    """Le secret publié dans .env.example fait échouer le démarrage dans TOUS les cas."""
    with pytest.raises(StartupConfigurationError) as exc:
        check_startup_configuration(_valid_settings(APP_ENV=env, SESSION_SECRET="change-me"))
    assert "SESSION_SECRET" in str(exc.value)


@pytest.mark.parametrize("env", ["development", "test", "production"])
def test_startup_refused_on_empty_secret(env):
    """Avec un secret vide, l'app démarrait, répondait à la sonde de santé… et personne ne pouvait
    se connecter. Un service qui ne peut pas remplir sa fonction refuse de démarrer."""
    with pytest.raises(StartupConfigurationError):
        check_startup_configuration(_valid_settings(APP_ENV=env, INTERNAL_JWT_SECRET=""))


def test_startup_refused_when_both_secrets_are_the_same():
    with pytest.raises(StartupConfigurationError):
        check_startup_configuration(
            _valid_settings(SESSION_SECRET="c" * 64, INTERNAL_JWT_SECRET="c" * 64)
        )


@pytest.mark.parametrize("env", ["development", "test", "production"])
def test_startup_refused_on_auto_enroll_without_hosted_domain(env):
    """Piège armé : AUTO_ENROLL sans `hd` fait de tout compte Google du monde un membre
    ACTIF — donc un porteur de code SSO valide pour tous les satellites, puisque « être
    membre actif » est la seule condition pour en obtenir un. Le mode de défaillance est
    silencieux (rien ne casse), d'où le refus de démarrer plutôt qu'un avertissement.
    """
    with pytest.raises(StartupConfigurationError) as exc:
        check_startup_configuration(
            _valid_settings(APP_ENV=env, AUTO_ENROLL=True, GOOGLE_ALLOWED_HOSTED_DOMAIN=None)
        )
    assert "AUTO_ENROLL" in str(exc.value)
    assert "GOOGLE_ALLOWED_HOSTED_DOMAIN" in str(exc.value)


def test_startup_accepts_auto_enroll_with_a_hosted_domain():
    """L'usage légitime : l'auto-inscription restreinte au Workspace de l'association."""
    assert (
        check_startup_configuration(
            _valid_settings(AUTO_ENROLL=True, GOOGLE_ALLOWED_HOSTED_DOMAIN="etic-insa.com")
        )
        == []
    )


def test_startup_refused_on_mock_auth_in_production():
    with pytest.raises(StartupConfigurationError):
        check_startup_configuration(_valid_settings(AUTH_MODE="mock"))


def test_startup_warns_on_a_short_secret():
    warnings = check_startup_configuration(_valid_settings(SESSION_SECRET="court"))
    assert any("SESSION_SECRET" in w for w in warnings)


def test_startup_refused_without_api_public_url_in_production():
    """Derrière Traefik, uvicorn ne voit que l'hôte interne : sans URL publique, l'URL de
    reprise du SSO pointerait vers le conteneur. En dev, l'URL vue par uvicorn est la bonne."""
    with pytest.raises(StartupConfigurationError, match="API_PUBLIC_URL"):
        check_startup_configuration(_valid_settings(API_PUBLIC_URL=""))
    assert (
        check_startup_configuration(
            _valid_settings(APP_ENV="development", API_PUBLIC_URL="", BACKUP_S3_BUCKET="")
        )
        == []
    )


def test_startup_error_says_what_to_put_in_api_public_url():
    """Nouvelle garde bloquante : le message doit donner la ligne à ajouter, pas seulement
    dire que ça ne va pas."""
    with pytest.raises(StartupConfigurationError) as exc:
        check_startup_configuration(_valid_settings(API_PUBLIC_URL=""))
    assert "API_PUBLIC_URL=https://auth.etic-insa.com" in str(exc.value)


def test_forwarded_allow_ips_defaults_to_loopback():
    """Même défaut que l'entrypoint (``${FORWARDED_ALLOW_IPS:-127.0.0.1}``)."""
    assert Settings(_env_file=None).FORWARDED_ALLOW_IPS == "127.0.0.1"


@pytest.mark.parametrize("value", ["*", "10.0.1.0/24, *"])
def test_startup_refused_on_wildcard_forwarded_allow_ips_in_production(value):
    """Faire confiance à tout le monde : n'importe quel client forge son IP (limiteur par IP,
    journal d'audit)."""
    with pytest.raises(StartupConfigurationError, match="FORWARDED_ALLOW_IPS"):
        check_startup_configuration(_valid_settings(FORWARDED_ALLOW_IPS=value))
    # Hors production (pas de Traefik), rien à dire.
    assert (
        check_startup_configuration(
            _valid_settings(APP_ENV="development", BACKUP_S3_BUCKET="", FORWARDED_ALLOW_IPS=value)
        )
        == []
    )


@pytest.mark.parametrize("value", ["", "127.0.0.1", "localhost", " 127.0.0.1 "])
def test_startup_warns_on_loopback_forwarded_allow_ips_in_production(value):
    """Derrière Traefik, le défaut fait du quota par IP un quota global : averti, pas refusé
    (un déploiement sans proxy reste légitime)."""
    warnings = check_startup_configuration(_valid_settings(FORWARDED_ALLOW_IPS=value))
    assert any(
        "FORWARDED_ALLOW_IPS" in w and "quota global" in w and "sous-réseau du proxy" in w
        for w in warnings
    )
    assert (
        check_startup_configuration(
            _valid_settings(APP_ENV="development", BACKUP_S3_BUCKET="", FORWARDED_ALLOW_IPS=value)
        )
        == []
    )


def test_startup_accepts_a_proxy_subnet_in_forwarded_allow_ips():
    assert (
        check_startup_configuration(_valid_settings(FORWARDED_ALLOW_IPS="10.0.1.0/24,127.0.0.1"))
        == []
    )


def test_startup_warns_when_api_and_spa_domains_differ():
    """Le cookie SSO est posé par l'API et rejoué depuis le SPA : sur deux domaines
    enregistrables distincts, c'est un cookie tiers, que les navigateurs bloquent."""
    warnings = check_startup_configuration(
        _valid_settings(API_PUBLIC_URL="https://auth.example.org")
    )
    assert any("cookie" in w and "example.org" in w for w in warnings)
    # Sous-domaines d'un même domaine enregistrable : rien à dire.
    assert check_startup_configuration(_valid_settings()) == []
    # Ports différents d'un même hôte (dev local) : même domaine.
    assert (
        check_startup_configuration(
            _valid_settings(
                APP_ENV="development",
                BACKUP_S3_BUCKET="",
                ALLOWED_ORIGINS="http://localhost:5173",
                API_PUBLIC_URL="http://localhost:8000",
            )
        )
        == []
    )


def test_app_env_default_is_production(monkeypatch):
    """Variable absente => l'environnement le plus strict. L'oubli doit FERMER les gardes."""
    monkeypatch.delenv("APP_ENV", raising=False)
    assert Settings(_env_file=None).is_production is True


def test_app_env_typo_is_refused_not_silently_non_production():
    """« produciton » ne doit PAS être compris comme « pas la production »."""
    with pytest.raises(ValueError, match="APP_ENV"):
        Settings(_env_file=None, APP_ENV="produciton")


def test_app_env_aliases_are_canonicalised():
    assert Settings(_env_file=None, APP_ENV="PROD").is_production is True
    assert Settings(_env_file=None, APP_ENV="Development").is_production is False


def test_lifespan_refuses_to_start_with_a_placeholder_secret(app, monkeypatch):
    """Bout en bout : uvicorn ne démarrera pas (le lifespan lève)."""
    from fastapi.testclient import TestClient

    monkeypatch.setattr(settings, "SESSION_SECRET", "change-me")
    with pytest.raises(StartupConfigurationError):  # noqa: PT012 — le lève dans le lifespan
        with TestClient(app):
            pass


# --------------------------------------------------------------------------- #
# Limitation de débit (faille n°1) : la connexion est le seul endpoint joignable #
# sans compte qui bloque un worker sur un appel réseau sortant.                 #
# --------------------------------------------------------------------------- #


def test_login_burst_is_rate_limited(client, google_login):
    """Une rafale sur /auth/google/token finit en 429 — enveloppe d'erreur standard.

    Sans cette garde, ~200 req/s avec un `code` bidon monopolisent les 40 workers du
    threadpool anyio, et comme le reste de l'API est synchrone aussi, c'est l'API ENTIÈRE
    qui tombe. Le code 429 « rate_limited » existait dans core/errors.py sans que rien ne
    le lève jamais.
    """
    statuses = [_login(client, remember_me=False).status_code for _ in range(15)]
    assert 429 in statuses

    limited = next(i for i, s in enumerate(statuses) if s == 429)
    assert limited >= 10  # les requêtes légitimes passent d'abord

    resp = _login(client, remember_me=False)
    assert resp.status_code == 429
    assert resp.json()["error"]["code"] == "rate_limited"
    assert resp.json()["error"]["details"]["retry_after_seconds"] >= 1
    assert int(resp.headers["Retry-After"]) >= 1


def test_forged_xff_does_not_open_a_fresh_quota(client, google_login):
    """La clé par IP est celle que le serveur ASGI voit (``scope["client"]``), jamais un
    X-Forwarded-For lu par nous : un client direct qui forge l'en-tête reste dans son
    quota. L'en-tête ne compte que s'il vient d'un proxy de confiance (FORWARDED_ALLOW_IPS),
    et c'est uvicorn qui réécrit l'IP dans ce cas — voir tests/test_main.py."""
    for _ in range(12):
        _login(client, remember_me=False)

    other = client.post(
        "/api/v1/auth/google/token",
        json={"code": "c", "code_verifier": "v", "redirect_uri": "https://x/cb"},
        headers={"X-Forwarded-For": "203.0.113.7"},
    )
    assert other.status_code == 429


def test_rate_limiter_ignores_unlimited_paths(client, make_member):
    """Les endpoints authentifiés et bon marché ne sont pas limités (pas de faux positif)."""
    m = make_member()
    headers = auth_headers(m.google_sub, m.email)
    for _ in range(30):
        assert client.get("/api/v1/me", headers=headers).status_code == 200


def test_api_responses_carry_a_strict_csp(client):
    """Faille n°4 : l'API ne rend aucun document, donc elle n'a rien à laisser charger."""
    resp = client.get("/api/health")
    csp = resp.headers["Content-Security-Policy"]
    assert "default-src 'none'" in csp
    assert "frame-ancestors 'none'" in csp


# --------------------------------------------------------------------------- #
# Révocation de session (faille n°3) : members.token_version + claim `tv`.      #
# --------------------------------------------------------------------------- #


def _reload(member: Member) -> Member:
    session = SessionLocal()
    try:
        fresh = session.get(Member, member.id)
        session.expunge(fresh)
        return fresh
    finally:
        session.close()


def test_session_token_carries_the_member_token_version(session_secret):
    token, _ = mint_session_token(_identity(), settings, token_version=7)
    assert jwt.decode(token, options={"verify_signature": False})["tv"] == 7


def test_check_token_version_accepts_the_current_generation(session_secret):
    token, _ = mint_session_token(_identity(), settings, token_version=3)
    check_token_version(token, 3, settings)  # ne lève pas


def test_check_token_version_refuses_a_revoked_generation(session_secret):
    """Le geste de révocation : le jeton reste parfaitement signé et non expiré, et
    pourtant il ne vaut plus rien."""
    token, _ = mint_session_token(_identity(), settings, remember_me=True, token_version=1)
    verify_session_token(token, settings)  # signature et exp toujours valides…
    with pytest.raises(TokenVerificationError):  # …mais la génération est périmée.
        check_token_version(token, 2, settings)


def test_legacy_token_without_tv_claim_is_treated_as_version_one(session_secret):
    """Les sessions émises avant cette évolution ne doivent pas être coupées au déploiement."""
    now = int(time.time())
    legacy = jwt.encode(
        {
            "iss": session_module.ISSUER,
            "aud": session_module.AUDIENCE,
            "sub": "google-sub-123",
            "email_verified": True,
            "iat": now,
            "exp": now + 3600,
        },
        SESSION_SECRET,
        algorithm="HS256",
    )
    check_token_version(legacy, 1, settings)  # ne lève pas
    with pytest.raises(TokenVerificationError):
        check_token_version(legacy, 2, settings)


def test_check_token_version_ignores_non_session_tokens(session_secret):
    """Un jeton mock/Google n'a pas de claim `tv` : il n'entre pas dans ce mécanisme."""
    check_token_version(mock_token("sub-1"), 42, settings)  # ne lève pas


def test_bump_token_version_invalidates_only_that_member(client, make_member, session_secret):
    victim = make_member(sub="google-sub-123", email="jean@etic-insa.com")
    other = make_member()

    session = SessionLocal()
    try:
        new_version = bump_token_version(session, session.get(Member, victim.id))
        session.commit()
    finally:
        session.close()

    assert new_version == 2
    assert _reload(other).token_version == 1

    stale, _ = mint_session_token(_identity(), settings, remember_me=True, token_version=1)
    with pytest.raises(TokenVerificationError):
        check_token_version(stale, _reload(victim).token_version, settings)


def test_login_mints_a_token_carrying_the_stored_version(client, google_login, make_member):
    """Après une révocation, le jeton émis au login suivant porte la NOUVELLE version —
    sinon se reconnecter serait impossible."""
    member = make_member(sub="google-sub-123", email="jean@etic-insa.com")
    session = SessionLocal()
    try:
        bump_token_version(session, session.get(Member, member.id))
        session.commit()
    finally:
        session.close()

    token = _login(client, remember_me=False).json()["access_token"]
    assert jwt.decode(token, options={"verify_signature": False})["tv"] == 2
    check_token_version(token, _reload(member).token_version, settings)  # ne lève pas


def test_logout_revokes_every_session_of_the_caller(client, make_member, session_secret):
    """Contrat figé : POST /api/v1/auth/logout -> 204, et tous les jetons du membre meurent.

    Jusqu'ici `logout()` était purement côté client : le jeton restait valide jusqu'à son
    `exp`, soit 30 jours avec « rester connecté ».
    """
    member = make_member(sub="google-sub-123", email="jean@etic-insa.com")
    token, _ = mint_session_token(_identity(), settings, remember_me=True, token_version=1)

    resp = client.post("/api/v1/auth/logout", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 204
    assert resp.content == b""

    assert _reload(member).token_version == 2
    # Le jeton de 30 jours qu'on tenait ne vaut plus rien : c'est ce que le point d'accroche
    # de deps.get_current_member vérifie à chaque requête.
    with pytest.raises(TokenVerificationError):
        check_token_version(token, _reload(member).token_version, settings)


def test_logout_with_a_revoked_session_revokes_nothing_more(client, make_member, session_secret):
    """A token already revoked still logs out (204, SSO cookie cleared) but cannot bump the
    version again: it would cut the member's newer sessions on other devices."""
    member = make_member(sub="google-sub-123", email="jean@etic-insa.com")
    stale, _ = mint_session_token(_identity(), settings, remember_me=True, token_version=1)
    assert (
        client.post("/api/v1/auth/logout", headers={"Authorization": f"Bearer {stale}"}).status_code
        == 204
    )
    assert _reload(member).token_version == 2

    resp = client.post("/api/v1/auth/logout", headers={"Authorization": f"Bearer {stale}"})
    assert resp.status_code == 204
    assert _reload(member).token_version == 2


def test_logout_requires_authentication(client):
    assert client.post("/api/v1/auth/logout").status_code == 401
