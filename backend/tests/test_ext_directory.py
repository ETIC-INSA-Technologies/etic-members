"""External directory tests (``GET /api/ext/v1/directory/*``, pure machine-to-machine).

Covers app authentication and the ``eticmembers.directory.*`` scopes, the field-tier
gating of ``fields=`` (explicit 403, never a silent omission), the filters (status, pole,
category, group, mandate year, external ids), the two concrete use cases (current
officers for legal documents; commercial managers with Slack/Hubspot ids for n8n), and
the non-leak guarantee on the full field surface.
"""

from __future__ import annotations

import uuid

from app.core.db import SessionLocal
from app.models import Log, Mandate, Member
from app.services.directory import DEFAULT_FIELDS, FIELD_PERMISSIONS
from app.services.mandates import current_mandate_year
from tests.conftest import app_headers, attach_app_permission, auth_headers

READ = "eticmembers.directory.read"
CONTACT = "eticmembers.directory.contact"
PHOTO = "eticmembers.directory.photo"

BASE = "/api/ext/v1/directory"


def directory_app(make_app, *scopes: str):
    """A satellite app (no SSO needed) holding the given directory scopes."""
    app, secret = make_app(code="n8n", sso_enabled=False)
    for scope in scopes:
        attach_app_permission(app, scope)
    return app, secret


def add_mandate(member: Member, position, year: str | None = None) -> str:
    session = SessionLocal()
    try:
        year = year or current_mandate_year(session)
        session.add(Mandate(member_id=member.id, position_id=position.id, mandate_year=year))
        session.commit()
        return year
    finally:
        session.close()


def set_member_fields(member: Member, **fields) -> None:
    """Set columns the ``make_member`` factory does not expose (phone, slack_id…)."""
    session = SessionLocal()
    try:
        row = session.get(Member, member.id)
        for key, value in fields.items():
            setattr(row, key, value)
        session.commit()
    finally:
        session.close()


# --- Authentication & scopes -----------------------------------------------------


def test_requires_app_headers(client):
    assert client.get(f"{BASE}/officers").status_code == 401


def test_rejects_wrong_secret(client, make_app):
    app, _ = make_app(code="n8n")
    resp = client.get(f"{BASE}/officers", headers=app_headers(app, "wrong-secret"))
    assert resp.status_code == 401


def test_rejects_inactive_app(client, make_app):
    app, secret = make_app(code="n8n", is_active=False)
    resp = client.get(f"{BASE}/officers", headers=app_headers(app, secret))
    assert resp.status_code == 403


def test_requires_directory_scope(client, make_app):
    app, secret = make_app(code="n8n")  # no scope attached
    resp = client.get(f"{BASE}/members", headers=app_headers(app, secret))
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["required_permission"] == READ


def test_session_style_token_is_not_app_auth(client, make_member, make_app):
    """A member bearer token never replaces the application headers (sealed APIs)."""
    directory_app(make_app, READ)
    member = make_member()
    resp = client.get(f"{BASE}/officers", headers=auth_headers(member.google_sub, member.email))
    assert resp.status_code == 401


# --- Officers (legal documents use case) -------------------------------------------


def test_officers_current_year_with_vacant_seat(client, make_app, make_member, make_position):
    app, secret = directory_app(make_app, READ)
    president = make_member(first_name="Paul", last_name="Prez", gender="male")
    secretary = make_member(first_name="Sarah", last_name="Sec", gender="female")
    year = add_mandate(president, make_position(code="president", category="president"))
    add_mandate(secretary, make_position(code="sg", category="secretary_general"))
    # No treasurer this year: the seat must be an explicit null, not a 404.

    resp = client.get(f"{BASE}/officers", headers=app_headers(app, secret))
    assert resp.status_code == 200
    body = resp.json()
    assert body["mandate_year"] == year
    assert body["treasurer"] is None
    assert body["president"]["first_name"] == "Paul"
    assert body["president"]["gender"] == "male"
    assert body["president"]["position"]["category"] == "president"
    assert body["secretary_general"]["last_name"] == "Sec"


def test_officers_past_mandate_is_not_current(client, make_app, make_member, make_position):
    app, secret = directory_app(make_app, READ)
    old_president = make_member()
    add_mandate(old_president, make_position(category="president"), year="2019-2020")

    body = client.get(f"{BASE}/officers", headers=app_headers(app, secret)).json()
    assert body["president"] is None


