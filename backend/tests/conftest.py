"""Pytest fixtures: in-memory SQLite app + DB, mock-auth client helper.

Environment is configured *before* importing the app so the settings singleton picks up
the test DB and mock auth mode.
"""

from __future__ import annotations

import base64
import json
import os
import secrets
import uuid

# --- Configure environment BEFORE importing anything from app ----------------
os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault("AUTH_MODE", "mock")
os.environ.setdefault("DATABASE_URL", "sqlite://")
os.environ.setdefault("ALLOWED_ORIGINS", "")
os.environ.setdefault("GOOGLE_CLIENT_ID", "test-client-id")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import event  # noqa: E402

from app.auth import satellite  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.core.db import SessionLocal, engine  # noqa: E402
from app.main import RateLimitMiddleware, create_app  # noqa: E402
from app.models import (  # noqa: E402
    Application,
    ApplicationPermission,
    Base,
    Group,
    GroupPermission,
    Log,  # noqa: E402
    Member,
    MemberGroup,
    Permission,
    Pole,
    Position,
    PositionGroup,
)
from app.models.position import compute_is_board  # noqa: E402
from app.services import app_settings, audit  # noqa: E402
from app.services import sso as sso_service  # noqa: E402


@pytest.fixture(scope="session", autouse=True)
def _create_schema():
    Base.metadata.create_all(engine)
    yield
    Base.metadata.drop_all(engine)


@pytest.fixture()
def db():
    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()


class SqlCounter:
    """The SQL statements sent to the engine (``before_cursor_execute``) since the last
    ``reset`` — to hold a route to a query budget."""

    def __init__(self) -> None:
        self.statements: list[str] = []

    def reset(self) -> None:
        self.statements = []

    @property
    def count(self) -> int:
        return len(self.statements)


@pytest.fixture()
def sql_counter():
    counter = SqlCounter()

    def _record(conn, cursor, statement, parameters, context, executemany):
        counter.statements.append(statement)

    event.listen(engine, "before_cursor_execute", _record)
    try:
        yield counter
    finally:
        event.remove(engine, "before_cursor_execute", _record)


@pytest.fixture(autouse=True)
def _isolated_disk(tmp_path, monkeypatch):
    """Médias et heartbeat sous tmp_path : sans cela, un test qui crée un membre avec photo ou
    formulaire écrit dans le vrai ``./var/media`` (selon le répertoire de lancement), et
    ``schedule.wait_for_any`` touche le vrai ``/tmp/db-heartbeat``. Les tests qui ont besoin
    d'un MEDIA_ROOT particulier (sentinelle, chemin absent) le redéfinissent après celui-ci."""
    from app.maintenance import schedule

    monkeypatch.setattr(settings, "MEDIA_ROOT", str(tmp_path / "media"))
    monkeypatch.setattr(schedule, "_HEARTBEAT_FILE", tmp_path / "db-heartbeat")


@pytest.fixture(autouse=True)
def _clean_tables(app):
    """Truncate all tables between tests for isolation."""
    yield
    session = SessionLocal()
    try:
        for table in reversed(Base.metadata.sorted_tables):
            session.execute(table.delete())
        session.commit()
    finally:
        session.close()
    # The effective-settings cache is process-global (app_settings.get_all_cached, used
    # by the body-size middleware): drop it too, or an override written by one test
    # would leak into the next after its app_settings rows are gone.
    app_settings.invalidate_cache()
    # Same for the audit throttle (``audit.record_throttled``): a stamp left by one test
    # would silence a trace the next one expects.
    audit.reset_throttle()
    # The app is session-scoped, so the rate limiter's sliding-window counters are the
    # one piece of per-app state that would leak between tests: clear them.
    stack = getattr(app, "middleware_stack", None)
    while stack is not None:
        if isinstance(stack, RateLimitMiddleware):
            stack._hits.clear()
        stack = getattr(stack, "app", None)


@pytest.fixture(scope="session")
def app():
    """One FastAPI app for the whole run: building it compiles every route's pydantic
    schemas (~a third of the suite's runtime when done per test)."""
    return create_app()


