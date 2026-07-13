"""CSV member-import utility tests (/members/import/*).

The invariants worth protecting: nothing is written before the commit, an imported member
is exactly what the creation form would have produced, and an existing member is never
touched without an explicit per-row decision.
"""

from __future__ import annotations

from app.core.db import SessionLocal
from app.models import Log, Member, MemberImportDraft
from app.services.member_import import (
    ETIC_SAMPLE_HEADERS,
    IMPORT_FIELDS,
    NON_IMPORTABLE_FIELDS,
)
from tests.conftest import auth_headers


def _admin(make_member, grant_permission):
    grant_permission("importer", "eticmembers.members.manage")
    return make_member(sub="admin-import", email="admin.import@etic-insa.com", groups=["importer"])


def _row(key: str, email: str, mode: str = "create", **values):
    return {"key": key, "mode": mode, "values": {"email": email, **values}}


def _validate(client, admin, rows):
    resp = client.post(
        "/api/v1/members/import/validate",
        json={"rows": rows},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def _commit(client, admin, rows):
    return client.post(
        "/api/v1/members/import/commit",
        json={"rows": rows},
        headers=auth_headers(admin.google_sub, admin.email),
    )


def _member(email: str) -> Member | None:
    session = SessionLocal()
    try:
        return session.query(Member).filter_by(email=email).one_or_none()
    finally:
        session.close()


def _count_members() -> int:
    session = SessionLocal()
    try:
        return session.query(Member).count()
    finally:
        session.close()


# --------------------------------------------------------------------------- #
# Permissions                                                                  #
# --------------------------------------------------------------------------- #


def test_import_requires_members_manage(client, make_member, grant_permission):
    grant_permission("readonly", "eticmembers.members.read")
    reader = make_member(groups=["readonly"])
    headers = auth_headers(reader.google_sub, reader.email)

    for path in ("/api/v1/members/import/schema", "/api/v1/members/import/draft"):
        resp = client.get(path, headers=headers)
        assert resp.status_code == 403, path
        assert resp.json()["error"]["code"] == "forbidden"

    for path in ("/api/v1/members/import/validate", "/api/v1/members/import/commit"):
        resp = client.post(path, json={"rows": []}, headers=headers)
        assert resp.status_code == 403, path
        assert resp.json()["error"]["code"] == "forbidden"

    resp = client.put("/api/v1/members/import/draft", json={"payload": {}}, headers=headers)
    assert resp.status_code == 403
    assert client.delete("/api/v1/members/import/draft", headers=headers).status_code == 403


# --------------------------------------------------------------------------- #
# Model evolution (cahier §8.2, « règle d'évolution »)                          #
# --------------------------------------------------------------------------- #


def test_every_member_column_is_importable_or_explicitly_excluded():
    """A new column on ``members`` must be classified, not silently forgotten.

    The import, the editable table and the ETIC sample file all derive from ``FIELD_SPECS``,
    so a field added to the model but not here would be settable through the creation form
    and unreachable through the import — two ways of creating a member that do not produce
    the same one. This test is the enforcement of the cahier's rule: adding a column fails
    the suite until it is either made importable or excluded *with its reason*.
    """
    columns = {column.key for column in Member.__table__.columns}
    classified = set(IMPORT_FIELDS) | set(NON_IMPORTABLE_FIELDS)

    unclassified = columns - classified
    assert not unclassified, (
        f"Colonne(s) de `members` non classée(s) : {sorted(unclassified)}. Ajoutez-la aux champs "
        "importables (FIELD_SPECS — elle apparaîtra dans le tableau d'import et dans le fichier "
        "d'exemple ETIC Members) ou à NON_IMPORTABLE_FIELDS avec sa raison. Voir cahier §8.2."
    )
    # Symmetrically, nothing may be classified that is not a real column any more.
    assert not classified - columns, sorted(classified - columns)


def test_the_etic_sample_stays_the_complete_one():
    """The ETIC sample must carry every importable field: it is the model an admin downloads
    to fill in *all* the information about a member (cahier §17.4)."""
    assert len(ETIC_SAMPLE_HEADERS) == len(IMPORT_FIELDS)


# --------------------------------------------------------------------------- #
# Schema (drives the CSV mapping and the sample file)                          #
# --------------------------------------------------------------------------- #


def test_schema_exposes_fields_and_google_sample(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.get(
        "/api/v1/members/import/schema", headers=auth_headers(admin.google_sub, admin.email)
    )
    assert resp.status_code == 200
    body = resp.json()

    fields = {f["key"]: f for f in body["fields"]}
    assert fields["email"]["required"] is True
    assert all(not f["required"] for k, f in fields.items() if k != "email")
    # Neither the account type nor the functional-only role is importable.
    assert "account_type" not in fields and "role" not in fields
    # Google spreads phones over several columns; the mapping keeps them in priority order.
    assert fields["phone"]["csv_headers"][0] == "Mobile Phone"

    # The sample must stay uploadable to Google as-is: template headers, nothing else.
    assert body["sample_headers"][:3] == [
        "First Name [Required]",
        "Last Name [Required]",
        "Email Address [Required]",
    ]
    assert all(len(row) == len(body["sample_headers"]) for row in body["sample_rows"])
    password_col = body["sample_headers"].index("Password [Required]")
    org_unit_col = body["sample_headers"].index("Org Unit Path [Required]")
    for row in body["sample_rows"]:
        # Google refuses a new account without these two.
        assert row[password_col] and row[org_unit_col]
    # Google has no column for these, so its template can never carry them.
    google_fields = {
        f["key"]
        for f in body["fields"]
        if any(h in body["sample_headers"] for h in f["csv_headers"])
    }
    assert "birth_date" not in google_fields and "status" not in google_fields


def test_etic_sample_covers_every_importable_field(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.get(
        "/api/v1/members/import/schema", headers=auth_headers(admin.google_sub, admin.email)
    )
    body = resp.json()
    headers = body["etic_sample_headers"]

    # One explicit column per importable field, and no column the mapping would not
    # recognise: dropping this file back on the utility must map it onto itself.
    assert headers == [f["label"] for f in body["fields"]]
    for field in body["fields"]:
        assert field["label"] in field["csv_headers"], field["key"]

    rows = body["etic_sample_rows"]
    assert rows and all(len(row) == len(headers) for row in rows)

    # The whole point of this second sample: the fields Google cannot express are filled.
    by_header = dict(zip(headers, rows[0], strict=True))
    assert by_header["Date de naissance"] and by_header["Statut"]
    assert by_header["ID HubSpot"] and by_header["ID Slack"]

    # And it must import: the rows are valid members.
    keys = [f["key"] for f in body["fields"]]
    plan = [
        {"key": f"r{i}", "mode": "create", "values": dict(zip(keys, row, strict=True))}
        for i, row in enumerate(rows)
    ]
    preview = _validate(client, admin, plan)
    assert preview["can_commit"] is True, preview
    assert preview["counts"]["to_create"] == len(rows)


# --------------------------------------------------------------------------- #
# Validation                                                                   #
# --------------------------------------------------------------------------- #


def test_validate_normalises_values_and_writes_nothing(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    before = _count_members()

    body = _validate(
        client,
        admin,
        [
            _row(
                "r1",
                "  Camille.Durand@etic-insa.com ",
                first_name=" Camille ",
                last_name="Durand",
                phone="06 12 34 56 78",
                birth_date="04/05/1999",
            )
        ],
    )

    row = body["rows"][0]
    assert row["field_errors"] == {} and row["errors"] == []
    assert row["action"] == "create"
    assert row["values"]["email"] == "Camille.Durand@etic-insa.com"
    assert row["values"]["first_name"] == "Camille"
    assert row["values"]["phone"] == "+33612345678"  # E.164, as the form would store it
    assert row["values"]["birth_date"] == "1999-05-04"  # ISO, as the column stores it
    assert body["can_commit"] is True
    assert body["filled_fields"] == ["email", "first_name", "last_name", "phone", "birth_date"]
    # Validation is a dry run: no member reached the database.
    assert _count_members() == before


def test_validate_reports_field_errors(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    body = _validate(
        client,
        admin,
        [
            _row("r1", ""),
            _row("r2", "not-an-email"),
            _row("r3", "ok@etic-insa.com", phone="00"),
            _row("r4", "ok2@etic-insa.com", birth_date="32/13/2000"),
            _row("r5", "ok3@etic-insa.com", status="retraité"),
            _row("r6", "ok4@etic-insa.com", first_name="x" * 256),
        ],
    )
    errors = {r["key"]: r["field_errors"] for r in body["rows"]}
    assert "email" in errors["r1"]
    assert "email" in errors["r2"]
    assert "phone" in errors["r3"]
    assert "birth_date" in errors["r4"]
    assert "status" in errors["r5"]
    # The column is VARCHAR(255): caught here rather than by an opaque DB error.
    assert "trop long" in errors["r6"]["first_name"].lower()

    assert body["can_commit"] is False
    assert body["counts"]["invalid"] == 6
    assert all(r["action"] == "none" for r in body["rows"])


def test_validate_flags_duplicates_inside_the_file(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    body = _validate(
        client,
        admin,
        [
            _row("r1", "dup@etic-insa.com"),
            _row("r2", "DUP@etic-insa.com"),
            _row("r3", "ok@etic-insa.com"),
        ],
    )
    flagged = {r["key"] for r in body["rows"] if r["errors"]}
    # Case-insensitive: the same person, twice.
    assert flagged == {"r1", "r2"}
    assert body["counts"]["duplicates"] == 2
    assert body["can_commit"] is False


def test_skipped_rows_never_block_the_import(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    body = _validate(
        client,
        admin,
        [_row("r1", "bad email", mode="skip"), _row("r2", "ok@etic-insa.com")],
    )
    skipped = next(r for r in body["rows"] if r["key"] == "r1")
    assert skipped["action"] == "skip"
    assert skipped["field_errors"] == {} and skipped["errors"] == []
    assert body["can_commit"] is True
    assert body["counts"] == {
        "total": 2,
        "to_create": 1,
        "to_update": 0,
        "unchanged": 0,
        "skipped": 1,
        "invalid": 0,
        "conflicts": 0,
        "duplicates": 0,
    }


def test_empty_import_cannot_commit(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    body = _validate(client, admin, [])
    assert body["can_commit"] is False
    assert body["errors"]


# --------------------------------------------------------------------------- #
# Existing members                                                             #
# --------------------------------------------------------------------------- #


def test_existing_email_blocks_a_create_row_and_shows_the_member(
    client, make_member, grant_permission
):
    admin = _admin(make_member, grant_permission)
    existing = make_member(
        email="camille.durand@etic-insa.com", first_name="Camille", last_name="Durand"
    )

    body = _validate(
        client, admin, [_row("r1", "Camille.Durand@etic-insa.com", phone="0612345678")]
    )
    row = body["rows"][0]

    assert row["action"] == "none"  # blocking: never a silent overwrite
    assert row["errors"] and "existe déjà" in row["errors"][0]
    assert row["existing"]["id"] == str(existing.id)
    assert row["existing"]["label"] == "Camille Durand"
    # The file's value that would change the member, and what it currently holds.
    assert row["conflicts"] == [{"field": "phone", "current": None, "incoming": "+33612345678"}]
    assert body["counts"]["conflicts"] == 1
    assert body["can_commit"] is False


def test_update_mode_only_fills_the_fields_the_file_carries(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    existing = make_member(email="noe.lefevre@etic-insa.com", first_name="Noé", last_name="Lefèvre")

    rows = [_row("r1", "noe.lefevre@etic-insa.com", mode="update", phone="0698765432")]
    body = _validate(client, admin, rows)
    assert body["rows"][0]["action"] == "update"
    assert body["can_commit"] is True

    resp = _commit(client, admin, rows)
    assert resp.status_code == 200, resp.text
    assert resp.json()["updated"] == 1

    member = _member("noe.lefevre@etic-insa.com")
    assert member.phone == "+33698765432"
    # Absent columns are "not provided", never "erase": the name survives the import.
    assert member.first_name == "Noé" and member.last_name == "Lefèvre"
    assert member.id == existing.id  # the same member, not a second one


def test_update_row_with_nothing_to_change_is_reported_unchanged(
    client, make_member, grant_permission
):
    admin = _admin(make_member, grant_permission)
    make_member(email="ines.bernard@etic-insa.com", first_name="Inès", last_name="Bernard")

    rows = [
        _row("r1", "ines.bernard@etic-insa.com", mode="update", first_name="Inès"),
        _row("r2", "camille.durand@etic-insa.com", first_name="Camille"),
        _row("r3", "ignored@etic-insa.com", mode="skip"),
    ]
    body = _validate(client, admin, rows)
    assert body["rows"][0]["action"] == "unchanged"

    resp = _commit(client, admin, rows)
    assert resp.status_code == 200
    summary = resp.json()
    assert summary["unchanged"] == 1 and summary["updated"] == 0
    # created + updated + unchanged + skipped accounts for every line of the file; the
    # already-up-to-date member is reported as not-imported without inflating "skipped".
    assert summary["skipped"] == 1
    assert summary["created"] + summary["updated"] + summary["unchanged"] + summary[
        "skipped"
    ] == len(rows)
    assert len(summary["skipped_rows"]) == 2  # the ignored line + the unchanged member


def test_update_row_without_an_existing_member_is_blocking(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    body = _validate(client, admin, [_row("r1", "ghost@etic-insa.com", mode="update")])
    assert body["rows"][0]["action"] == "none"
    assert "mise à jour" in body["rows"][0]["errors"][0]


def test_functional_account_cannot_be_updated_by_an_import(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    make_member(
        email="responsable.dsi@etic-insa.com",
        account_type="functional",
        first_name=None,
        last_name=None,
    )
    body = _validate(
        client, admin, [_row("r1", "responsable.dsi@etic-insa.com", mode="update", first_name="X")]
    )
    assert body["rows"][0]["action"] == "none"
    assert "fonctionnel" in body["rows"][0]["errors"][0]


# --------------------------------------------------------------------------- #
# Commit                                                                       #
# --------------------------------------------------------------------------- #


def test_commit_creates_members_exactly_like_the_form(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    rows = [
        _row(
            "r1",
            "camille.durand@etic-insa.com",
            first_name="Camille",
            last_name="Durand",
            phone="06 12 34 56 78",
            birth_date="1999-05-04",
        ),
        _row("r2", "ines.bernard@etic-insa.com", first_name="Inès", last_name="Bernard"),
        _row("r3", "ignored@etic-insa.com", mode="skip"),
    ]

    resp = _commit(client, admin, rows)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["created"] == 2
    assert body["skipped"] == 1
    assert body["skipped_rows"][0]["email"] == "ignored@etic-insa.com"

    member = _member("camille.durand@etic-insa.com")
    assert member.first_name == "Camille"
    assert member.phone == "+33612345678"
    assert member.birth_date.isoformat() == "1999-05-04"
    assert member.status == "active"
    assert member.account_type == "person"
    assert member.role is None
    # Added by e-mail: the real Google sub is completed on first login, as with the form.
    assert member.google_sub == "bootstrap:camille.durand@etic-insa.com"
    assert member.email_verified is False
    assert _member("ignored@etic-insa.com") is None

    session = SessionLocal()
    try:
        actions = [log.action for log in session.query(Log).all()]
    finally:
        session.close()
    # Each member gets the same audit entry as a manual creation, plus the import summary.
    assert actions.count("member.created") == 2
    assert "member.import_committed" in actions


def test_commit_refuses_and_writes_nothing_when_a_row_is_invalid(
    client, make_member, grant_permission
):
    admin = _admin(make_member, grant_permission)
    before = _count_members()

    resp = _commit(
        client,
        admin,
        [_row("r1", "valid@etic-insa.com", first_name="Valide"), _row("r2", "not-an-email")],
    )
    assert resp.status_code == 409
    assert resp.json()["error"]["details"]["reason"] == "member_import_invalid"
    # All-or-nothing: the valid row is not created either.
    assert _count_members() == before
    assert _member("valid@etic-insa.com") is None


def test_commit_rolls_back_when_a_row_conflicts_mid_flight(client, make_member, grant_permission):
    """A member created between the validation and the commit must not leave a half import."""
    admin = _admin(make_member, grant_permission)
    rows = [
        _row("r1", "first@etic-insa.com", first_name="First"),
        _row("r2", "second@etic-insa.com", first_name="Second"),
    ]
    assert _validate(client, admin, rows)["can_commit"] is True

    # The race: someone adds "second" through the form before we commit.
    make_member(email="second@etic-insa.com")
    before = _count_members()

    resp = _commit(client, admin, rows)
    assert resp.status_code == 409
    assert _count_members() == before
    assert _member("first@etic-insa.com") is None


def test_row_cap_is_enforced_server_side(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    rows = [_row(f"r{i}", f"member{i}@etic-insa.com") for i in range(501)]
    body = _validate(client, admin, rows)
    assert body["can_commit"] is False
    assert "limité" in body["errors"][0]

    assert _commit(client, admin, rows).status_code == 409
    assert _member("member0@etic-insa.com") is None


# --------------------------------------------------------------------------- #
# Draft                                                                        #
# --------------------------------------------------------------------------- #


def _draft_rows() -> list[dict]:
    return [_row("r1", "camille.durand@etic-insa.com", first_name="Camille")]


def test_draft_is_saved_replaced_and_resumable(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)

    assert client.get("/api/v1/members/import/draft", headers=headers).json()["draft"] is None

    resp = client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "recrutement.csv", "payload": {"rows": _draft_rows()}},
        headers=headers,
    )
    assert resp.status_code == 200

    # A second save replaces the first: a single draft exists at any time.
    client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "recrutement-v2.csv", "payload": {"rows": []}},
        headers=headers,
    )
    session = SessionLocal()
    try:
        assert session.query(MemberImportDraft).count() == 1
    finally:
        session.close()

    draft = client.get("/api/v1/members/import/draft", headers=headers).json()["draft"]
    assert draft["file_name"] == "recrutement-v2.csv"
    assert draft["completed_at"] is None
    # A draft is UI state only: saving it creates no member.
    assert _count_members() == 1  # the admin


def test_committing_flags_the_draft_as_completed(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)
    rows = _draft_rows()

    client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "recrutement.csv", "payload": {"rows": rows}},
        headers=headers,
    )
    assert _commit(client, admin, rows).status_code == 200

    draft = client.get("/api/v1/members/import/draft", headers=headers).json()["draft"]
    assert draft["completed_at"] is not None


def test_deleting_the_draft_is_audited(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)

    client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "recrutement.csv", "payload": {"rows": _draft_rows()}},
        headers=headers,
    )
    assert client.delete("/api/v1/members/import/draft", headers=headers).status_code == 204
    assert client.get("/api/v1/members/import/draft", headers=headers).json()["draft"] is None

    session = SessionLocal()
    try:
        actions = [log.action for log in session.query(Log).all()]
    finally:
        session.close()
    assert "member.import_cancelled" in actions
