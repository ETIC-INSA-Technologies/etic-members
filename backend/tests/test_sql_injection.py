"""Non-régression injection SQL sur les barres de recherche.

Les deux surfaces exposées à une saisie libre qui atteint la base sont ``search=`` sur
``GET /api/v1/members`` (admin) et sur ``GET /api/ext/v1/directory/members`` (satellites).
Les deux passent par ``ilike()``, donc la valeur est un paramètre lié et jamais du SQL —
ces tests l'affirment côté comportement (la table survit, rien ne fuit) plutôt que par
lecture du code, et échoueront si quelqu'un repasse un jour à une concaténation.

On vérifie aussi les paramètres de tri (``sort_by`` / ``sort_dir``), qui eux ne *peuvent
pas* être des paramètres liés — un nom de colonne s'interpole forcément dans le SQL — et
sont donc protégés par liste blanche.
"""

from __future__ import annotations

import pytest

from app.core.db import SessionLocal
from app.models import Member
from tests.conftest import app_headers, attach_app_permission, auth_headers

# Charges classiques : terminaison de chaîne, requête empilée (DROP), tautologie,
# commentaire, UNION, et échappement du littéral par antislash.
PAYLOADS = [
    "'; DROP TABLE members; --",
    "' OR '1'='1",
    "' OR 1=1 --",
    "'); DROP TABLE members; --",
    "' UNION SELECT google_sub, email, NULL, NULL FROM members --",
    "\\'; DROP TABLE members; --",
    "admin'--",
    "1' AND (SELECT COUNT(*) FROM members) > 0 --",
    '" OR ""="',
    "%' OR '1'='1",
]


def _admin(make_member, grant_permission, group_code="admin_sqli"):
    grant_permission(group_code, "eticmembers.members.read")
    return make_member(email="admin-sqli@etic-insa.com", groups=[group_code])


def _members_table_intact() -> int:
    """La table existe toujours et contient encore ses lignes (un DROP l'aurait tuée)."""
    session = SessionLocal()
    try:
        return session.query(Member).count()
    finally:
        session.close()


@pytest.mark.parametrize("payload", PAYLOADS)
def test_members_search_is_not_injectable(payload, client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    victim = make_member(email="victim@etic-insa.com", first_name="Victim")
    before = _members_table_intact()

    resp = client.get(
        "/api/v1/members",
        params={"search": payload},
        headers=auth_headers(admin.google_sub, admin.email),
    )

    # La charge est traitée comme du texte : requête valide, mais aucun membre ne
    # contient littéralement « '; DROP TABLE … », donc zéro résultat.
    assert resp.status_code == 200
    assert resp.json()["items"] == []
    assert resp.json()["total"] == 0
    # Ni tautologie (qui aurait tout ramené) ni requête empilée (qui aurait supprimé la table).
    assert _members_table_intact() == before
    assert victim.email == "victim@etic-insa.com"


@pytest.mark.parametrize("payload", PAYLOADS)
def test_directory_search_is_not_injectable(payload, client, make_member, make_app):
    app, secret = make_app(code="n8n-sqli", sso_enabled=False)
    attach_app_permission(app, "eticmembers.directory.read")
    attach_app_permission(app, "eticmembers.directory.contact")
    make_member(email="victim2@etic-insa.com", first_name="Victim")
    before = _members_table_intact()

    resp = client.get(
        "/api/ext/v1/directory/members",
        params={"search": payload},
        headers=app_headers(app, secret),
    )

    assert resp.status_code == 200
    assert resp.json()["items"] == []
    assert _members_table_intact() == before


@pytest.mark.xfail(
    strict=True,
    reason=(
        "Comportement connu, non corrigé : les jokers LIKE ne sont pas échappés. "
        "Ce n'est PAS une injection SQL (la valeur reste un paramètre lié, aucun SQL "
        "n'est exécuté) — seulement une recherche plus large que prévu. "
        "Si l'échappement est ajouté un jour, retirer ce xfail."
    ),
)
def test_search_matches_are_literal_not_wildcards(client, make_member, grant_permission):
    """``%`` et ``_`` saisis par l'utilisateur restent des jokers LIKE : ``a_c`` matche
    « abc » et « insa.com », et une recherche « % » ramène tout le monde. Seul caractère
    de la charge utile qui garde un sens spécial une fois la valeur liée."""
    admin = _admin(make_member, grant_permission)
    make_member(email="abc@etic-insa.com", first_name="Abc")

    resp = client.get(
        "/api/v1/members",
        params={"search": "a_c"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    emails = [i["email"] for i in resp.json()["items"]]
    assert emails == [], "le « _ » saisi doit être littéral, pas un joker LIKE"


def test_sort_by_rejects_arbitrary_sql(client, make_member, grant_permission):
    """``sort_by`` s'interpole dans le SQL (nom de colonne) : liste blanche obligatoire."""
    admin = _admin(make_member, grant_permission)
    before = _members_table_intact()

    for payload in ("created_at; DROP TABLE members", "(SELECT 1)", "email--"):
        resp = client.get(
            "/api/v1/members",
            params={"sort_by": payload},
            headers=auth_headers(admin.google_sub, admin.email),
        )
        assert resp.status_code == 422, payload
        assert resp.json()["error"]["code"] == "validation_error"
    assert _members_table_intact() == before


def test_sort_dir_rejects_arbitrary_sql(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)

    resp = client.get(
        "/api/v1/members",
        params={"sort_dir": "asc; DROP TABLE members"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


def test_filters_are_not_injectable(client, make_member, grant_permission):
    """Les filtres à valeur libre (status, group) sont eux aussi des paramètres liés."""
    admin = _admin(make_member, grant_permission)
    before = _members_table_intact()

    for param in ("status", "group", "account_type"):
        resp = client.get(
            "/api/v1/members",
            params={param: "' OR 1=1 --"},
            headers=auth_headers(admin.google_sub, admin.email),
        )
        # account_type est en liste blanche (422), les autres filtrent sur une valeur
        # qui n'existe pas (200 + zéro résultat). Aucun des deux n'exécute la charge.
        assert resp.status_code in (200, 422), param
        if resp.status_code == 200:
            assert resp.json()["items"] == [], param
    assert _members_table_intact() == before