@pytest.fixture()
def client(app):
    return TestClient(app)


@pytest.fixture()
def https(app):
    """A client talking ``https://``: the SSO cookie is ``Secure``, httpx's jar would
    neither store nor send it over plain http."""
    return https_client(app)


def https_client(app) -> TestClient:
    return TestClient(app, base_url="https://testserver")


def establish_cookie(https: TestClient, member, **claims):
    """Mock-mode login: the SPA holds a Bearer and asks the API to set the SSO cookie."""
    from app.auth.sso_cookie import account_cookie_name

    resp = https.post(
        "/api/v1/auth/sso/session", headers=auth_headers(member.google_sub, member.email, **claims)
    )
    assert resp.status_code == 204, resp.text
    assert https.cookies.get(account_cookie_name(member.google_sub))
    return resp


# --- Helpers -----------------------------------------------------------------
def mock_token(sub: str, email: str | None = None, **claims) -> str:
    """Build a mock bearer token (base64url of a JSON payload) for AUTH_MODE=mock."""
    payload = {"sub": sub}
    if email is not None:
        payload["email"] = email
    payload.update(claims)
    raw = json.dumps(payload).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("utf-8").rstrip("=")


def auth_headers(sub: str, email: str | None = None, **claims) -> dict[str, str]:
    return {"Authorization": f"Bearer {mock_token(sub, email, **claims)}"}


@pytest.fixture()
def make_member():
    """Factory to create a member (optionally with group codes already seeded)."""

    def _make(
        *,
        sub: str | None = None,
        email: str | None = None,
        status: str = "active",
        groups: list[str] | None = None,
        first_name: str | None = "Test",
        last_name: str | None = "Member",
        gender: str | None = None,
        account_type: str = "person",
        role: str | None = None,
    ) -> Member:
        session = SessionLocal()
        try:
            sub = sub or f"sub-{uuid.uuid4().hex[:12]}"
            email = email or f"{sub}@etic-insa.com"
            member = Member(
                google_sub=sub,
                email=email,
                email_verified=True,
                gender=gender,
                first_name=first_name,
                last_name=last_name,
                role=role,
                status=status,
                account_type=account_type,
            )
            session.add(member)
            session.flush()
            for code in groups or []:
                group = session.query(Group).filter_by(code=code).one_or_none()
                if group is None:
                    group = Group(code=code, name=code.title(), is_system=False)
                    session.add(group)
                    session.flush()
                session.add(MemberGroup(member_id=member.id, group_id=group.id))
            session.commit()
            session.refresh(member)
            session.expunge(member)
            return member
        finally:
            session.close()

    return _make


def ensure_pole(session, code: str, name: str | None = None) -> Pole:
    """Get-or-create a pole by code. Every position needs one (``positions.pole_id``)."""
    pole = session.query(Pole).filter_by(code=code).one_or_none()
    if pole is None:
        pole = Pole(code=code, name=name or code.title(), is_system=False)
        session.add(pole)
        session.flush()
    return pole


@pytest.fixture()
def make_pole():
    """Factory to create a pole, committed and detached."""

    def _make(code: str, name: str | None = None) -> Pole:
        session = SessionLocal()
        try:
            pole = ensure_pole(session, code, name)
            session.commit()
            session.refresh(pole)
            session.expunge(pole)
            return pole
        finally:
            session.close()

    return _make


@pytest.fixture()
def make_position():
    """Factory to create a position ("poste") in a pole, with optional mandatory groups."""

    def _make(
        *,
        code: str | None = None,
        name: str | None = None,
        category: str = "other",
        pole: str = "si",
        groups: list[str] | None = None,
    ) -> Position:
        session = SessionLocal()
        try:
            code = code or f"pos_{uuid.uuid4().hex[:8]}"
            name = name or code.replace("_", " ").title()
            position = Position(
                code=code,
                name=name,
                category=category,
                pole_id=ensure_pole(session, pole).id,
                is_board=compute_is_board(category),
            )
            session.add(position)
            session.flush()
            for gc in groups or []:
                group = session.query(Group).filter_by(code=gc).one_or_none()
                if group is None:
                    group = Group(code=gc, name=gc.title(), is_system=False)
                    session.add(group)
                    session.flush()
                session.add(PositionGroup(position_id=position.id, group_id=group.id))
            session.commit()
            session.refresh(position)
            session.expunge(position)
            return position
        finally:
            session.close()

    return _make