def test_officers_seats_restricts_returned_seats(client, make_app, make_member, make_position):
    app, secret = directory_app(make_app, READ)
    president = make_member(first_name="Paul")
    treasurer = make_member(first_name="Tom")
    add_mandate(president, make_position(code="president", category="president"))
    add_mandate(treasurer, make_position(code="treso", category="treasurer"))
    # No secrétaire général: a requested vacant seat stays an explicit null.

    resp = client.get(
        f"{BASE}/officers",
        params={"seats": "secretary_general, president,president", "fields": "first_name"},
        headers=app_headers(app, secret),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert set(body) == {"mandate_year", "president", "secretary_general"}
    assert body["president"] == {"first_name": "Paul"}
    assert body["secretary_general"] is None


def test_officers_blank_seats_returns_all(client, make_app):
    app, secret = directory_app(make_app, READ)
    body = client.get(
        f"{BASE}/officers", params={"seats": " "}, headers=app_headers(app, secret)
    ).json()
    assert set(body) == {"mandate_year", "president", "secretary_general", "treasurer"}


def test_officers_unknown_seat_is_422(client, make_app):
    app, secret = directory_app(make_app, READ)
    resp = client.get(
        f"{BASE}/officers", params={"seats": "president,board"}, headers=app_headers(app, secret)
    )
    assert resp.status_code == 422
    details = resp.json()["error"]["details"]
    assert details["unknown_seats"] == ["board"]
    assert details["allowed_seats"] == ["president", "secretary_general", "treasurer"]


# --- Members listing: the n8n commercial use case -----------------------------------


def test_commercial_managers_with_slack_hubspot_ids(client, make_app, make_member, make_position):
    app, secret = directory_app(make_app, READ)
    position = make_position(
        code="responsable_commercial",
        name="Responsable commercial",
        category="member",
        pole="commercial",
    )
    alice = make_member(first_name="Alice", last_name="Ada")
    bob = make_member(first_name="Bob", last_name="Bit")
    set_member_fields(alice, slack_id="U0ALICE", hubspot_id="H-1")
    set_member_fields(bob, slack_id="U0BOB", hubspot_id="H-2")
    add_mandate(alice, position)
    add_mandate(bob, position)
    bystander = make_member(first_name="Zoé", last_name="Zut")
    add_mandate(bystander, make_position(code="respo_marketing", pole="marketing"))

    resp = client.get(
        f"{BASE}/members",
        params={
            "position_code": "responsable_commercial",
            "fields": "first_name,last_name,slack_id,hubspot_id",
        },
        headers=app_headers(app, secret),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 2
    # Exactly the four requested keys — nothing more, nothing less.
    for item in body["items"]:
        assert set(item) == {"first_name", "last_name", "slack_id", "hubspot_id"}
    by_name = {item["first_name"]: item for item in body["items"]}
    assert by_name["Alice"]["slack_id"] == "U0ALICE"
    assert by_name["Bob"]["hubspot_id"] == "H-2"


def test_pole_filter_targets_context_year(client, make_app, make_member, make_position):
    app, secret = directory_app(make_app, READ)
    position = make_position(code="respo_com", pole="commercial")
    current = make_member(first_name="Cur")
    former = make_member(first_name="Old")
    add_mandate(current, position)
    add_mandate(former, position, year="2020-2021")

    body = client.get(
        f"{BASE}/members", params={"pole": "commercial"}, headers=app_headers(app, secret)
    ).json()
    assert [item["first_name"] for item in body["items"]] == ["Cur"]

    body = client.get(
        f"{BASE}/members",
        params={"pole": "commercial", "mandate_year": "2020-2021"},
        headers=app_headers(app, secret),
    ).json()
    assert [item["first_name"] for item in body["items"]] == ["Old"]
    assert body["items"][0]["mandate_year"] == "2020-2021"
    assert body["items"][0]["position"]["code"] == "respo_com"


def test_mandate_year_validation(client, make_app):
    app, secret = directory_app(make_app, READ)
    resp = client.get(
        f"{BASE}/members", params={"mandate_year": "202x"}, headers=app_headers(app, secret)
    )
    assert resp.status_code == 422


# --- fields= gating ---------------------------------------------------------------


def test_default_fields_never_include_contact_tier(client, make_app, make_member):
    """Even with the contact scope, an omitted ``fields`` keeps email/phone opt-in."""
    app, secret = directory_app(make_app, READ, CONTACT)
    member = make_member()
    set_member_fields(member, slack_id="U1", phone="0600000000")

    body = client.get(f"{BASE}/members", headers=app_headers(app, secret)).json()
    (item,) = body["items"]
    assert set(item) == set(DEFAULT_FIELDS)
    assert "email" not in item and "phone" not in item
    assert item["slack_id"] == "U1"  # technical ids are part of the base tier


def test_field_beyond_scope_is_explicit_403(client, make_app, make_member):
    app, secret = directory_app(make_app, READ)  # no contact scope
    make_member()
    resp = client.get(
        f"{BASE}/members", params={"fields": "first_name,email"}, headers=app_headers(app, secret)
    )
    assert resp.status_code == 403
    details = resp.json()["error"]["details"]
    assert details["fields"] == ["email"]
    assert details["required_permissions"] == [CONTACT]


def test_unknown_field_is_422(client, make_app):
    app, secret = directory_app(make_app, READ)
    resp = client.get(
        f"{BASE}/members", params={"fields": "first_name,foo"}, headers=app_headers(app, secret)
    )
    assert resp.status_code == 422
    details = resp.json()["error"]["details"]
    assert details["unknown_fields"] == ["foo"]
    assert "slack_id" in details["allowed_fields"]


def test_requested_but_empty_field_is_explicit_null(client, make_app, make_member):
    """A requested-but-NULL column is ``null`` (≠ absent key = not requested)."""
    app, secret = directory_app(make_app, READ, CONTACT)
    make_member()  # no phone
    body = client.get(
        f"{BASE}/members", params={"fields": "first_name,phone"}, headers=app_headers(app, secret)
    ).json()
    (item,) = body["items"]
    assert set(item) == {"first_name", "phone"}
    assert item["phone"] is None


def test_full_field_surface_leaks_nothing(client, make_app, make_member, make_position):
    """With every scope and every field, the JSON keys are exactly FIELD_PERMISSIONS."""
    app, secret = directory_app(make_app, READ, CONTACT, PHOTO)
    member = make_member(gender="female")
    set_member_fields(member, slack_id="U1", hubspot_id="H1", phone="0600000000")
    add_mandate(member, make_position(code="respo_dsi", pole="si"))

    body = client.get(
        f"{BASE}/members",
        params={"fields": ",".join(FIELD_PERMISSIONS)},
        headers=app_headers(app, secret),
    ).json()
    (item,) = body["items"]
    assert set(item) == set(FIELD_PERMISSIONS)
    assert item["position"]["code"] == "respo_dsi"
    assert item["pole"]["code"] == "si"
    assert item["display_name"] == "Test Member"


# --- Filters ------------------------------------------------------------------------


def test_status_defaults_to_active_only(client, make_app, make_member):
    app, secret = directory_app(make_app, READ)
    make_member(first_name="Act", status="active")
    make_member(first_name="Alu", status="alumni")
    make_member(first_name="Dis", status="disabled")

    headers = app_headers(app, secret)
    body = client.get(f"{BASE}/members", headers=headers).json()
    assert [item["first_name"] for item in body["items"]] == ["Act"]

    body = client.get(f"{BASE}/members", params={"status": "all"}, headers=headers).json()
    assert body["total"] == 3

    resp = client.get(f"{BASE}/members", params={"status": "bogus"}, headers=headers)
    assert resp.status_code == 422


def test_position_category_filter(client, make_app, make_member, make_position):
    app, secret = directory_app(make_app, READ)
    president = make_member(first_name="Prez")
    add_mandate(president, make_position(category="president"))
    add_mandate(make_member(first_name="Mem"), make_position(category="member"))

    body = client.get(
        f"{BASE}/members",
        params={"position_category": "president"},
        headers=app_headers(app, secret),
    ).json()
    assert [item["first_name"] for item in body["items"]] == ["Prez"]

    resp = client.get(
        f"{BASE}/members", params={"position_category": "bogus"}, headers=app_headers(app, secret)
    )
    assert resp.status_code == 422


def test_group_filter_is_effective_membership(client, make_app, make_member, make_position):
    """Direct members AND holders of a current position granting the group both match."""
    app, secret = directory_app(make_app, READ)
    direct = make_member(first_name="Direct", groups=["com_team"])
    holder = make_member(first_name="Holder")
    add_mandate(holder, make_position(code="respo_com2", groups=["com_team"]))
    make_member(first_name="Nobody")

    body = client.get(
        f"{BASE}/members",
        params={"group": "com_team", "sort_by": "first_name"},
        headers=app_headers(app, secret),
    ).json()
    assert [item["first_name"] for item in body["items"]] == ["Direct", "Holder"]
    assert direct.id is not None  # silence unused warning


def test_slack_id_reverse_lookup(client, make_app, make_member):
    """The base scope covers filtering by technical ids (n8n reverse lookup)."""
    app, secret = directory_app(make_app, READ)
    target = make_member(first_name="Slacky")
    set_member_fields(target, slack_id="U42")
    make_member(first_name="Other")

    body = client.get(
        f"{BASE}/members", params={"slack_id": "U42"}, headers=app_headers(app, secret)
    ).json()
    assert [item["first_name"] for item in body["items"]] == ["Slacky"]


def test_search_covers_email_only_with_contact_scope(client, make_app, make_member):
    """Without the contact scope, the search must not be an email oracle."""
    make_member(first_name="Xavier", email="hidden-target@etic-insa.com")

    app, secret = directory_app(make_app, READ)
    body = client.get(
        f"{BASE}/members", params={"search": "hidden-target"}, headers=app_headers(app, secret)
    ).json()
    assert body["total"] == 0

    attach_app_permission(app, CONTACT)
    body = client.get(
        f"{BASE}/members", params={"search": "hidden-target"}, headers=app_headers(app, secret)
    ).json()
    assert body["total"] == 1

    # Name search works regardless of scopes.
    body = client.get(
        f"{BASE}/members", params={"search": "Xavier"}, headers=app_headers(app, secret)
    ).json()
    assert body["total"] == 1


def test_sort_and_pagination_are_stable(client, make_app, make_member):
    app, secret = directory_app(make_app, READ)
    for name in ("Anna", "Bella", "Cora"):
        make_member(first_name=name)

    headers = app_headers(app, secret)
    page1 = client.get(
        f"{BASE}/members", params={"sort_by": "first_name", "limit": 2}, headers=headers
    ).json()
    page2 = client.get(
        f"{BASE}/members",
        params={"sort_by": "first_name", "limit": 2, "offset": 2},
        headers=headers,
    ).json()
    assert page1["total"] == 3 and page2["total"] == 3
    names = [i["first_name"] for i in page1["items"]] + [i["first_name"] for i in page2["items"]]
    assert names == ["Anna", "Bella", "Cora"]

    assert (
        client.get(f"{BASE}/members", params={"sort_by": "bogus"}, headers=headers).status_code
        == 422
    )


# --- Member detail -------------------------------------------------------------------


def test_member_detail(client, make_app, make_member, make_position):
    app, secret = directory_app(make_app, READ)
    member = make_member(first_name="Détail")
    set_member_fields(member, slack_id="U9")
    add_mandate(member, make_position(code="respo_perf", pole="performance"))

    resp = client.get(
        f"{BASE}/members/{member.id}",
        params={"fields": "first_name,slack_id,position"},
        headers=app_headers(app, secret),
    )
    assert resp.status_code == 200
    item = resp.json()
    assert set(item) == {"first_name", "slack_id", "position"}
    assert item["slack_id"] == "U9"
    assert item["position"]["code"] == "respo_perf"

    resp = client.get(f"{BASE}/members/{uuid.uuid4()}", headers=app_headers(app, secret))
    assert resp.status_code == 404


# --- Photo ---------------------------------------------------------------------------

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


def give_photo(member: Member, media_root) -> None:
    """Store a photo the way ``files.validate_and_store_photo`` lays it out on disk."""
    (media_root / "photos").mkdir(exist_ok=True)
    (media_root / "photos" / f"{member.id}.bin").write_bytes(PNG)
    set_member_fields(member, profile_picture_url=f"/api/v1/members/{member.id}/photo")


def test_has_photo_needs_photo_scope_and_is_opt_in(
    client, make_app, make_member, monkeypatch, tmp_path
):
    from app.core.config import settings

    monkeypatch.setattr(settings, "MEDIA_ROOT", str(tmp_path))
    member = make_member()
    give_photo(member, tmp_path)

    app, secret = directory_app(make_app, READ)
    resp = client.get(
        f"{BASE}/members/{member.id}",
        params={"fields": "id,has_photo"},
        headers=app_headers(app, secret),
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["required_permissions"] == [PHOTO]

    attach_app_permission(app, PHOTO)
    headers = app_headers(app, secret)
    assert "has_photo" not in client.get(f"{BASE}/members/{member.id}", headers=headers).json()
    item = client.get(
        f"{BASE}/members/{member.id}", params={"fields": "id,has_photo"}, headers=headers
    ).json()
    assert item["has_photo"] is True

    without = make_member()
    item = client.get(
        f"{BASE}/members/{without.id}", params={"fields": "has_photo"}, headers=headers
    ).json()
    assert item["has_photo"] is False

    # An external picture URL (auto-enrolment) has no file the photo route could serve.
    external = make_member()
    set_member_fields(external, profile_picture_url="https://lh3.googleusercontent.com/a/x")
    item = client.get(
        f"{BASE}/members/{external.id}", params={"fields": "has_photo"}, headers=headers
    ).json()
    assert item["has_photo"] is False


def test_photo_file_requires_photo_scope(client, make_app, make_member, monkeypatch, tmp_path):
    from app.core.config import settings

    monkeypatch.setattr(settings, "MEDIA_ROOT", str(tmp_path))
    member = make_member()
    give_photo(member, tmp_path)

    app, secret = directory_app(make_app, READ, CONTACT)
    url = f"{BASE}/members/{member.id}/photo"
    assert client.get(url, headers=app_headers(app, secret)).status_code == 403

    attach_app_permission(app, PHOTO)
    resp = client.get(url, headers=app_headers(app, secret))
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "image/png"
    assert resp.content == PNG


def test_photo_file_404_without_photo_or_member(
    client, make_app, make_member, monkeypatch, tmp_path
):
    from app.core.config import settings

    monkeypatch.setattr(settings, "MEDIA_ROOT", str(tmp_path))
    app, secret = directory_app(make_app, PHOTO)
    headers = app_headers(app, secret)
    member = make_member()
    assert client.get(f"{BASE}/members/{member.id}/photo", headers=headers).status_code == 404
    assert client.get(f"{BASE}/members/{uuid.uuid4()}/photo", headers=headers).status_code == 404


# --- Reference -----------------------------------------------------------------------


def test_reference_lists_filterable_codes(client, make_app, make_position):
    app, secret = directory_app(make_app, READ)
    make_position(code="respo_ref", name="Respo Ref", category="member", pole="commercial")

    body = client.get(f"{BASE}/reference", headers=app_headers(app, secret)).json()
    assert any(p["code"] == "commercial" for p in body["poles"])
    (position,) = [p for p in body["positions"] if p["code"] == "respo_ref"]
    assert position["pole"]["code"] == "commercial"
    assert "president" in body["position_categories"]
    assert body["statuses"] == ["active", "alumni", "disabled"]


def test_reference_requires_scope(client, make_app):
    app, secret = make_app(code="n8n")
    assert client.get(f"{BASE}/reference", headers=app_headers(app, secret)).status_code == 403


# --- Audit ---------------------------------------------------------------------------


def test_reads_leave_one_deduplicated_trace(client, make_app, make_member):
    app, secret = directory_app(make_app, READ)
    make_member()
    headers = app_headers(app, secret)
    client.get(f"{BASE}/members", headers=headers)
    client.get(f"{BASE}/members", headers=headers)

    session = SessionLocal()
    try:
        logs = session.query(Log).filter_by(action="directory.read").all()
        assert len(logs) == 1
        assert logs[0].application_id == app.id
        assert logs[0].actor_member_id is None
        assert logs[0].new_value["endpoint"] == "members"
    finally:
        session.close()
