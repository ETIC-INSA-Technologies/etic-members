"""Member endpoint tests (cahier §12, §13.5, §13.6, §18.3, §22.2, §22.3)."""

from __future__ import annotations

import uuid

import pytest

from app.core.db import SessionLocal
from app.models import Group, GroupPermission, Log, Mandate, Member, MemberGroup, Permission
from app.services.mandates import current_mandate_year
from tests.conftest import auth_headers


def _admin(make_member, grant_permission, group_code="admin_group"):
    for perm in (
        "eticmembers.members.read",
        "eticmembers.members.manage",
        "eticmembers.members.manage",
        "eticmembers.members.manage",
        "eticmembers.members.manage",
        "eticmembers.access.manage",
    ):
        grant_permission(group_code, perm)
    return make_member(groups=[group_code])


def _critical_admin(make_member, grant_permission):
    """Manages members with the critical authority, without being a superadministrateur:
    only the last-superadmin guard can refuse them."""
    grant_permission("critiques", "eticmembers.critical.manage")
    grant_permission("critiques", "eticmembers.members.manage")
    return make_member(groups=["critiques"])


def test_member_detail_exposes_media_urls(client, make_member, grant_permission):
    """The avatar and the bulletin link are gated on these fields client-side, so the
    detail response must serialize them once a file is uploaded (regression: they were
    stored in DB but missing from the schema, so the photo never displayed)."""
    admin = _admin(make_member, grant_permission)
    target = make_member(first_name="Jean", last_name="Dupont")
    h = auth_headers(admin.google_sub, admin.email)

    before = client.get(f"/api/v1/members/{target.id}", headers=h).json()
    assert before["profile_picture_url"] is None
    assert before["membership_form_url"] is None

    client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("p.png", b"\x89PNG\r\n\x1a\n" + b"\x00" * 64, "image/png")},
        headers=h,
    )
    client.post(
        f"/api/v1/members/{target.id}/membership-form",
        files={"file": ("f.pdf", b"%PDF-1.4\n" + b"0" * 64, "application/pdf")},
        headers=h,
    )

    after = client.get(f"/api/v1/members/{target.id}", headers=h).json()
    assert after["profile_picture_url"] == f"/api/v1/members/{target.id}/photo"
    assert after["membership_form_url"] == f"/api/v1/members/{target.id}/membership-form"


# --- creation ------------------------------------------------------------------