#: Default SSO callback whitelisted by ``make_app``.
REDIRECT = "https://cave.etic-insa.com/auth/callback"


@pytest.fixture()
def make_app():
    """Create a satellite application row directly; returns ``(app, secret)``."""

    def _make(
        code: str = "cave",
        *,
        sso_enabled: bool = True,
        is_active: bool = True,
        redirect_uris: list[str] | None = None,
    ) -> tuple[Application, str]:
        secret = f"secret-{uuid.uuid4().hex}"
        session = SessionLocal()
        try:
            app = Application(
                code=code,
                name=code.title(),
                is_active=is_active,
                sso_enabled=sso_enabled,
                redirect_uris="\n".join(redirect_uris or [REDIRECT]),
                secret_hash=satellite.hash_secret(secret),
            )
            session.add(app)
            session.commit()
            session.refresh(app)
            session.expunge(app)
            return app, secret
        finally:
            session.close()

    return _make


SSO_INTERNAL_SECRET = "unit-test-internal-secret-0123456789abcdef"
SSO_SESSION_SECRET = "unit-test-session-secret-0123456789abcdef"


@pytest.fixture()
def sso_secrets(monkeypatch):
    """Both signing keys of the SSO, set to the same values in every test file.

    Opt-in (``pytestmark = pytest.mark.usefixtures("sso_secrets")``) rather than autouse:
    most of the suite never mints a token, and the startup-configuration tests need the
    keys left alone.
    """
    monkeypatch.setattr(settings, "INTERNAL_JWT_SECRET", SSO_INTERNAL_SECRET)
    monkeypatch.setattr(settings, "SESSION_SECRET", SSO_SESSION_SECRET)


def pkce_pair() -> tuple[str, str]:
    """A fresh ``(code_verifier, code_challenge)``, the challenge derived by the service."""
    verifier = secrets.token_urlsafe(48)
    return verifier, sso_service._pkce_challenge(verifier)


def audit_actions() -> list[str]:
    """The journal's actions, oldest first."""
    session = SessionLocal()
    try:
        return [log.action for log in session.query(Log).order_by(Log.created_at).all()]
    finally:
        session.close()


def app_headers(app: Application, secret: str) -> dict[str, str]:
    return {satellite.APP_CODE_HEADER: app.code, satellite.APP_SECRET_HEADER: secret}


def attach_app_permission(app: Application, permission_code: str) -> None:
    """Attach an existing permission to the app (its declared 'scope')."""
    session = SessionLocal()
    try:
        perm = session.query(Permission).filter_by(code=permission_code).one_or_none()
        if perm is None:
            perm = Permission(code=permission_code, name=permission_code)
            session.add(perm)
            session.flush()
        session.add(ApplicationPermission(application_id=app.id, permission_id=perm.id))
        session.commit()
    finally:
        session.close()


@pytest.fixture()
def grant_permission():
    """Attach a permission code to a group (creating both as needed)."""

    def _grant(group_code: str, permission_code: str) -> None:
        session = SessionLocal()
        try:
            group = session.query(Group).filter_by(code=group_code).one_or_none()
            if group is None:
                group = Group(code=group_code, name=group_code.title())
                session.add(group)
                session.flush()
            perm = session.query(Permission).filter_by(code=permission_code).one_or_none()
            if perm is None:
                perm = Permission(code=permission_code, name=permission_code)
                session.add(perm)
                session.flush()
            exists = (
                session.query(GroupPermission)
                .filter_by(group_id=group.id, permission_id=perm.id)
                .one_or_none()
            )
            if exists is None:
                session.add(GroupPermission(group_id=group.id, permission_id=perm.id))
            session.commit()
        finally:
            session.close()

    return _grant
