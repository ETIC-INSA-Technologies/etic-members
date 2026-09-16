"""Budgets de requêtes SQL des routes externes chaudes (introspection, ``/ext/me``, authz).

Ces routes sont appelées à chaque rendu de carte HubSpot ou à chaque vérification de
session côté satellite : chaque SELECT superflu s'y multiplie par le trafic. Les tests
ci-dessous comptent les instructions envoyées au moteur (``before_cursor_execute``) et
figent un plafond par route — mesure finale + 1 de marge — pour qu'une régression du
RBAC (relecture d'``app_settings`` à chaque appel, groupes effectifs calculés deux fois…)
fasse échouer la suite plutôt que de passer inaperçue en production.

Le scénario est volontairement le plus « complet » : membre avec un groupe direct ET un
groupe hérité de son poste sur le mandat courant, application avec codes sous son propre
préfixe ET un code rattaché via ``application_permissions``.
"""

from __future__ import annotations

import pytest
from sqlalchemy import event

from app.core.db import SessionLocal, engine
from app.models import Mandate
from app.services.mandates import current_mandate_year
from tests.conftest import app_headers, attach_app_permission
from tests.test_sso import introspect, obtain_code, redeem

AUTHZ_READ = "eticmembers.authz.read"

# Plafonds = mesure + 1 de marge. Mesuré (SQLite, scénario ci-dessus) : introspection 3
# (applications, members, permissions), superadmin 4 (+ l'ensemble visible), /ext/me 6
# (+ groupes effectifs, groupes, mandats⋈postes⋈pôles), authz 4 (+ scopes de l'app ; la trace
# du journal est plafonnée en mémoire, sans lecture de `logs`). Avant la P2 de l'audit SSO :
# 8, 8, 16 et 11.
INTROSPECT_BUDGET = 4
INTROSPECT_SUPERADMIN_BUDGET = 5
EXT_ME_BUDGET = 7
AUTHZ_BUDGET = 5


pytestmark = pytest.mark.usefixtures("sso_secrets")


class _Counter:
    def __init__(self) -> None:
        self.statements: list[str] = []

    def reset(self) -> None:
        self.statements = []

    @property
    def count(self) -> int:
        return len(self.statements)


@pytest.fixture()
def sql_counter():
    counter = _Counter()

    def _record(conn, cursor, statement, parameters, context, executemany):
        counter.statements.append(statement)

    event.listen(engine, "before_cursor_execute", _record)
    try:
        yield counter
    finally:
        event.remove(engine, "before_cursor_execute", _record)


def _seed(client, make_member, make_app, make_position, grant_permission, *, superadmin=False):
    """Application « cave » + membre avec un groupe direct et un groupe hérité du mandat."""
    app, secret = make_app("cave")
    grant_permission("redacteurs", "cave.read")
    grant_permission("bureau", "cave.manage")
    grant_permission("bureau", "eticmembers.members.read")  # visible seulement si rattaché
    attach_app_permission(app, "eticmembers.members.read")
    attach_app_permission(app, AUTHZ_READ)
    if superadmin:
        grant_permission("superadministrateur", "*")
        member = make_member(groups=["redacteurs", "superadministrateur"])
    else:
        member = make_member(groups=["redacteurs"])
    position = make_position(code="president", category="president", groups=["bureau"])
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
    token = redeem(client, app, secret, obtain_code(client, member, app_code="cave")).json()[
        "access_token"
    ]
    return app, secret, member, token


def _describe(counter: _Counter) -> str:
    lines = (s.splitlines()[0][:110] for s in counter.statements)
    return "\n".join(f"  {i + 1}. {line}" for i, line in enumerate(lines))


def test_introspection_budget(
    client, make_member, make_app, make_position, grant_permission, sql_counter
):
    app, secret, member, token = _seed(
        client, make_member, make_app, make_position, grant_permission
    )
    # Une première requête chauffe le cache des réglages (comme le ferait le trafic réel).
    assert introspect(client, app, secret, token).json()["active"] is True

    sql_counter.reset()
    data = introspect(client, app, secret, token).json()
    assert data["active"] is True
    assert data["permissions"] == ["cave.manage", "cave.read", "eticmembers.members.read"]
    assert data["is_superadmin"] is False
    assert sql_counter.count <= INTROSPECT_BUDGET, _describe(sql_counter)


def test_introspection_superadmin_budget(
    client, make_member, make_app, make_position, grant_permission, sql_counter
):
    app, secret, member, token = _seed(
        client, make_member, make_app, make_position, grant_permission, superadmin=True
    )
    assert introspect(client, app, secret, token).json()["active"] is True

    sql_counter.reset()
    data = introspect(client, app, secret, token).json()
    assert data["is_superadmin"] is True
    assert "*" not in data["permissions"]
    assert set(data["permissions"]) == {
        "cave.manage",
        "cave.read",
        "eticmembers.members.read",
        AUTHZ_READ,
    }
    assert sql_counter.count <= INTROSPECT_SUPERADMIN_BUDGET, _describe(sql_counter)


def test_ext_me_budget(client, make_member, make_app, make_position, grant_permission, sql_counter):
    app, secret, member, token = _seed(
        client, make_member, make_app, make_position, grant_permission
    )
    headers = {**app_headers(app, secret), "Authorization": f"Bearer {token}"}
    assert client.get("/api/ext/v1/me", headers=headers).status_code == 200

    sql_counter.reset()
    resp = client.get("/api/ext/v1/me", headers=headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert [g["code"] for g in body["groups"]] == ["bureau", "redacteurs"]
    assert body["current_mandate"]["position"]["code"] == "president"
    assert body["permissions"] == ["cave.manage", "cave.read", "eticmembers.members.read"]
    assert sql_counter.count <= EXT_ME_BUDGET, _describe(sql_counter)


def test_authz_permissions_budget(
    client, make_member, make_app, make_position, grant_permission, sql_counter
):
    app, secret, member, _token = _seed(
        client, make_member, make_app, make_position, grant_permission
    )
    url = "/api/ext/v1/authz/permissions"
    params = {"member_id": str(member.id)}
    assert client.get(url, params=params, headers=app_headers(app, secret)).status_code == 200

    sql_counter.reset()
    resp = client.get(url, params=params, headers=app_headers(app, secret))
    assert resp.status_code == 200, resp.text
    assert resp.json()["permissions"] == ["cave.manage", "cave.read", "eticmembers.members.read"]
    assert sql_counter.count <= AUTHZ_BUDGET, _describe(sql_counter)