def test_create_member_requires_permission(client, make_member):
    m = make_member()
    resp = client.post(
        "/api/v1/members",
        json={"google_sub": "sub-x", "email": "x@etic-insa.com"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 403


def test_create_member_success(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.post(
        "/api/v1/members",
        json={
            "google_sub": "sub-new",
            "email": "new@etic-insa.com",
            "first_name": "Jean",
            "status": "active",
        },
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["google_sub"] == "sub-new"
    assert body["email"] == "new@etic-insa.com"
    assert body["status"] == "active"
    assert body["groups"] == []
    assert body["mandates"] == []
    assert body["permissions"] == []


def test_create_functional_account(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.post(
        "/api/v1/members",
        json={
            "google_sub": "sub-dsi",
            "email": "responsable.dsi@etic-insa.com",
            "account_type": "functional",
        },
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 201
    assert resp.json()["account_type"] == "functional"


def test_create_person_with_phone_and_birth_date(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.post(
        "/api/v1/members",
        json={
            "google_sub": "sub-person-fields",
            "email": "person.fields@etic-insa.com",
            "first_name": "Marie",
            "last_name": "Curie",
            "phone": "+33 6 12 34 56 78",
            "birth_date": "1990-05-04",
        },
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 201
    body = resp.json()
    # Normalised to E.164 (spaces stripped).
    assert body["phone"] == "+33612345678"
    assert body["birth_date"] == "1990-05-04"
    assert body["role"] is None


def test_phone_national_format_normalised_to_e164(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.post(
        "/api/v1/members",
        json={
            "google_sub": "sub-national-phone",
            "email": "national.phone@etic-insa.com",
            # French national format, no country code
            "phone": "06 12 34 56 78",
        },
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 201
    assert resp.json()["phone"] == "+33612345678"


def test_create_functional_clears_person_only_fields(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.post(
        "/api/v1/members",
        json={
            "google_sub": "sub-func-role",
            "email": "responsable.dsi@etic-insa.com",
            "account_type": "functional",
            "role": "Responsable DSI",
            # person-only fields sent on a functional account must be dropped
            "first_name": "Ignored",
            "phone": "+33 6 00 00 00 00",
        },
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["role"] == "Responsable DSI"
    assert body["first_name"] is None
    assert body["phone"] is None
    assert body["birth_date"] is None


def test_convert_person_to_functional_clears_identity(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member(email="convertme@etic-insa.com", first_name="Jean", last_name="Valjean")
    h = auth_headers(admin.google_sub, admin.email)

    # No name/role provided: conversion must still succeed and null the identity fields.
    resp = client.patch(
        f"/api/v1/members/{target.id}",
        json={"account_type": "functional"},
        headers=h,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["account_type"] == "functional"
    assert body["first_name"] is None
    assert body["last_name"] is None
    assert body["role"] is None


def test_convert_functional_to_person_clears_role(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member(email="wasfunc@etic-insa.com", account_type="functional")
    h = auth_headers(admin.google_sub, admin.email)
    # seed a role on the functional account
    client.patch(f"/api/v1/members/{target.id}", json={"role": "Trésorier suppléant"}, headers=h)

    resp = client.patch(
        f"/api/v1/members/{target.id}",
        json={"account_type": "person"},
        headers=h,
    )
    assert resp.status_code == 200
    assert resp.json()["role"] is None


def test_create_member_rejects_invalid_phone(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.post(
        "/api/v1/members",
        json={
            "google_sub": "sub-bad-phone",
            "email": "badphone@etic-insa.com",
            "phone": "not-a-phone!!",
        },
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


def test_create_member_with_gender(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.post(
        "/api/v1/members",
        json={
            "google_sub": "sub-gender",
            "email": "ada@etic-insa.com",
            "gender": "female",
            "first_name": "Ada",
        },
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 201
    assert resp.json()["gender"] == "female"


def test_create_member_normalises_written_civility(client, make_member, grant_permission):
    """ "Mme" is what a human writes; "female" is what the column stores. Both are accepted —
    the CSV import relies on the same validator."""
    admin = _admin(make_member, grant_permission)
    resp = client.post(
        "/api/v1/members",
        json={"google_sub": "sub-mme", "email": "mme@etic-insa.com", "gender": "Mme"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 201
    assert resp.json()["gender"] == "female"


def test_create_member_rejects_invalid_gender(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.post(
        "/api/v1/members",
        json={"google_sub": "sub-bad-gender", "email": "badgender@etic-insa.com", "gender": "X"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


def test_update_member_gender(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member(email="civility@etic-insa.com", first_name="Camille")
    resp = client.patch(
        f"/api/v1/members/{target.id}",
        json={"gender": "male"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    assert resp.json()["gender"] == "male"


def test_convert_to_functional_clears_gender(client, make_member, grant_permission):
    """The civility belongs to a person: a functional account (a role mailbox) has none."""
    admin = _admin(make_member, grant_permission)
    target = make_member(email="tofunc@etic-insa.com", gender="female", first_name="Camille")
    resp = client.patch(
        f"/api/v1/members/{target.id}",
        json={"account_type": "functional", "role": "Responsable DSI"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    assert resp.json()["gender"] is None


def test_create_member_rejects_invalid_account_type(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.post(
        "/api/v1/members",
        json={
            "google_sub": "sub-bad-type",
            "email": "badtype@etic-insa.com",
            "account_type": "robot",
        },
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


def test_list_members_filter_by_account_type(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    person = make_member(email="person@etic-insa.com", account_type="person")
    functional = make_member(email="func@etic-insa.com", account_type="functional")
    h = auth_headers(admin.google_sub, admin.email)

    func_resp = client.get("/api/v1/members", params={"account_type": "functional"}, headers=h)
    assert func_resp.status_code == 200
    func_ids = {item["id"] for item in func_resp.json()["items"]}
    assert str(functional.id) in func_ids
    assert str(person.id) not in func_ids

    person_resp = client.get("/api/v1/members", params={"account_type": "person"}, headers=h)
    person_ids = {item["id"] for item in person_resp.json()["items"]}
    assert str(functional.id) not in person_ids


def test_convert_to_functional_rejected_when_mandate_exists(
    client, make_member, grant_permission, make_position
):
    admin = _admin(make_member, grant_permission)
    grant_permission("admin_group", "eticmembers.org.manage")

    pos = make_position(name="Responsable commercial", category="member", pole="commercial")
    target = make_member(email="hasmandate@etic-insa.com")
    h = auth_headers(admin.google_sub, admin.email)
    mandate_resp = client.post(
        "/api/v1/mandate/mandates",
        json={
            "member_id": str(target.id),
            "position_id": str(pos.id),
            "mandate_year": "2026-2027",
        },
        headers=h,
    )
    assert mandate_resp.status_code == 201

    resp = client.patch(
        f"/api/v1/members/{target.id}",
        json={"account_type": "functional"},
        headers=h,
    )
    assert resp.status_code == 409


def test_create_member_duplicate_google_sub_409(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    make_member(sub="dup-sub")
    resp = client.post(
        "/api/v1/members",
        json={"google_sub": "dup-sub", "email": "unique2@etic-insa.com"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "conflict"


def test_create_member_duplicate_email_409(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    make_member(email="taken@etic-insa.com")
    resp = client.post(
        "/api/v1/members",
        json={"google_sub": "brand-new-sub", "email": "taken@etic-insa.com"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 409


def test_create_member_invalid_email_422(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.post(
        "/api/v1/members",
        json={"google_sub": "sub-bad-email", "email": "not-an-email"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


def test_create_member_missing_required_field_422(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.post(
        "/api/v1/members",
        json={"first_name": "No", "last_name": "Email"},  # email is still required
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


def test_create_member_by_email_only(client, make_member, grant_permission):
    """Adding a person by email: no google_sub given -> placeholder, active by default."""
    admin = _admin(make_member, grant_permission)
    resp = client.post(
        "/api/v1/members",
        json={"email": "invited@etic-insa.com", "first_name": "Ada"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["google_sub"] == "bootstrap:invited@etic-insa.com"
    assert body["status"] == "active"
    # No RBAC groups granted automatically: rights are assigned by an admin afterwards.
    assert body["groups"] == []


def test_email_only_member_relinked_on_first_login(client, make_member, grant_permission):
    """The invited member's real Google sub is completed on first login (matching email)."""
    admin = _admin(make_member, grant_permission)
    client.post(
        "/api/v1/members",
        json={"email": "future@etic-insa.com"},
        headers=auth_headers(admin.google_sub, admin.email),
    )

    # First login of the invited person with their real Google sub + verified email.
    resp = client.get(
        "/api/v1/me",
        headers=auth_headers("real-google-sub-123", "future@etic-insa.com"),
    )
    assert resp.status_code == 200
    assert resp.json()["google_sub"] == "real-google-sub-123"

    # A second login with a different sub but the same email must NOT re-claim the member
    # (the placeholder is gone), it is now an unknown account.
    resp2 = client.get(
        "/api/v1/me",
        headers=auth_headers("another-sub", "future@etic-insa.com"),
    )
    assert resp2.status_code == 404


def test_email_only_member_not_relinked_when_email_unverified(
    client, make_member, grant_permission
):
    """An unverified email is rejected at the token layer -> the member is never claimed."""
    admin = _admin(make_member, grant_permission)
    client.post(
        "/api/v1/members",
        json={"email": "careful@etic-insa.com"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    resp = client.get(
        "/api/v1/me",
        headers=auth_headers("attacker-sub", "careful@etic-insa.com", email_verified=False),
    )
    assert resp.status_code == 401


def test_create_member_is_audited(client, make_member, grant_permission):
    from app.core.db import SessionLocal
    from app.models import Log

    admin = _admin(make_member, grant_permission)
    resp = client.post(
        "/api/v1/members",
        json={"google_sub": "sub-audit", "email": "audit@etic-insa.com"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 201
    member_id = resp.json()["id"]

    session = SessionLocal()
    try:
        entries = session.query(Log).filter_by(action="member.created").all()
        assert any(str(e.resource_id) == member_id for e in entries)
    finally:
        session.close()


# --- listing / detail ------------------------------------------------------------


def test_list_members_pagination_shape(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    make_member(email="alice@etic-insa.com", status="active")
    make_member(email="bob@etic-insa.com", status="alumni")

    resp = client.get("/api/v1/members", headers=auth_headers(admin.google_sub, admin.email))
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] >= 3
    assert body["limit"] == 50
    assert body["offset"] == 0
    assert set(body["items"][0]) == {
        "id",
        "email",
        "email_verified",
        "first_name",
        "last_name",
        "gender",
        "phone",
        "birth_date",
        "role",
        "status",
        "account_type",
        "hubspot_id",
        "slack_id",
        "created_at",
        "last_login_at",
        "is_superadmin",
        "is_protected",
        "current_positions",
    }


def test_list_members_flags_protected_members(client, make_member, grant_permission):
    """``is_protected``: ``*`` or the system-override permission — what the list needs to
    lock a row for an admin without that authority. A superadmin is protected too."""
    admin = _admin(make_member, grant_permission)
    superadmin = _superadmin_via_group(make_member, grant_permission, "sa@etic-insa.com")
    grant_permission("critiques", "eticmembers.critical.manage")
    critical = make_member(email="critical@etic-insa.com", groups=["critiques"])
    plain = make_member(email="plain@etic-insa.com")

    resp = client.get("/api/v1/members", headers=auth_headers(admin.google_sub, admin.email))
    rows = {row["id"]: row for row in resp.json()["items"]}
    flags = {
        member.id: (rows[str(member.id)]["is_protected"], rows[str(member.id)]["is_superadmin"])
        for member in (admin, superadmin, critical, plain)
    }
    assert flags == {
        admin.id: (False, False),
        superadmin.id: (True, True),
        critical.id: (True, False),
        plain.id: (False, False),
    }


def test_list_members_validates_filters(client, make_member, grant_permission):
    """Same validation as the delete-by-filters' (one shared model): unknown status or
    account type refused, as the sort keys are."""
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    for params in (
        {"status": "ghost"},
        {"account_type": "everyone"},
        {"limit": 0},
        {"sort_dir": "sideways"},
    ):
        assert client.get("/api/v1/members", params=params, headers=h).status_code == 422, params
    ok = client.get(
        "/api/v1/members", params={"status": "alumni", "account_type": "person"}, headers=h
    )
    assert ok.status_code == 200


def test_list_members_exposes_current_positions(
    client, make_member, make_position, grant_permission
):
    """A member's position shows up only for the mandate year we are currently in."""
    admin = _admin(make_member, grant_permission)
    holder = make_member(email="holder@etic-insa.com")
    former = make_member(email="former@etic-insa.com")
    position = make_position(code="resp_si", name="Responsable SI")

    session = SessionLocal()
    try:
        current = current_mandate_year(session)
        past_start = int(current.split("-")[0]) - 1
        session.add(Mandate(member_id=holder.id, position_id=position.id, mandate_year=current))
        session.add(
            Mandate(
                member_id=former.id,
                position_id=position.id,
                mandate_year=f"{past_start}-{past_start + 1}",
            )
        )
        session.commit()
    finally:
        session.close()

    resp = client.get("/api/v1/members", headers=auth_headers(admin.google_sub, admin.email))
    assert resp.status_code == 200
    by_email = {item["email"]: item["current_positions"] for item in resp.json()["items"]}
    assert by_email["holder@etic-insa.com"] == ["Responsable SI"]
    assert by_email["former@etic-insa.com"] == []
    assert by_email[admin.email] == []


def test_list_members_filter_by_status(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    make_member(email="alice2@etic-insa.com", status="active")
    make_member(email="bob2@etic-insa.com", status="alumni")

    resp = client.get(
        "/api/v1/members",
        params={"status": "alumni"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    emails = [i["email"] for i in resp.json()["items"]]
    assert emails == ["bob2@etic-insa.com"]


def test_list_members_search(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    make_member(email="findme@etic-insa.com", first_name="Findme")

    resp = client.get(
        "/api/v1/members",
        params={"search": "findme"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    emails = [i["email"] for i in resp.json()["items"]]
    assert emails == ["findme@etic-insa.com"]


def test_list_members_filter_by_group(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    grouped = make_member(groups=["special_group"])

    resp = client.get(
        "/api/v1/members",
        params={"group": "special_group"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    ids = [i["id"] for i in resp.json()["items"]]
    assert ids == [str(grouped.id)]


def test_list_members_filter_by_group_includes_inherited(
    client, make_member, make_position, grant_permission
):
    """A group imposed by the position held on the current mandate makes the holder a member
    of that group, so the filter must return them — even with no direct assignment."""
    admin = _admin(make_member, grant_permission)
    holder = make_position(code="resp_com", name="Responsable Com", groups=["com_group"])
    inheritor = make_member(email="inheritor@etic-insa.com")
    direct = make_member(email="direct@etic-insa.com", groups=["com_group"])
    # Same position, but on a past mandate year: the group is no longer held.
    former = make_member(email="former.com@etic-insa.com")

    session = SessionLocal()
    try:
        current = current_mandate_year(session)
        past_start = int(current.split("-")[0]) - 1
        session.add(Mandate(member_id=inheritor.id, position_id=holder.id, mandate_year=current))
        session.add(
            Mandate(
                member_id=former.id,
                position_id=holder.id,
                mandate_year=f"{past_start}-{past_start + 1}",
            )
        )
        session.commit()
    finally:
        session.close()

    resp = client.get(
        "/api/v1/members",
        params={"group": "com_group"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    body = resp.json()
    ids = {i["id"] for i in body["items"]}
    assert ids == {str(direct.id), str(inheritor.id)}
    # The total must agree with the rows, and a member matching both sources appears once.
    assert body["total"] == 2


def test_list_members_filter_by_group_counts_dual_source_once(
    client, make_member, make_position, grant_permission
):
    """Directly assigned *and* inherited from the position: one row, not two."""
    admin = _admin(make_member, grant_permission)
    position = make_position(code="resp_rh", name="Responsable RH", groups=["rh_group"])
    both = make_member(email="both@etic-insa.com", groups=["rh_group"])

    session = SessionLocal()
    try:
        session.add(
            Mandate(
                member_id=both.id,
                position_id=position.id,
                mandate_year=current_mandate_year(session),
            )
        )
        session.commit()
    finally:
        session.close()

    resp = client.get(
        "/api/v1/members",
        params={"group": "rh_group"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    body = resp.json()
    assert [i["id"] for i in body["items"]] == [str(both.id)]
    assert body["total"] == 1


def test_list_members_requires_permission(client, make_member):
    m = make_member()
    resp = client.get("/api/v1/members", headers=auth_headers(m.google_sub, m.email))
    assert resp.status_code == 403


def test_get_member_detail(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member(groups=["membre"])

    resp = client.get(
        f"/api/v1/members/{target.id}", headers=auth_headers(admin.google_sub, admin.email)
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["id"] == str(target.id)
    assert body["groups"] == ["membre"]
    assert body["group_names"] == {"membre": "Membre"}
    assert body["inherited_groups"] == []
    assert body["mandates"] == []
    assert set(body) == {
        "id",
        "google_sub",
        "email",
        "email_verified",
        "gender",
        "first_name",
        "last_name",
        "phone",
        "birth_date",
        "role",
        "status",
        "account_type",
        "hubspot_id",
        "slack_id",
        "notes",
        "profile_picture_url",
        "membership_form_url",
        "groups",
        "group_names",
        "inherited_groups",
        "mandates",
        "permissions",
        "created_at",
        "last_login_at",
        "is_superadmin",
        "scheduled_status",
    }
    assert body["account_type"] == "person"


def test_get_member_not_found(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.get(
        f"/api/v1/members/{uuid.uuid4()}", headers=auth_headers(admin.google_sub, admin.email)
    )
    assert resp.status_code == 404


# --- update ------------------------------------------------------------------


def test_update_member(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.patch(
        f"/api/v1/members/{target.id}",
        json={"first_name": "New"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    assert resp.json()["first_name"] == "New"


def test_update_member_null_clears_optional_field(client, make_member, grant_permission):
    """An explicit null empties the column: that is how the admin UI erases a field."""
    admin = _admin(make_member, grant_permission)
    target = make_member(email="clearme@etic-insa.com", first_name="Jean", last_name="Dupont")
    h = auth_headers(admin.google_sub, admin.email)
    client.patch(
        f"/api/v1/members/{target.id}",
        json={"phone": "0612345678", "birth_date": "1990-05-04", "hubspot_id": "83871199"},
        headers=h,
    )

    resp = client.patch(
        f"/api/v1/members/{target.id}",
        json={"phone": None, "birth_date": None, "hubspot_id": None, "last_name": None},
        headers=h,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["phone"] is None
    assert body["birth_date"] is None
    assert body["hubspot_id"] is None
    assert body["last_name"] is None
    # A field absent from the body is untouched.
    assert body["first_name"] == "Jean"


def test_update_member_omitted_field_is_untouched(client, make_member, grant_permission):
    """The counterpart: omitting a field must not clear it."""
    admin = _admin(make_member, grant_permission)
    target = make_member(email="keepme@etic-insa.com", first_name="Marie", last_name="Curie")
    h = auth_headers(admin.google_sub, admin.email)

    resp = client.patch(f"/api/v1/members/{target.id}", json={"first_name": "Marion"}, headers=h)
    assert resp.status_code == 200
    assert resp.json()["last_name"] == "Curie"


def test_update_member_rejects_null_on_required_field(client, make_member, grant_permission):
    """`email`, `status` and `account_type` back a member's identity: they can be changed,
    never emptied."""
    admin = _admin(make_member, grant_permission)
    target = make_member(email="required@etic-insa.com")
    h = auth_headers(admin.google_sub, admin.email)

    for field in ("email", "status", "account_type"):
        resp = client.patch(f"/api/v1/members/{target.id}", json={field: None}, headers=h)
        assert resp.status_code == 422, field
        assert resp.json()["error"]["details"]["field"] == field


def test_update_own_profile_null_clears_field(client, make_member, grant_permission):
    """`PATCH /me` follows the same rule, so a member can erase their own phone number."""
    grant_permission("membre", "eticmembers.profile.update")
    grant_permission("membre", "eticmembers.profile.read")
    me = make_member(email="self.clear@etic-insa.com", groups=["membre"])
    h = auth_headers(me.google_sub, me.email)
    client.patch("/api/v1/me", json={"phone": "0612345678"}, headers=h)

    resp = client.patch("/api/v1/me", json={"phone": None}, headers=h)
    assert resp.status_code == 200
    assert resp.json()["profile"]["phone"] is None


def test_theme_preference_defaults_to_system(client, make_member):
    me = make_member(email="theme.default@etic-insa.com")
    resp = client.get("/api/v1/me", headers=auth_headers(me.google_sub, me.email))
    assert resp.status_code == 200
    assert resp.json()["preferences"] == {"theme": "system"}


def test_theme_preference_needs_no_permission_and_persists(client, make_member):
    """A display choice is not profile data: a member holding no permission at all (so no
    ``profile.update``) may still pick a theme, and it is stored on the account."""
    me = make_member(email="theme.noperm@etic-insa.com")
    h = auth_headers(me.google_sub, me.email)

    resp = client.patch("/api/v1/me/preferences", json={"theme": "dark"}, headers=h)
    assert resp.status_code == 200
    assert resp.json()["preferences"]["theme"] == "dark"
    assert client.get("/api/v1/me", headers=h).json()["preferences"]["theme"] == "dark"

    # An empty body leaves the stored choice alone.
    resp = client.patch("/api/v1/me/preferences", json={}, headers=h)
    assert resp.json()["preferences"]["theme"] == "dark"


def test_theme_preference_rejects_unknown_values_and_fields(client, make_member):
    me = make_member(email="theme.invalid@etic-insa.com")
    h = auth_headers(me.google_sub, me.email)

    assert (
        client.patch("/api/v1/me/preferences", json={"theme": "blue"}, headers=h).status_code == 422
    )
    # extra="forbid": the endpoint is open to everyone, it must never become a way around the
    # permissions of PATCH /me.
    resp = client.patch(
        "/api/v1/me/preferences", json={"theme": "light", "phone": "0612345678"}, headers=h
    )
    assert resp.status_code == 422
    assert client.get("/api/v1/me", headers=h).json()["preferences"]["theme"] == "system"


def test_theme_preference_is_not_audited(client, make_member):
    from tests.conftest import audit_actions

    me = make_member(email="theme.audit@etic-insa.com")
    before = audit_actions()
    client.patch(
        "/api/v1/me/preferences",
        json={"theme": "light"},
        headers=auth_headers(me.google_sub, me.email),
    )
    assert audit_actions() == before


def test_theme_preference_requires_authentication(client):
    assert client.patch("/api/v1/me/preferences", json={"theme": "dark"}).status_code == 401


def test_update_member_forbids_google_sub_change(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.patch(
        f"/api/v1/members/{target.id}",
        json={"google_sub": "hacked"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


def test_update_member_status_disabled(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.patch(
        f"/api/v1/members/{target.id}",
        json={"status": "disabled"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    assert resp.json()["status"] == "disabled"


def test_update_member_notes(client, make_member, grant_permission):
    """A free-form note can be written, then cleared with an explicit null — on a person and
    on a functional account alike (the field belongs to neither type exclusively)."""
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)

    for account_type in ("person", "functional"):
        target = make_member(email=f"note.{account_type}@etic-insa.com", account_type=account_type)
        resp = client.patch(
            f"/api/v1/members/{target.id}",
            json={"notes": "Contact référent secteur associatif."},
            headers=h,
        )
        assert resp.status_code == 200, account_type
        assert resp.json()["notes"] == "Contact référent secteur associatif."

        resp = client.patch(f"/api/v1/members/{target.id}", json={"notes": None}, headers=h)
        assert resp.status_code == 200
        assert resp.json()["notes"] is None


def test_update_member_notes_too_long(client, make_member, grant_permission):
    """The default 800-character cap is enforced as a 422, not a database error."""
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.patch(
        f"/api/v1/members/{target.id}",
        json={"notes": "x" * 801},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


@pytest.mark.parametrize(
    ("field", "length"), [("first_name", 256), ("last_name", 256), ("role", 256), ("slack_id", 65)]
)
def test_update_member_text_over_column_width_is_422(
    client, make_member, grant_permission, field, length
):
    """Column widths are enforced by the schema: over them, PostgreSQL would raise a 500."""
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.patch(
        f"/api/v1/members/{target.id}",
        json={field: "x" * length},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


def test_notes_cap_is_driven_by_the_setting(client, make_member, grant_permission, monkeypatch):
    """The cap comes from ``settings.NOTES_MAX_LENGTH`` (env), not a hardcoded 800: lowering it
    rejects a note the default would have accepted."""
    from app.core.config import settings

    monkeypatch.setattr(settings, "NOTES_MAX_LENGTH", 10)
    admin = _admin(make_member, grant_permission)
    target = make_member()
    h = auth_headers(admin.google_sub, admin.email)

    resp = client.patch(f"/api/v1/members/{target.id}", json={"notes": "x" * 11}, headers=h)
    assert resp.status_code == 422

    resp = client.patch(f"/api/v1/members/{target.id}", json={"notes": "x" * 10}, headers=h)
    assert resp.status_code == 200
    assert resp.json()["notes"] == "x" * 10


def test_update_member_duplicate_email_409(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    make_member(email="existing@etic-insa.com")
    target = make_member()

    resp = client.patch(
        f"/api/v1/members/{target.id}",
        json={"email": "existing@etic-insa.com"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 409


# --- disable / delete ----------------------------------------------------------


def test_disable_member_endpoint(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.post(
        f"/api/v1/members/{target.id}/disable",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "disabled"
    assert body["disabled_at"] is not None


def test_delete_member_is_permanent(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.delete(
        f"/api/v1/members/{target.id}", headers=auth_headers(admin.google_sub, admin.email)
    )
    assert resp.status_code == 204

    get_resp = client.get(
        f"/api/v1/members/{target.id}", headers=auth_headers(admin.google_sub, admin.email)
    )
    assert get_resp.status_code == 404


def test_bulk_delete_members(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    a, b, kept = make_member(), make_member(), make_member()

    # A stale id (already deleted elsewhere) and a duplicate are skipped, not failures.
    resp = client.post(
        "/api/v1/members/delete",
        json={"ids": [str(a.id), str(b.id), str(a.id), str(uuid.uuid4())]},
        headers=h,
    )
    assert resp.status_code == 200
    assert resp.json() == {"deleted": 2}

    for gone in (a, b):
        assert client.get(f"/api/v1/members/{gone.id}", headers=h).status_code == 404
    assert client.get(f"/api/v1/members/{kept.id}", headers=h).status_code == 200


def test_bulk_delete_members_is_all_or_nothing(client, make_member, grant_permission):
    """One refused member (here a protected superadmin) aborts the whole batch: nothing is
    deleted, not even the members listed before it."""
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    plain = make_member()
    protected = _superadmin_via_group(make_member, grant_permission, "sa@etic-insa.com")

    resp = client.post(
        "/api/v1/members/delete", json={"ids": [str(plain.id), str(protected.id)]}, headers=h
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "protected_member"
    assert client.get(f"/api/v1/members/{plain.id}", headers=h).status_code == 200


def test_bulk_delete_members_refuses_self(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    other = make_member()

    resp = client.post(
        "/api/v1/members/delete", json={"ids": [str(other.id), str(admin.id)]}, headers=h
    )
    assert resp.status_code == 409
    assert resp.json()["error"]["details"]["reason"] == "self_delete"
    assert client.get(f"/api/v1/members/{other.id}", headers=h).status_code == 200


def test_bulk_delete_members_validation_and_permission(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    empty = client.post(
        "/api/v1/members/delete",
        json={"ids": []},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert empty.status_code == 422

    grant_permission("reader_group", "eticmembers.members.read")
    reader = make_member(groups=["reader_group"])
    target = make_member()
    denied = client.post(
        "/api/v1/members/delete",
        json={"ids": [str(target.id)]},
        headers=auth_headers(reader.google_sub, reader.email),
    )
    assert denied.status_code == 403


# --- delete by filters (« sélectionner les N éléments ») -------------------------


def _preview(client, h, action="delete", **filters):
    resp = client.post(
        "/api/v1/members/matching/preview",
        json={"filters": filters, "action": action},
        headers=h,
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def _delete_matching(client, h, expected_count, **filters):
    return client.post(
        "/api/v1/members/delete-matching",
        json={"filters": filters, "expected_count": expected_count},
        headers=h,
    )


def _exists(member_id) -> bool:
    session = SessionLocal()
    try:
        return session.get(Member, member_id) is not None
    finally:
        session.close()


def test_delete_matching_follows_the_list_filters(client, make_member, grant_permission):
    """Same filters, same rows as ``GET /members``: what the list counts is what goes."""
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    alumni_dupont = make_member(email="dupont.a@etic-insa.com", last_name="Dupont", status="alumni")
    make_member(email="dupont.b@etic-insa.com", last_name="Dupont", status="active")
    make_member(email="martin@etic-insa.com", last_name="Martin", status="alumni")
    make_member(email="dupont.f@etic-insa.com", account_type="functional", status="alumni")

    filters = {"account_type": "person", "status": "alumni", "search": "dupont"}
    listed = client.get("/api/v1/members", params=filters, headers=h).json()
    assert listed["total"] == 1
    assert _preview(client, h, **filters) == {
        "matched": 1,
        "affected": 1,
        "excluded_self": False,
        "excluded_protected": 0,
    }

    resp = _delete_matching(client, h, 1, **filters)
    assert resp.status_code == 200
    assert resp.json() == {"deleted": 1}
    assert not _exists(alumni_dupont.id)
    assert (
        client.get("/api/v1/members", params={"account_type": "person"}, headers=h).json()["total"]
        == 3
    )  # admin, dupont.b, martin
    assert (
        client.get("/api/v1/members", params={"account_type": "functional"}, headers=h).json()[
            "total"
        ]
        == 1
    )


def test_delete_matching_by_group(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    grant_permission("tresorier", "eticmembers.members.read")
    in_group = make_member(groups=["tresorier"])
    outside = make_member()

    resp = _delete_matching(client, h, 1, account_type="person", group="tresorier")
    assert resp.json() == {"deleted": 1}
    assert not _exists(in_group.id)
    assert _exists(outside.id)


def test_delete_matching_by_group_excludes_only_protected_in_scope(
    client, make_member, grant_permission
):
    """The protected members are looked up within the filtered rows only: a protected
    member outside the group is not counted as excluded."""
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    grant_permission("tresorier", "eticmembers.members.read")
    grant_permission("superadministrateur", "*")
    in_group = make_member(groups=["tresorier"])
    protected_in_group = make_member(groups=["tresorier", "superadministrateur"])
    make_member(groups=["superadministrateur"])  # protected, outside the group

    assert _preview(client, h, account_type="person", group="tresorier") == {
        "matched": 2,
        "affected": 1,
        "excluded_self": False,
        "excluded_protected": 1,
    }
    resp = _delete_matching(client, h, 1, account_type="person", group="tresorier")
    assert resp.json() == {"deleted": 1}
    assert not _exists(in_group.id)
    assert _exists(protected_in_group.id)


def test_delete_matching_count_mismatch_deletes_nothing(client, make_member, grant_permission):
    """A member added between the display and the confirmation: the count the admin typed no
    longer matches, 409 and nobody is deleted."""
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    a = make_member(status="alumni")
    assert _preview(client, h, account_type="person", status="alumni")["affected"] == 1
    b = make_member(status="alumni")

    resp = _delete_matching(client, h, 1, account_type="person", status="alumni")
    assert resp.status_code == 409
    details = resp.json()["error"]["details"]
    assert details["reason"] == "count_mismatch"
    assert details["expected_count"] == 1
    assert details["actual_count"] == 2
    assert _exists(a.id) and _exists(b.id)


def test_delete_matching_excludes_self_and_untouchable_protected(
    client, make_member, grant_permission
):
    """Own account and protected members (without the system-override authority) are set
    aside, not refused: the admin cannot uncheck rows on pages they never saw. The preview
    says how many, and ``expected_count`` counts only what really goes."""
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    plain = make_member()
    superadmin = _superadmin_via_group(make_member, grant_permission, "sa@etic-insa.com")
    grant_permission("critiques", "eticmembers.critical.manage")
    critical = make_member(groups=["critiques"])

    assert _preview(client, h, account_type="person") == {
        "matched": 4,
        "affected": 1,
        "excluded_self": True,
        "excluded_protected": 2,
    }
    # The list's total is not the count to confirm.
    assert _delete_matching(client, h, 4, account_type="person").status_code == 409

    resp = _delete_matching(client, h, 1, account_type="person")
    assert resp.json() == {"deleted": 1}
    assert not _exists(plain.id)
    assert _exists(admin.id) and _exists(superadmin.id) and _exists(critical.id)


def test_delete_matching_with_critical_authority_includes_protected(
    client, make_member, grant_permission
):
    """With ``eticmembers.critical.manage``, protected members are deletable — as in the ids
    mode — but never the actor's own account."""
    actor = _superadmin_via_group(make_member, grant_permission, "actor@etic-insa.com")
    h = auth_headers(actor.google_sub, actor.email)
    other_sa = _superadmin_via_group(make_member, grant_permission, "other@etic-insa.com")
    plain = make_member()

    assert _preview(client, h, account_type="person") == {
        "matched": 3,
        "affected": 2,
        "excluded_self": True,
        "excluded_protected": 0,
    }
    resp = _delete_matching(client, h, 2, account_type="person")
    assert resp.json() == {"deleted": 2}
    assert not _exists(other_sa.id) and not _exists(plain.id)
    assert _exists(actor.id)


def test_delete_matching_never_removes_last_superadmin(client, make_member, grant_permission):
    """The liveness invariant is not an exclusion: it fails the whole batch."""
    actor = _critical_admin(make_member, grant_permission)
    h = auth_headers(actor.google_sub, actor.email)
    plain = make_member()
    last_sa = _superadmin_via_group(make_member, grant_permission, "sa@etic-insa.com")

    resp = _delete_matching(client, h, 2, account_type="person")
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "last_superadmin"
    assert _exists(plain.id) and _exists(last_sa.id)


def test_delete_matching_is_audited_per_member(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    a, b = make_member(status="alumni"), make_member(status="alumni")

    assert _delete_matching(client, h, 2, account_type="person", status="alumni").status_code == 200

    session = SessionLocal()
    try:
        logs = session.query(Log).filter_by(action="member.deleted").all()
        assert {log.resource_id for log in logs} == {a.id, b.id}
        assert {log.actor_member_id for log in logs} == {admin.id}
    finally:
        session.close()


def test_delete_matching_validation_and_permission(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    target = make_member()

    # No account type ("every account of the instance"), unknown status, missing or zero
    # count, ids mixed in: all refused before anything is read.
    for body in (
        {"filters": {}, "expected_count": 1},
        {"filters": {"account_type": "everyone"}, "expected_count": 1},
        {"filters": {"account_type": "person", "status": "ghost"}, "expected_count": 1},
        {"filters": {"account_type": "person"}},
        {"filters": {"account_type": "person"}, "expected_count": 0},
        {"filters": {"account_type": "person"}, "expected_count": 1, "ids": [str(target.id)]},
    ):
        resp = client.post("/api/v1/members/delete-matching", json=body, headers=h)
        assert resp.status_code == 422, body
    # Preview: no account type, unknown or missing action.
    for body in (
        {"filters": {}, "action": "delete"},
        {"filters": {"account_type": "person"}, "action": "archive"},
        {"filters": {"account_type": "person"}},
    ):
        resp = client.post("/api/v1/members/matching/preview", json=body, headers=h)
        assert resp.status_code == 422, body

    grant_permission("reader_group", "eticmembers.members.read")
    reader = make_member(groups=["reader_group"])
    rh = auth_headers(reader.google_sub, reader.email)
    assert _delete_matching(client, rh, 1, account_type="person").status_code == 403
    preview = client.post(
        "/api/v1/members/matching/preview",
        json={"filters": {"account_type": "person"}, "action": "delete"},
        headers=rh,
    )
    assert preview.status_code == 403
    assert _exists(target.id)


# --- bulk status change (disable / reactivate) -----------------------------------


def _set_status(client, h, status, *members):
    return client.post(
        "/api/v1/members/status",
        json={"ids": [str(m.id) for m in members], "status": status},
        headers=h,
    )


def _status_matching(client, h, new_status, expected_count, **filters):
    return client.post(
        "/api/v1/members/status-matching",
        json={"filters": filters, "status": new_status, "expected_count": expected_count},
        headers=h,
    )


def _stored(member_id) -> Member:
    session = SessionLocal()
    try:
        return session.get(Member, member_id)
    finally:
        session.close()


def test_bulk_status_one_direction_per_call(client, make_member, grant_permission):
    """Never a toggle: disabling leaves the already-disabled members alone (not reactivated),
    reactivating leaves the others alone; only the changed ones are counted and journaled."""
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    active, alumni, disabled = (
        make_member(status="active"),
        make_member(status="alumni"),
        make_member(status="disabled"),
    )
    versions = {m.id: _stored(m.id).token_version for m in (active, alumni)}

    resp = _set_status(client, h, "disabled", active, alumni, disabled)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"changed": 2}
    assert _stored(disabled.id).status == "disabled"
    for m in (active, alumni):
        stored = _stored(m.id)
        assert stored.status == "disabled"
        assert stored.disabled_at is not None
    # Their sessions die with the disable, as with the per-member route.
    for member_id, version in versions.items():
        assert _stored(member_id).token_version > version

    resp = _set_status(client, h, "active", active, alumni, disabled, admin)
    assert resp.json() == {"changed": 3}  # admin was already active
    for m in (active, alumni, disabled):
        stored = _stored(m.id)
        assert stored.status == "active"
        assert stored.disabled_at is None

    session = SessionLocal()
    try:
        disabled_logs = session.query(Log).filter_by(action="member.disabled").all()
        assert {log.resource_id for log in disabled_logs} == {active.id, alumni.id}
        enabled_logs = session.query(Log).filter_by(action="member.updated").all()
        assert {log.resource_id for log in enabled_logs} == {active.id, alumni.id, disabled.id}
        assert all(log.new_value == {"status": "active"} for log in enabled_logs)
    finally:
        session.close()


def test_bulk_status_refuses_self_disable(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    other = make_member()

    resp = _set_status(client, h, "disabled", other, admin)
    assert resp.status_code == 409
    assert resp.json()["error"]["details"]["reason"] == "self_disable"
    assert _stored(other.id).status == "active"


def test_nobody_disables_or_deletes_their_own_account(client, make_member, grant_permission):
    """Every path refuses it the same way — the record's buttons and the edit form included."""
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    base = f"/api/v1/members/{admin.id}"

    for resp, reason in (
        (client.post(f"{base}/disable", headers=h), "self_disable"),
        (client.patch(base, json={"status": "disabled"}, headers=h), "self_disable"),
        (client.delete(base, headers=h), "self_delete"),
    ):
        assert resp.status_code == 409, resp.text
        assert resp.json()["error"]["details"]["reason"] == reason
    assert _stored(admin.id).status == "active"
    # Any other edit of one's own record still goes through.
    assert client.patch(base, json={"status": "alumni"}, headers=h).status_code == 200


def test_bulk_status_is_all_or_nothing(client, make_member, grant_permission):
    """A protected member out of the actor's authority fails the whole batch, either way."""
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    plain = make_member()
    protected = _superadmin_via_group(make_member, grant_permission, "sa@etic-insa.com")

    resp = _set_status(client, h, "disabled", plain, protected)
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "protected_member"
    assert _stored(plain.id).status == "active"

    grant_permission("critiques", "eticmembers.critical.manage")
    disabled_critical = make_member(groups=["critiques"], status="disabled")
    disabled_plain = make_member(status="disabled")
    resp = _set_status(client, h, "active", disabled_plain, disabled_critical)
    assert resp.status_code == 403
    assert _stored(disabled_plain.id).status == "disabled"


def test_bulk_status_never_disables_last_superadmin(client, make_member, grant_permission):
    actor = _critical_admin(make_member, grant_permission)
    h = auth_headers(actor.google_sub, actor.email)
    last_sa = _superadmin_via_group(make_member, grant_permission, "sa@etic-insa.com")

    resp = _set_status(client, h, "disabled", last_sa)
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "last_superadmin"
    assert _stored(last_sa.id).status == "active"


def test_status_matching_preview_and_change(client, make_member, grant_permission):
    """By filters: the preview counts only what would change — own account (even for a
    disable, which the ids mode allows) and untouchable protected members excluded, the
    already-disabled ones left aside — and that count is the one to confirm."""
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    plain = make_member()
    already = make_member(status="disabled")
    protected = _superadmin_via_group(make_member, grant_permission, "sa@etic-insa.com")

    assert _preview(client, h, "disable", account_type="person") == {
        "matched": 4,
        "affected": 1,
        "excluded_self": True,
        "excluded_protected": 1,
    }
    assert _preview(client, h, "enable", account_type="person") == {
        "matched": 4,
        "affected": 1,
        "excluded_self": False,
        "excluded_protected": 0,
    }

    resp = _status_matching(client, h, "active", 1, account_type="person", status="disabled")
    assert resp.json() == {"changed": 1}
    assert _stored(already.id).status == "active"

    assert _status_matching(client, h, "disabled", 3, account_type="person").status_code == 409
    resp = _status_matching(client, h, "disabled", 2, account_type="person")
    assert resp.json() == {"changed": 2}
    assert _stored(plain.id).status == "disabled" and _stored(already.id).status == "disabled"
    assert _stored(protected.id).status == "active"
    assert _stored(admin.id).status == "active"


def test_bulk_status_validation_and_permission(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    target = make_member()

    # « alumni » is a membership change, made member by member — not a bulk status.
    assert _set_status(client, h, "alumni", target).status_code == 422
    assert _set_status(client, h, "disabled").status_code == 422  # no ids
    assert _status_matching(client, h, "disabled", 1).status_code == 422  # no account type

    grant_permission("reader_group", "eticmembers.members.read")
    reader = make_member(groups=["reader_group"])
    rh = auth_headers(reader.google_sub, reader.email)
    assert _set_status(client, rh, "disabled", target).status_code == 403
    assert _status_matching(client, rh, "disabled", 1, account_type="person").status_code == 403
    assert _stored(target.id).status == "active"


@pytest.mark.parametrize("action", ["delete", "disable", "delete-matching", "disable-matching"])
def test_bulk_actions_cost_two_statements_per_member(
    client, make_member, grant_permission, sql_counter, action
):
    """The guards are held once for the whole batch: each extra member costs only its own
    write and its journal entry. Before the batch guards, the ids mode read the member,
    its permissions and the active superadmins again for each one — 6 statements."""
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)

    def cost(n: int) -> int:
        tag = uuid.uuid4().hex[:8]
        members = [make_member(email=f"{tag}-{i}@etic-insa.com") for i in range(n)]
        filters = {"account_type": "person", "search": tag}
        sql_counter.reset()
        if action == "delete":
            resp = client.post(
                "/api/v1/members/delete", json={"ids": [str(m.id) for m in members]}, headers=h
            )
        elif action == "disable":
            resp = _set_status(client, h, "disabled", *members)
        elif action == "delete-matching":
            resp = _delete_matching(client, h, n, **filters)
        else:
            resp = _status_matching(client, h, "disabled", n, **filters)
        assert resp.status_code == 200, resp.text
        return sql_counter.count

    cost(1)  # chauffe les caches (réglages), comme le trafic réel
    assert cost(8) - cost(3) == 2 * 5


# --- group assignment ----------------------------------------------------------


def test_assign_and_remove_group(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    make_member(groups=["tresorier"])  # ensure the (non-system) group exists
    target = make_member()

    resp = client.post(
        f"/api/v1/members/{target.id}/groups",
        json={"group_code": "tresorier"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    assert resp.json() == {
        "member_id": str(target.id),
        "group_code": "tresorier",
        "assigned": True,
    }

    resp2 = client.delete(
        f"/api/v1/members/{target.id}/groups/tresorier",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp2.status_code == 200
    assert resp2.json() == {
        "member_id": str(target.id),
        "group_code": "tresorier",
        "removed": True,
    }


def test_assign_group_duplicate_409(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member(groups=["tresorier"])

    resp = client.post(
        f"/api/v1/members/{target.id}/groups",
        json={"group_code": "tresorier"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 409


def test_assign_group_unknown_code_404(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.post(
        f"/api/v1/members/{target.id}/groups",
        json={"group_code": "does_not_exist"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 404


def test_remove_group_not_assigned_404(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()
    grant_permission("tresorier", "eticmembers.org.read")  # ensure the group exists

    resp = client.delete(
        f"/api/v1/members/{target.id}/groups/tresorier",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 404


def test_group_endpoints_require_permission(client, make_member):
    m = make_member()
    resp = client.post(
        f"/api/v1/members/{m.id}/groups",
        json={"group_code": "tresorier"},
        headers=auth_headers(m.google_sub, m.email),
    )
    assert resp.status_code == 403


# --- anti-privilege-escalation (ARCHITECTURE.md §10, cahier §18.3) -------------


def test_anti_escalation_self_system_group_refused(client, make_member, grant_permission):
    """A member with groups.manage cannot add themselves to a system/critical group,
    even if that group carries no extra permission."""
    from app.core.db import SessionLocal
    from app.models import Group

    grant_permission("manager", "eticmembers.access.manage")
    actor = make_member(groups=["manager"])

    session = SessionLocal()
    try:
        session.add(Group(code="critical_empty", name="Critical Empty", is_system=True))
        session.commit()
    finally:
        session.close()

    resp = client.post(
        f"/api/v1/members/{actor.id}/groups",
        json={"group_code": "critical_empty"},
        headers=auth_headers(actor.google_sub, actor.email),
    )
    # Stopped by the target-independent authority gate, which runs before the self-escalation
    # check: `groups.manage` alone never confers power over a critical group.
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["critical_groups"] == ["critical_empty"]


def test_anti_escalation_self_system_group_refused_even_with_system_authority(
    client, make_member, grant_permission
):
    """Holding the system authority lets you manage critical groups — for *others*, not to
    hand one to yourself."""
    from app.core.db import SessionLocal
    from app.models import Group

    grant_permission("manager", "eticmembers.access.manage")
    grant_permission("manager", "eticmembers.critical.manage")
    actor = make_member(groups=["manager"])

    session = SessionLocal()
    try:
        session.add(Group(code="critical_empty", name="Critical Empty", is_system=True))
        session.commit()
    finally:
        session.close()

    resp = client.post(
        f"/api/v1/members/{actor.id}/groups",
        json={"group_code": "critical_empty"},
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "self_escalation"


def test_anti_escalation_self_permission_gain_refused(client, make_member, grant_permission):
    """Even a non-system group is refused for self-assignment if it would grant a new
    effective permission."""
    grant_permission("manager", "eticmembers.access.manage")
    grant_permission("elevated", "eticmembers.members.manage")
    actor = make_member(groups=["manager"])

    resp = client.post(
        f"/api/v1/members/{actor.id}/groups",
        json={"group_code": "elevated"},
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 403


def test_non_self_group_assignment_by_manager_allowed(client, make_member, grant_permission):
    """The same elevation is fine when applied to someone else — provided the manager holds
    the granted rights themselves (nemo dat quod non habet)."""
    grant_permission("manager", "eticmembers.access.manage")
    grant_permission("manager", "eticmembers.members.manage")
    grant_permission("elevated", "eticmembers.members.manage")
    actor = make_member(groups=["manager"])
    target = make_member()

    resp = client.post(
        f"/api/v1/members/{target.id}/groups",
        json={"group_code": "elevated"},
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 200


def test_anti_escalation_granting_rights_one_lacks_to_a_third_party_refused(
    client, make_member, grant_permission
):
    """T2 — escalation by identity fabrication: the id comparison of the old self-escalation
    guard is defeated by simply creating the "someone else" at one's own Gmail address.

    The actor holds ``access.manage`` (and ``members.manage``, to create the decoy) but not
    ``system.manage``: they must not be able to hand ``system.manage`` to *any* member, and
    certainly not to the second account they just created for themselves."""
    grant_permission("manager", "eticmembers.access.manage")
    grant_permission("manager", "eticmembers.members.manage")
    grant_permission("puissant", "eticmembers.system.manage")  # non-system group, powerful perm
    actor = make_member(groups=["manager"])
    h = auth_headers(actor.google_sub, actor.email)

    # 1. The attacker creates a member at an e-mail *they* control (no google_sub: bootstrap).
    created = client.post(
        "/api/v1/members",
        json={"email": "attacker.perso@gmail.com", "first_name": "A", "last_name": "B"},
        headers=h,
    )
    assert created.status_code == 201
    decoy_id = created.json()["id"]

    # 2. …and tries to hand it a group carrying rights they do not hold.
    resp = client.post(
        f"/api/v1/members/{decoy_id}/groups",
        json={"group_code": "puissant"},
        headers=h,
    )
    assert resp.status_code == 403
    details = resp.json()["error"]["details"]
    assert details["reason"] == "grant_escalation"
    assert details["missing_permissions"] == ["eticmembers.system.manage"]


def test_self_assignment_without_escalation_allowed(client, make_member, grant_permission):
    """Adding oneself to a non-system group that grants no new permission is fine."""
    grant_permission("manager", "eticmembers.access.manage")
    actor = make_member(groups=["manager"])
    # "manager" already grants groups.manage; re-add via a synonym group with the same perm.
    grant_permission("manager_twin", "eticmembers.access.manage")

    resp = client.post(
        f"/api/v1/members/{actor.id}/groups",
        json={"group_code": "manager_twin"},
        headers=auth_headers(actor.google_sub, actor.email),
    )
    assert resp.status_code == 200


# --- authority over a protected member (T1/T3/T4) -------------------------------


def _superadmin_via_group(make_member, grant_permission, email):
    grant_permission("superadministrateur", "*")
    return make_member(groups=["superadministrateur"], email=email)


def _bootstrap_superadmin(email="superadmin@etic-insa.com"):
    """The seed's superadministrateur: wildcard group, never logged in (bootstrap google_sub)."""
    session = SessionLocal()
    try:
        group = Group(code="superadministrateur", name="Super administrateur", is_system=True)
        perm = Permission(code="*", name="Superadministrateur", is_system=True)
        session.add_all([group, perm])
        session.flush()
        session.add(GroupPermission(group_id=group.id, permission_id=perm.id))
        member = Member(
            google_sub=f"bootstrap:{email}",
            email=email,
            email_verified=False,
            first_name="Super",
            last_name="Admin",
            status="active",
        )
        session.add(member)
        session.flush()
        session.add(MemberGroup(member_id=member.id, group_id=group.id))
        session.commit()
        session.refresh(member)
        session.expunge(member)
        return member
    finally:
        session.close()


def test_bootstrap_relink_hijack_by_email_change_refused(client, make_member, grant_permission):
    """T1 — the identity anchor of an unclaimed superadmin row must not be movable.

    Full abuse path: ``members.manage`` re-points the seed superadmin's e-mail at the
    attacker's Gmail, then logs in with that Google account — ``_try_bootstrap_relink`` hands
    them the row, wildcard included. The e-mail is the anchor: it cannot be mutable by the very
    people it is supposed to keep out."""
    admin = _admin(make_member, grant_permission)  # members.manage + access.manage, no wildcard
    victim = _bootstrap_superadmin()

    resp = client.patch(
        f"/api/v1/members/{victim.id}",
        json={"email": "attacker.perso@gmail.com"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "protected_member"

    # …and the takeover login therefore finds nothing to claim.
    hijack = client.get(
        "/api/v1/me", headers=auth_headers("attacker-sub", "attacker.perso@gmail.com")
    )
    assert hijack.status_code == 404


def test_email_change_on_unclaimed_row_requires_holding_its_rights(
    client, make_member, grant_permission
):
    """T1 (general case) — any *unclaimed* row is claimable by whoever controls its e-mail, so
    re-pointing it is a grant of everything it holds: only an actor already holding those rights
    may do it."""
    admin = _admin(make_member, grant_permission)
    grant_permission("puissant", "eticmembers.system.manage")
    created = client.post(
        "/api/v1/members",
        json={"email": "invite@etic-insa.com"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    target_id = created.json()["id"]
    # Granted out of band: the point here is the *e-mail* of a row that already carries rights
    # (a legitimately-invited officer, say), not how it got them.
    session = SessionLocal()
    try:
        group = session.query(Group).filter_by(code="puissant").one()
        session.add(MemberGroup(member_id=uuid.UUID(target_id), group_id=group.id))
        session.commit()
    finally:
        session.close()

    resp = client.patch(
        f"/api/v1/members/{target_id}",
        json={"email": "attacker.perso@gmail.com"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 403
    details = resp.json()["error"]["details"]
    assert details["reason"] == "identity_anchor_escalation"
    assert details["missing_permissions"] == ["eticmembers.system.manage"]


def test_email_change_on_harmless_unclaimed_row_moves_the_anchor(
    client, make_member, grant_permission
):
    """Fixing a typo on an invitation stays possible — and the ``bootstrap:`` anchor follows the
    new e-mail, so the old address can no longer claim the row."""
    admin = _admin(make_member, grant_permission)
    created = client.post(
        "/api/v1/members",
        json={"email": "typo@etic-insa.com"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    target_id = created.json()["id"]

    resp = client.patch(
        f"/api/v1/members/{target_id}",
        json={"email": "fixed@etic-insa.com"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    assert resp.json()["google_sub"] == "bootstrap:fixed@etic-insa.com"

    # The stale address claims nothing; the corrected one claims the row.
    assert (
        client.get("/api/v1/me", headers=auth_headers("s1", "typo@etic-insa.com")).status_code
        == 404
    )
    assert (
        client.get("/api/v1/me", headers=auth_headers("s2", "fixed@etic-insa.com")).status_code
        == 200
    )


def test_members_manage_cannot_disable_a_superadmin(client, make_member, grant_permission):
    """T3 — decapitation: ``members.manage`` must not be able to disable the holders of the
    wildcard (the listing even points them out with ``is_superadmin``)."""
    admin = _admin(make_member, grant_permission)
    _bootstrap_superadmin()
    other = _superadmin_via_group(make_member, grant_permission, "sa2@etic-insa.com")
    h = auth_headers(admin.google_sub, admin.email)

    for path, payload in (
        (f"/api/v1/members/{other.id}/disable", None),
        (f"/api/v1/members/{other.id}", {"status": "disabled"}),
    ):
        resp = (
            client.post(path, headers=h)
            if payload is None
            else client.patch(path, json=payload, headers=h)
        )
        assert resp.status_code == 403
        assert resp.json()["error"]["details"]["reason"] == "protected_member"

    deleted = client.delete(f"/api/v1/members/{other.id}", headers=h)
    assert deleted.status_code == 403
    assert deleted.json()["error"]["details"]["reason"] == "protected_member"


def test_last_superadmin_cannot_be_disabled_nor_demoted(client, make_member, grant_permission):
    """T4 — no « dernier superadministrateur » guard: the sole holder of the wildcard could
    remove their own group (or be disabled) and lock the instance for good."""
    sa = _superadmin_via_group(make_member, grant_permission, "sa@etic-insa.com")
    h = auth_headers(sa.google_sub, sa.email)

    # Self-demotion: the member↔group edge was unprotected even though the group is.
    demote = client.delete(f"/api/v1/members/{sa.id}/groups/superadministrateur", headers=h)
    assert demote.status_code == 403
    assert demote.json()["error"]["details"]["reason"] == "last_superadmin"

    # Disabling or deleting them: by another administrator (one's own account is refused
    # earlier, for everyone), holding the critical authority so that only this guard speaks.
    other = _critical_admin(make_member, grant_permission)
    oh = auth_headers(other.google_sub, other.email)

    disable = client.post(f"/api/v1/members/{sa.id}/disable", headers=oh)
    assert disable.status_code == 403
    assert disable.json()["error"]["details"]["reason"] == "last_superadmin"

    delete = client.delete(f"/api/v1/members/{sa.id}", headers=oh)
    assert delete.status_code == 403
    assert delete.json()["error"]["details"]["reason"] == "last_superadmin"


def test_superadmin_demotable_once_a_second_one_exists(client, make_member, grant_permission):
    """The guard is about the *last* one: with a spare superadmin, demotion is allowed again."""
    sa = _superadmin_via_group(make_member, grant_permission, "sa@etic-insa.com")
    _superadmin_via_group(make_member, grant_permission, "sa2@etic-insa.com")
    h = auth_headers(sa.google_sub, sa.email)

    resp = client.delete(f"/api/v1/members/{sa.id}/groups/superadministrateur", headers=h)
    assert resp.status_code == 200


def test_disabled_superadmin_does_not_count_as_a_spare(client, make_member, grant_permission):
    """A disabled superadmin cannot log in, so they cannot rescue anything: they do not count."""
    sa = _superadmin_via_group(make_member, grant_permission, "sa@etic-insa.com")
    ghost = _superadmin_via_group(make_member, grant_permission, "ghost@etic-insa.com")
    session = SessionLocal()
    try:
        session.query(Member).filter_by(id=ghost.id).update({"status": "disabled"})
        session.commit()
    finally:
        session.close()

    other = _critical_admin(make_member, grant_permission)
    resp = client.post(
        f"/api/v1/members/{sa.id}/disable", headers=auth_headers(other.google_sub, other.email)
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["reason"] == "last_superadmin"


# --- sorting & last login ------------------------------------------------------


def test_list_members_sort_by_name_uses_first_name(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    make_member(last_name="Zoubida", first_name="Charlie")
    make_member(last_name="Abbas", first_name="Alice")
    make_member(last_name="Martin", first_name="Bob")

    resp = client.get(
        "/api/v1/members",
        params={"sort_by": "name", "sort_dir": "asc", "account_type": "person"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    # "name" mirrors the displayed "Prénom Nom": it sorts on the first name.
    first_names = [i["first_name"] for i in resp.json()["items"]]
    assert first_names == sorted(first_names)


def test_list_members_sort_treats_null_date_as_oldest(client, make_member, grant_permission):
    """A NULL date means « jamais » — the oldest value — in either sort direction:
    last when sorting most-recent-first, first when sorting oldest-first."""
    from datetime import UTC, datetime

    admin = _admin(make_member, grant_permission)
    make_member(email="logged-in@etic-insa.com")
    make_member(email="never@etic-insa.com")  # last_login_at stays NULL

    session = SessionLocal()
    try:
        member = session.query(Member).filter_by(email="logged-in@etic-insa.com").one()
        member.last_login_at = datetime(2026, 1, 1, tzinfo=UTC)
        session.commit()
    finally:
        session.close()

    def rank(sort_dir, email):
        resp = client.get(
            "/api/v1/members",
            params={"sort_by": "last_login_at", "sort_dir": sort_dir, "account_type": "person"},
            headers=auth_headers(admin.google_sub, admin.email),
        )
        assert resp.status_code == 200
        return [i["email"] for i in resp.json()["items"]].index(email)

    # Most-recent-first: the dated member comes before the never-logged-in one (NULL last).
    assert rank("desc", "logged-in@etic-insa.com") < rank("desc", "never@etic-insa.com")
    # Oldest-first: the never-logged-in one leads, the dated member trails (NULL first).
    assert rank("asc", "never@etic-insa.com") < rank("asc", "logged-in@etic-insa.com")


def test_list_members_sort_by_current_position(
    client, make_member, make_position, grant_permission
):
    """Trier sur « Poste » range les postes de l'année en cours par ordre alphabétique."""
    admin = _admin(make_member, grant_permission)
    tresorier = make_member(email="tresorier@etic-insa.com")
    charge = make_member(email="charge@etic-insa.com")
    make_member(email="sans-poste@etic-insa.com")

    session = SessionLocal()
    try:
        current = current_mandate_year(session)
        session.add(
            Mandate(
                member_id=tresorier.id,
                position_id=make_position(code="tresorier", name="Trésorier").id,
                mandate_year=current,
            )
        )
        session.add(
            Mandate(
                member_id=charge.id,
                position_id=make_position(code="charge_com", name="Chargé Commercial").id,
                mandate_year=current,
            )
        )
        session.commit()
    finally:
        session.close()

    def emails(sort_dir):
        resp = client.get(
            "/api/v1/members",
            params={
                "sort_by": "current_positions",
                "sort_dir": sort_dir,
                "account_type": "person",
            },
            headers=auth_headers(admin.google_sub, admin.email),
        )
        assert resp.status_code == 200
        return [item["email"] for item in resp.json()["items"]]

    ascending = emails("asc")
    assert ascending[:2] == ["charge@etic-insa.com", "tresorier@etic-insa.com"]
    assert emails("desc")[:2] == ["tresorier@etic-insa.com", "charge@etic-insa.com"]
    # « Sans poste » n'est pas un poste qui vaudrait moins que les autres : dans les deux sens,
    # les membres qui en ont un passent devant (sinon un tri croissant n'afficherait que des
    # « — » sur la première page). L'admin, sans poste lui non plus, ferme la liste.
    assert set(ascending[2:]) == {"sans-poste@etic-insa.com", admin.email}


def test_list_members_sort_by_position_ignores_other_years(
    client, make_member, make_position, grant_permission
):
    """Le tri lit la même chose que la colonne : le poste de l'année en cours, pas un ancien."""
    admin = _admin(make_member, grant_permission)
    former = make_member(email="ancien@etic-insa.com")

    session = SessionLocal()
    try:
        current = current_mandate_year(session)
        past_start = int(current.split("-")[0]) - 1
        session.add(
            Mandate(
                member_id=former.id,
                position_id=make_position(code="ancien_president", name="Ancien Président").id,
                mandate_year=f"{past_start}-{past_start + 1}",
            )
        )
        session.commit()
    finally:
        session.close()

    resp = client.get(
        "/api/v1/members",
        params={"sort_by": "current_positions", "sort_dir": "asc", "account_type": "person"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    items = resp.json()["items"]
    # Aucun poste sur l'année en cours : la ligne est traitée comme « sans poste ».
    assert all(item["current_positions"] == [] for item in items)


def test_list_members_invalid_sort_field(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.get(
        "/api/v1/members",
        params={"sort_by": "not_a_column"},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


def test_last_login_recorded_on_authenticated_request(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()

    # A freshly created member has never authenticated.
    detail = client.get(
        f"/api/v1/members/{target.id}", headers=auth_headers(admin.google_sub, admin.email)
    ).json()
    assert detail["last_login_at"] is None

    # The target uses the auth service (any authenticated call) -> last_login_at is set.
    me = client.get("/api/v1/me", headers=auth_headers(target.google_sub, target.email))
    assert me.status_code == 200

    detail = client.get(
        f"/api/v1/members/{target.id}", headers=auth_headers(admin.google_sub, admin.email)
    ).json()
    assert detail["last_login_at"] is not None


# --- hubspot_id: identity-matching key (unique, numeric) ---------------------------------------


def _create_payload(email: str, hubspot_id: str | None) -> dict:
    return {
        "email": email,
        "first_name": "Ada",
        "last_name": "Lovelace",
        "hubspot_id": hubspot_id,
    }


def test_hubspot_id_must_be_unique_on_create_and_update(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)

    first = client.post(
        "/api/v1/members", json=_create_payload("a@etic-insa.com", "83871199"), headers=h
    )
    assert first.status_code == 201, first.text

    dup = client.post(
        "/api/v1/members", json=_create_payload("b@etic-insa.com", "83871199"), headers=h
    )
    assert dup.status_code == 409
    assert dup.json()["error"]["details"] == {"field": "hubspot_id", "reason": "hubspot_id_taken"}

    other = make_member()
    resp = client.patch(f"/api/v1/members/{other.id}", json={"hubspot_id": "83871199"}, headers=h)
    assert resp.status_code == 409
    assert resp.json()["error"]["details"]["field"] == "hubspot_id"
    # The refused write left the member intact.
    assert client.get(f"/api/v1/members/{other.id}", headers=h).json()["hubspot_id"] is None

    # Several NULLs are fine (partial index); re-saving one's own value is a no-op.
    assert (
        client.patch(
            f"/api/v1/members/{other.id}", json={"hubspot_id": None}, headers=h
        ).status_code
        == 200
    )
    own = first.json()["id"]
    assert (
        client.patch(
            f"/api/v1/members/{own}", json={"hubspot_id": "83871199"}, headers=h
        ).status_code
        == 200
    )


def test_hubspot_id_is_a_numeric_user_id(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    target = make_member()

    for bad in ("abc", "1234-5678", "ada@etic-insa.com", "1" * 21):
        resp = client.patch(f"/api/v1/members/{target.id}", json={"hubspot_id": bad}, headers=h)
        assert resp.status_code == 422, bad
        resp = client.post(
            "/api/v1/members", json=_create_payload("c@etic-insa.com", bad), headers=h
        )
        assert resp.status_code == 422, bad

    # Surrounding whitespace is tolerated, a blank clears the field.
    resp = client.patch(f"/api/v1/members/{target.id}", json={"hubspot_id": " 42 "}, headers=h)
    assert resp.status_code == 200 and resp.json()["hubspot_id"] == "42"
    resp = client.patch(f"/api/v1/members/{target.id}", json={"hubspot_id": "  "}, headers=h)
    assert resp.status_code == 200 and resp.json()["hubspot_id"] is None


def test_writing_a_hubspot_id_requires_holding_the_members_rights(
    client, make_member, grant_permission
):
    """ETIC Docs binds a HubSpot user to the member carrying its id, with that member's rights:
    writing someone's ``hubspot_id`` hands their rights to whoever owns that HubSpot account —
    the writer's own included. Same rule as the e-mail anchor: hold everything they hold."""
    admin = _admin(make_member, grant_permission)
    h = auth_headers(admin.google_sub, admin.email)
    grant_permission("docs_admin", "eticdocs.manage")
    privileged = make_member(groups=["docs_admin"], email="docs.admin@etic-insa.com")

    resp = client.patch(
        f"/api/v1/members/{privileged.id}", json={"hubspot_id": "83871199"}, headers=h
    )
    assert resp.status_code == 403
    details = resp.json()["error"]["details"]
    assert details["reason"] == "identity_anchor_escalation"
    assert details["missing_permissions"] == ["eticdocs.manage"]
    assert client.get(f"/api/v1/members/{privileged.id}", headers=h).json()["hubspot_id"] is None

    # A member whose rights the actor already holds: allowed, as is the actor's own record.
    ordinary = make_member(email="ordinary@etic-insa.com")
    for target in (ordinary, admin):
        resp = client.patch(
            f"/api/v1/members/{target.id}",
            json={"hubspot_id": str(70000 + len(target.email))},
            headers=h,
        )
        assert resp.status_code == 200, resp.text

    # Once the actor holds the permission, the same write goes through — and clearing it
    # (which transfers nothing) never needed it.
    grant_permission("admin_group", "eticdocs.manage")
    assert (
        client.patch(
            f"/api/v1/members/{privileged.id}", json={"hubspot_id": "83871199"}, headers=h
        ).status_code
        == 200
    )
    grant_permission("docs_admin", "eticdocs.extra")
    assert (
        client.patch(
            f"/api/v1/members/{privileged.id}", json={"hubspot_id": None}, headers=h
        ).status_code
        == 200
    )
