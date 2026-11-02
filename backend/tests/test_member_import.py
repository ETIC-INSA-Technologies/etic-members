"""CSV member-import utility tests (/members/import/*).

The invariants worth protecting: nothing is written before the commit, an imported member is
exactly what the creation form would have produced, create-vs-update is derived from the
e-mail (never asked, never guessed), and an update writes only what the file carries — it can
neither duplicate a member nor erase a field the file leaves empty.
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy.exc import IntegrityError

from app.core.db import SessionLocal
from app.models import Log, Mandate, Member, MemberImportDraft
from app.schemas.member_import import HARD_ROW_CAP
from app.services.mandates import current_mandate_year
from app.services.member_import import (
    ETIC_SAMPLE_HEADERS,
    FIELD_SPECS,
    IMPORT_FIELDS,
    NON_IMPORTABLE_FIELDS,
    POSITION_COLUMN,
)
from app.services.members import NON_CLEARABLE_FIELDS
from tests.conftest import auth_headers


def _admin(make_member, grant_permission):
    grant_permission("importer", "eticmembers.members.manage")
    return make_member(sub="admin-import", email="admin.import@etic-insa.com", groups=["importer"])


def _row(key: str, email: str, mode: str = "import", **values):
    return {"key": key, "mode": mode, "values": {"email": email, **values}}


def _validate(client, admin, rows):
    resp = client.post(
        "/api/v1/members/import/validate",
        json={"rows": rows},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def _commit(client, admin, rows, *, expected=None, expected_mandate=None, file_name=None):
    """Commit exactly as the real client does: validate, then send back the action (and the
    mandate action) announced for each row (the commit refuses to execute a plan the admin did
    not confirm).

    ``expected`` / ``expected_mandate`` force the confirmed actions — that is how a test replays
    a plan that has since moved (see ``test_a_member_appearing_mid_flight_stops_the_commit``).
    """
    headers = auth_headers(admin.google_sub, admin.email)
    preview = client.post("/api/v1/members/import/validate", json={"rows": rows}, headers=headers)
    assert preview.status_code == 200, preview.text
    announced = {row["key"]: row for row in preview.json()["rows"]}
    if expected is None:
        expected = {key: row["action"] for key, row in announced.items()}
    if expected_mandate is None:
        expected_mandate = {key: row["mandate_action"] for key, row in announced.items()}
    body: dict = {
        "rows": [
            {
                **row,
                "expected_action": expected.get(row["key"], "none"),
                "expected_mandate_action": expected_mandate.get(row["key"]),
            }
            for row in rows
        ]
    }
    if file_name is not None:
        body["file_name"] = file_name
    return client.post("/api/v1/members/import/commit", json=body, headers=headers)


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

    resp = client.put(
        "/api/v1/members/import/draft", json={"payload": {}, "version": 0}, headers=headers
    )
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


def test_the_import_requires_exactly_what_a_member_cannot_live_without():
    """The import may not invent its own idea of « champ obligatoire ».

    A member cannot exist without ``NON_CLEARABLE_FIELDS`` (services/members.py) — those are the
    columns a PATCH is forbidden to empty. The import must demand exactly those, restricted to
    what a CSV can carry and minus the ones it fills itself (``status`` defaults to « active »).

    Everything else is optional *on purpose*, civility and birth date first among them: a Google
    Workspace CSV has no column for either, so requiring them would make the very files this
    utility exists for un-importable. They are not forgotten — the profile-completion prompt asks
    the member for them at their first login, and keeps asking until they are filled. This test is
    what stops the two paths that create a member (the « Ajouter un membre » form and this import)
    from drifting apart on what « obligatoire » means, as they once did on the civility.
    """
    required = {spec.key for spec in FIELD_SPECS if spec.required}
    cannot_live_without = set(NON_CLEARABLE_FIELDS) & set(IMPORT_FIELDS)
    supplied_by_the_import = {"status"}  # `MemberCreate(status=... or "active")` in `commit`

    assert required == cannot_live_without - supplied_by_the_import, (
        "Les champs obligatoires de l'import doivent être exactement ceux dont un membre ne peut "
        "pas se passer (NON_CLEARABLE_FIELDS), et pas un de plus : exiger la civilité ou la date "
        "de naissance rendrait tout fichier Google Workspace impossible à importer."
    )
    # Stated explicitly, because this is the decision the test exists to protect.
    assert not any(spec.required for spec in FIELD_SPECS if spec.key in ("gender", "birth_date"))


def test_a_row_with_an_empty_required_field_can_never_be_committed(
    client, make_member, grant_permission
):
    """Blocking, both in the preview and at the commit — the commit re-runs the same plan, so a
    client that skipped the preview cannot slip an incomplete member past it."""
    admin = _admin(make_member, grant_permission)
    rows = [_row("r1", "", first_name="Camille")]  # no e-mail: the one thing a member needs

    body = _validate(client, admin, rows)
    assert body["rows"][0]["field_errors"]["email"] == "Champ obligatoire."
    assert body["can_commit"] is False

    before = _count_members()
    resp = _commit(client, admin, rows, expected={"r1": "none"})
    assert resp.status_code == 409, resp.text
    assert _count_members() == before


def test_a_member_imported_without_a_civility_is_created_all_the_same(
    client, make_member, grant_permission
):
    """The Google CSV case, which is the whole point of the utility: it carries no civility and no
    birth date, and must import without a single cell being typed by hand. The member is created
    incomplete — and the profile-completion prompt collects the rest at their first login."""
    admin = _admin(make_member, grant_permission)
    rows = [
        _row("r1", "camille.durand@etic-insa.com", first_name="Camille", last_name="Durand"),
    ]

    body = _validate(client, admin, rows)
    assert body["rows"][0]["field_errors"] == {}
    assert body["can_commit"] is True

    assert _commit(client, admin, rows).status_code == 200
    member = _member("camille.durand@etic-insa.com")
    assert member is not None
    assert member.gender is None
    assert member.birth_date is None


def test_field_specs_mirror_the_column_widths():
    """``FIELD_SPECS.max_length`` is a hand-copy of the ``members`` column widths, and the
    import relies on it to reject an over-long value with a field-level message instead of
    letting PostgreSQL raise an opaque error at commit time. A column narrowed in the model
    without the spec following would reopen exactly that hole — so the copy is checked here
    rather than trusted."""
    for spec in FIELD_SPECS:
        column = Member.__table__.columns[spec.key]
        width = getattr(column.type, "length", None)
        if spec.max_length is None:
            # A field may legitimately declare no length — but only when its accepted values
            # are bounded by something else entirely (a date, a closed list of statuses).
            assert spec.kind in ("date", "enum"), (
                f"Champ « {spec.key} » : aucune max_length alors que la colonne "
                f"`members.{spec.key}` en impose une ({width})."
            )
            continue
        assert spec.max_length == width, (
            f"Champ « {spec.key} » : FIELD_SPECS annonce max_length={spec.max_length} alors que "
            f"la colonne `members.{spec.key}` fait {width} caractères. Alignez la spec sur le "
            "modèle, sinon l'import laissera passer une valeur que la base refusera au commit."
        )


def test_the_etic_sample_stays_the_complete_one():
    """The ETIC sample must carry every importable field: it is the model an admin downloads
    to fill in *all* the information about a member (cahier §17.4) — and the « Poste » column."""
    assert ETIC_SAMPLE_HEADERS == [spec.label for spec in FIELD_SPECS] + [POSITION_COLUMN.label]
    assert len(ETIC_SAMPLE_HEADERS) == len(IMPORT_FIELDS) + 1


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


def test_etic_sample_covers_every_importable_field(
    client, make_member, grant_permission, make_position
):
    make_position(code="membre_si", name="Membre SI", category="member")
    admin = _org_admin(make_member, grant_permission)
    resp = client.get(
        "/api/v1/members/import/schema", headers=auth_headers(admin.google_sub, admin.email)
    )
    body = resp.json()
    headers = body["etic_sample_headers"]
    columns = [*body["fields"], body["position_column"]]

    # One explicit column per importable field plus « Poste », and no column the mapping would
    # not recognise: dropping this file back on the utility must map it onto itself.
    assert headers == [c["label"] for c in columns]
    for column in columns:
        assert column["label"] in column["csv_headers"], column["key"]

    rows = body["etic_sample_rows"]
    assert rows and all(len(row) == len(headers) for row in rows)

    # The whole point of this second sample: the fields Google cannot express are filled.
    by_header = dict(zip(headers, rows[0], strict=True))
    assert by_header["Date de naissance"] and by_header["Statut"]
    assert by_header["ID HubSpot"] and by_header["ID Slack"]

    # The « Poste » cell names a real position, so the sample imports as-is.
    assert by_header["Poste"] == "Membre SI"

    # And it must import: the rows are valid members.
    keys = [f["key"] for f in body["fields"]]
    plan = [
        {
            "key": f"r{i}",
            "mode": "import",
            "values": dict(zip(keys, row[:-1], strict=True)),
            "position_name": row[-1] or None,
        }
        for i, row in enumerate(rows)
    ]
    preview = _validate(client, admin, plan)
    assert preview["can_commit"] is True, preview
    assert preview["counts"]["to_create"] == len(rows)
    assert preview["counts"]["mandates_to_create"] == 2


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
    # Lower-cased, not just trimmed: see test_an_imported_email_is_stored_lower_case.
    assert row["values"]["email"] == "camille.durand@etic-insa.com"
    assert row["values"]["first_name"] == "Camille"
    assert row["values"]["phone"] == "+33612345678"  # E.164, as the form would store it
    assert row["values"]["birth_date"] == "1999-05-04"  # ISO, as the column stores it
    assert body["can_commit"] is True
    assert body["filled_fields"] == ["email", "first_name", "last_name", "phone", "birth_date"]
    # Validation is a dry run: no member reached the database.
    assert _count_members() == before


def test_import_may_disable_ones_own_account(client, make_member, grant_permission):
    """Unlike the record, the import may disable the admin's own account: a file states
    everyone's status, theirs included."""
    admin = _admin(make_member, grant_permission)
    other = make_member(email="other@etic-insa.com")
    resp = _commit(client, admin, [_row("r1", other.email, status="disabled")])
    assert resp.status_code == 200, resp.text
    assert resp.json()["self_disabled"] is False

    resp = _commit(client, admin, [_row("r1", admin.email, status="disabled")])
    assert resp.status_code == 200, resp.text
    # Their session is revoked (the admin API now answers 401): the page logs them out.
    assert resp.json()["self_disabled"] is True
    session = SessionLocal()
    try:
        assert session.get(Member, admin.id).status == "disabled"
    finally:
        session.close()


def test_validate_flags_rows_disabling_the_last_superadmins(client, make_member, grant_permission):
    """The rows disabling members, taken together, must leave an active superadmin: said on
    the rows by the preview, rather than a commit failing on a 403 that names none."""
    grant_permission("superadministrateur", "*")
    actor = make_member(groups=["superadministrateur"], email="sa1@etic-insa.com")
    other = make_member(groups=["superadministrateur"], email="sa2@etic-insa.com")

    # One of the two disabled: the other remains.
    body = _validate(client, actor, [_row("r1", other.email, status="disabled")])
    assert "status" not in body["rows"][0]["field_errors"]
    assert body["can_commit"] is True

    # Both: neither may go, each row says why.
    rows = [_row("r1", actor.email, status="disabled"), _row("r2", other.email, status="disabled")]
    body = _validate(client, actor, rows)
    for row in body["rows"]:
        assert "dernier superadministrateur actif" in row["field_errors"]["status"]
    assert body["can_commit"] is False
    assert _commit(client, actor, rows).status_code != 200
    session = SessionLocal()
    try:
        assert session.get(Member, actor.id).status == "active"
        assert session.get(Member, other.id).status == "active"
    finally:
        session.close()


def test_a_superadmin_reactivated_by_the_same_file_lets_the_other_go(
    client, make_member, grant_permission
):
    """The file disables the only active superadmin *before* reactivating another: counted
    by the preview, and the commit applies the deactivation last, so both agree."""
    grant_permission("superadministrateur", "*")
    actor = make_member(groups=["superadministrateur"], email="sa1@etic-insa.com")
    returning = make_member(groups=["superadministrateur"], email="sa2@etic-insa.com")
    session = SessionLocal()
    try:
        session.get(Member, returning.id).status = "disabled"
        session.commit()
    finally:
        session.close()

    rows = [
        _row("r1", actor.email, status="disabled"),
        _row("r2", returning.email, status="active"),
    ]
    body = _validate(client, actor, rows)
    assert body["can_commit"] is True, body
    assert _commit(client, actor, rows).status_code == 200
    session = SessionLocal()
    try:
        assert session.get(Member, actor.id).status == "disabled"
        assert session.get(Member, returning.id).status == "active"
    finally:
        session.close()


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
        "duplicates": 0,
        "mandates_to_create": 0,
    }


def test_empty_import_cannot_commit(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    body = _validate(client, admin, [])
    assert body["can_commit"] is False
    assert body["errors"]


# --------------------------------------------------------------------------- #
# Existing members                                                             #
# --------------------------------------------------------------------------- #


def test_an_existing_email_updates_that_member_without_being_asked(
    client, make_member, grant_permission
):
    """The e-mail is the member's unique identifier: it alone decides create vs update."""
    admin = _admin(make_member, grant_permission)
    existing = make_member(
        email="camille.durand@etic-insa.com", first_name="Camille", last_name="Durand"
    )

    # Note the differing case: the same person, hence the same member.
    rows = [_row("r1", "Camille.Durand@etic-insa.com", phone="0612345678")]
    body = _validate(client, admin, rows)
    row = body["rows"][0]

    assert row["action"] == "update"  # derived, nothing to arbitrate
    assert row["errors"] == []
    assert row["existing"]["id"] == str(existing.id)
    assert row["existing"]["label"] == "Camille Durand"
    # Announced before the commit: exactly what the update would change on them.
    assert row["conflicts"] == [{"field": "phone", "current": None, "incoming": "+33612345678"}]
    assert body["can_commit"] is True
    assert body["counts"]["to_update"] == 1 and body["counts"]["to_create"] == 0

    assert _commit(client, admin, rows).status_code == 200
    assert _count_members() == 2  # the admin + Camille: no second account for her
    assert _member("camille.durand@etic-insa.com").phone == "+33612345678"


def test_an_update_only_fills_the_fields_the_file_carries(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    existing = make_member(email="noe.lefevre@etic-insa.com", first_name="Noé", last_name="Lefèvre")

    rows = [_row("r1", "noe.lefevre@etic-insa.com", phone="0698765432")]
    assert _validate(client, admin, rows)["rows"][0]["action"] == "update"

    resp = _commit(client, admin, rows)
    assert resp.status_code == 200, resp.text
    assert resp.json()["updated"] == 1

    member = _member("noe.lefevre@etic-insa.com")
    assert member.phone == "+33698765432"
    # Absent columns are "not provided", never "erase": the name survives the import.
    assert member.first_name == "Noé" and member.last_name == "Lefèvre"
    assert member.id == existing.id  # the same member, not a second one


def test_a_row_matching_an_up_to_date_member_is_reported_unchanged(
    client, make_member, grant_permission
):
    admin = _admin(make_member, grant_permission)
    make_member(email="ines.bernard@etic-insa.com", first_name="Inès", last_name="Bernard")

    rows = [
        _row("r1", "ines.bernard@etic-insa.com", first_name="Inès"),
        _row("r2", "camille.durand@etic-insa.com", first_name="Camille"),
        _row("r3", "ignored@etic-insa.com", mode="skip"),
    ]
    body = _validate(client, admin, rows)
    assert body["rows"][0]["action"] == "unchanged"
    assert body["rows"][1]["action"] == "create"

    resp = _commit(client, admin, rows)
    assert resp.status_code == 200
    summary = resp.json()
    assert summary["unchanged"] == 1 and summary["updated"] == 0 and summary["created"] == 1
    # created + updated + unchanged + skipped accounts for every line of the file; the
    # already-up-to-date member is reported as not-imported without inflating "skipped".
    assert summary["skipped"] == 1
    assert summary["created"] + summary["updated"] + summary["unchanged"] + summary[
        "skipped"
    ] == len(rows)
    assert len(summary["skipped_rows"]) == 2  # the ignored line + the unchanged member


def test_a_functional_account_is_the_one_match_the_import_refuses(
    client, make_member, grant_permission
):
    """A functional account is a role mailbox: the import only ever deals with persons, so a
    line landing on one is blocking rather than silently converting it."""
    admin = _admin(make_member, grant_permission)
    make_member(
        email="responsable.dsi@etic-insa.com",
        account_type="functional",
        first_name=None,
        last_name=None,
    )
    body = _validate(client, admin, [_row("r1", "responsable.dsi@etic-insa.com", first_name="X")])
    assert body["rows"][0]["action"] == "none"
    assert "fonctionnel" in body["rows"][0]["errors"][0]
    assert body["can_commit"] is False

    # Ignoring the line unblocks the import, and leaves the account untouched.
    body = _validate(
        client,
        admin,
        [
            _row("r1", "responsable.dsi@etic-insa.com", mode="skip", first_name="X"),
            _row("r2", "camille.durand@etic-insa.com", first_name="Camille"),
        ],
    )
    assert body["can_commit"] is True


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


def test_an_imported_civility_is_normalised(client, make_member, grant_permission):
    """A spreadsheet cell says « Mme » or « M », never « female » : the import runs the same
    validator as the form (``schemas.member.validate_gender``), which normalises both to the
    code the column stores."""
    admin = _admin(make_member, grant_permission)
    rows = [
        _row("r1", "ada@etic-insa.com", first_name="Ada", gender="Mme"),
        _row("r2", "alan@etic-insa.com", first_name="Alan", gender="M"),
    ]

    resp = _commit(client, admin, rows)
    assert resp.status_code == 200, resp.text
    assert _member("ada@etic-insa.com").gender == "female"
    assert _member("alan@etic-insa.com").gender == "male"


def test_an_imported_civility_must_be_a_known_value(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    rows = [_row("r1", "ada@etic-insa.com", gender="Docteur")]

    resp = _commit(client, admin, rows)
    assert resp.status_code == 409, resp.text
    assert _member("ada@etic-insa.com") is None


def test_an_imported_email_is_stored_lower_case(client, make_member, grant_permission):
    """A capitalised address in the CSV must not create a member nobody can ever log in as.

    The Google account is bound on first login by matching the *verified* e-mail Google sends,
    which is always lower-case (auth/deps._try_bootstrap_relink, an exact comparison). Stored
    verbatim, « Camille.Durand@… » would therefore never be matched: the member would exist,
    look perfectly created, and be refused at the door — silently, with nothing at import time
    to hint at it. Spreadsheets capitalise addresses all the time, so the import normalises.
    """
    admin = _admin(make_member, grant_permission)
    rows = [_row("r1", "Camille.DURAND@Etic-Insa.com", first_name="Camille")]
    resp = _commit(client, admin, rows)
    assert resp.status_code == 200, resp.text

    assert _member("Camille.DURAND@Etic-Insa.com") is None
    member = _member("camille.durand@etic-insa.com")
    assert member is not None
    # The bootstrap sub is derived from the e-mail: it has to match too, or the relink fails.
    assert member.google_sub == "bootstrap:camille.durand@etic-insa.com"


def test_a_disabled_member_created_by_an_import_records_since_when(
    client, make_member, grant_permission
):
    """``disabled_at`` is derived from the status on creation as on update — the file may carry
    « disabled », and a member disabled since nobody-knows-when is a hole in the audit trail."""
    admin = _admin(make_member, grant_permission)
    resp = _commit(client, admin, [_row("r1", "alumni@etic-insa.com", status="disabled")])
    assert resp.status_code == 200, resp.text

    member = _member("alumni@etic-insa.com")
    assert member.status == "disabled"
    assert member.disabled_at is not None


def test_the_commit_audit_names_the_members_it_wrote(client, make_member, grant_permission):
    """The per-member entries (``member.created`` / ``member.updated``) do not say they came
    from an import, and the import entry used to hold nothing but counters: « qu'a changé cet
    import ? » could only be answered by correlating timestamps. It now names them."""
    admin = _admin(make_member, grant_permission)
    make_member(sub="existing", email="ines.bernard@etic-insa.com", first_name="Inès")

    resp = _commit(
        client,
        admin,
        [
            _row("r1", "camille.durand@etic-insa.com", first_name="Camille"),
            _row("r2", "ines.bernard@etic-insa.com", phone="0612345678"),
        ],
        file_name="recrutement-2026.csv",
    )
    assert resp.status_code == 200, resp.text

    session = SessionLocal()
    try:
        entry = session.query(Log).filter(Log.action == "member.import_committed").one()
        recorded = entry.new_value
    finally:
        session.close()

    assert recorded["file_name"] == "recrutement-2026.csv"
    by_email = {m["email"]: m for m in recorded["members"]}
    assert by_email["camille.durand@etic-insa.com"]["action"] == "created"
    updated = by_email["ines.bernard@etic-insa.com"]
    assert updated["action"] == "updated"
    # And *what* the file rewrote on the existing member — the per-member entry cannot say
    # that the change was the import's doing.
    assert updated["fields"] == "phone"


def test_committing_purges_the_personal_data_the_draft_held(client, make_member, grant_permission):
    """The draft payload is a copy of every recruit's name, e-mail, phone and birth date. Once
    the members exist in their own table it has no reason to survive — and nothing but an
    explicit « repartir de zéro » would ever have cleared it. The row itself is kept: reopening
    the utility must still be able to say the import was carried through."""
    admin = _admin(make_member, grant_permission)
    rows = [_row("r1", "camille.durand@etic-insa.com", first_name="Camille", phone="0612345678")]
    client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "recrutement.csv", "payload": {"rows": rows}, "version": 0},
        headers=auth_headers(admin.google_sub, admin.email),
    )

    assert _commit(client, admin, rows).status_code == 200

    session = SessionLocal()
    try:
        draft = session.query(MemberImportDraft).one()
        assert draft.completed_at is not None
        assert draft.file_name == "recrutement.csv"
        assert draft.payload == {}, "les données personnelles du brouillon doivent être purgées"
    finally:
        session.close()


def test_a_draft_beyond_the_hard_row_cap_is_refused(client, make_member, grant_permission):
    """The payload is opaque UI state, which is not the same as unbounded: it is persisted
    verbatim, so an oversized one would otherwise land in the database as-is."""
    admin = _admin(make_member, grant_permission)
    rows = [_row(f"r{i}", f"m{i}@etic-insa.com") for i in range(HARD_ROW_CAP + 1)]
    resp = client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "trop.csv", "payload": {"rows": rows}, "version": 0},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422, resp.text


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


def test_a_member_appearing_mid_flight_stops_the_commit(client, make_member, grant_permission):
    """The commit executes the plan the admin *confirmed*, never one that moved under them.

    The plan is still re-derived from the live database (a member added through the form in
    the meantime must never become a duplicate) — but a row confirmed as a creation that has
    become an update would rewrite an existing member's fields, silently, since the file is
    authoritative for every field it carries. So the divergence stops the import: nothing is
    written, the admin is told which line moved, and revalidating shows them the update before
    they confirm it.
    """
    admin = _admin(make_member, grant_permission)
    rows = [
        _row("r1", "first@etic-insa.com", first_name="First"),
        _row("r2", "second@etic-insa.com", first_name="Second", phone="0612345678"),
    ]
    # At validation time, both rows create: that is what the admin confirms.
    preview = _validate(client, admin, rows)
    assert preview["counts"]["to_create"] == 2
    confirmed = {row["key"]: row["action"] for row in preview["rows"]}

    # The race: someone adds "second" through the form before we commit.
    make_member(email="second@etic-insa.com", first_name="Second", last_name="Bis")

    resp = _commit(client, admin, rows, expected=confirmed)
    assert resp.status_code == 409, resp.text
    error = resp.json()["error"]
    assert error["code"] == "plan_changed"
    assert error["details"]["rows"] == [
        {
            "key": "r2",
            "email": "second@etic-insa.com",
            "expected": "create",
            "actual": "update",
            "expected_mandate": None,
            "actual_mandate": None,
        }
    ]
    # All-or-nothing: the row that did not move is not created either.
    assert _member("first@etic-insa.com") is None
    assert _member("second@etic-insa.com").phone is None  # not rewritten behind their back

    # Revalidating shows the update, and the commit then goes through.
    resp = _commit(client, admin, rows)
    assert resp.status_code == 200, resp.text
    summary = resp.json()
    assert summary["created"] == 1 and summary["updated"] == 1

    # One account per e-mail, and the racing member was filled in, not overwritten.
    session = SessionLocal()
    try:
        assert session.query(Member).filter_by(email="second@etic-insa.com").count() == 1
    finally:
        session.close()
    second = _member("second@etic-insa.com")
    assert second.phone == "+33612345678"  # brought by the file
    assert second.last_name == "Bis"  # absent from the file: left alone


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
        json={"file_name": "recrutement.csv", "payload": {"rows": _draft_rows()}, "version": 0},
        headers=headers,
    )
    assert resp.status_code == 200
    # The save answers with the version the next one must carry.
    assert resp.json()["draft"]["version"] == 1

    # A second save replaces the first: a single draft exists at any time.
    resp = client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "recrutement-v2.csv", "payload": {"rows": []}, "version": 1},
        headers=headers,
    )
    assert resp.status_code == 200
    assert resp.json()["draft"]["version"] == 2
    session = SessionLocal()
    try:
        assert session.query(MemberImportDraft).count() == 1
    finally:
        session.close()

    draft = client.get("/api/v1/members/import/draft", headers=headers).json()["draft"]
    assert draft["file_name"] == "recrutement-v2.csv"
    assert draft["completed_at"] is None
    assert draft["version"] == 2
    assert draft["updated_by_label"] == admin.display_label
    # A draft is UI state only: saving it creates no member.
    assert _count_members() == 1  # the admin


def test_a_second_draft_row_is_impossible(client, make_member, grant_permission):
    """« Un seul brouillon » used to be guaranteed by nothing: two saves racing on an empty
    table both saw no row and both inserted one. The database now refuses the second row,
    which is what turns the rule into an invariant rather than a convention."""
    admin = _admin(make_member, grant_permission)
    client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "recrutement.csv", "payload": {"rows": _draft_rows()}, "version": 0},
        headers=auth_headers(admin.google_sub, admin.email),
    )

    session = SessionLocal()
    try:
        session.add(MemberImportDraft(file_name="concurrent.csv", payload={}, updated_by=admin.id))
        with pytest.raises(IntegrityError):
            session.flush()
    finally:
        session.rollback()
        session.close()


def test_a_save_based_on_a_stale_version_is_refused(client, make_member, grant_permission):
    """Two admins with the utility open autosave every second or so. Without a version, the
    second save silently overwrites the first admin's work — and keeps doing so, neither of
    them ever being told. The stale save is refused, and told whose version to reload."""
    grant_permission("importer", "eticmembers.members.manage")
    alice = make_member(sub="alice", email="alice@etic-insa.com", groups=["importer"])
    bob = make_member(sub="bob", email="bob@etic-insa.com", groups=["importer"])

    # Both read the same (empty) draft, so both are based on version 0.
    resp = client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "alice.csv", "payload": {"rows": _draft_rows()}, "version": 0},
        headers=auth_headers(alice.google_sub, alice.email),
    )
    assert resp.status_code == 200

    resp = client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "bob.csv", "payload": {"rows": []}, "version": 0},
        headers=auth_headers(bob.google_sub, bob.email),
    )
    assert resp.status_code == 409, resp.text
    error = resp.json()["error"]
    assert error["code"] == "draft_conflict"
    assert error["details"] == {
        "current_version": 1,
        "updated_by_label": alice.display_label,
    }

    # Alice's work is intact: the losing save wrote nothing.
    draft = client.get(
        "/api/v1/members/import/draft", headers=auth_headers(bob.google_sub, bob.email)
    ).json()["draft"]
    assert draft["file_name"] == "alice.csv"
    assert draft["version"] == 1


def test_committing_flags_the_draft_as_completed(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)
    rows = _draft_rows()

    client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "recrutement.csv", "payload": {"rows": rows}, "version": 0},
        headers=headers,
    )
    assert _commit(client, admin, rows).status_code == 200

    draft = client.get("/api/v1/members/import/draft", headers=headers).json()["draft"]
    assert draft["completed_at"] is not None


def test_a_committed_draft_cannot_be_written_over(client, make_member, grant_permission):
    """The scenario that resurrected purged personal data: admin A commits (the payload — every
    recruit's name, e-mail, phone and birth date — is purged), and the tab admin B left open
    autosaves a second later. The save used to rewrite the payload *and* clear ``completed_at``,
    putting the data back for good since nothing but « repartir de zéro » ever clears a draft."""
    grant_permission("importer", "eticmembers.members.manage")
    alice = make_member(sub="alice", email="alice@etic-insa.com", groups=["importer"])
    bob = make_member(sub="bob", email="bob@etic-insa.com", groups=["importer"])
    rows = _draft_rows()

    resp = client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "recrutement.csv", "payload": {"rows": rows}, "version": 0},
        headers=auth_headers(alice.google_sub, alice.email),
    )
    assert resp.status_code == 200
    assert _commit(client, alice, rows).status_code == 200

    # Bob's tab, still holding version 1, autosaves the rows it has in memory.
    resp = client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "recrutement.csv", "payload": {"rows": rows}, "version": 1},
        headers=auth_headers(bob.google_sub, bob.email),
    )
    assert resp.status_code == 409, resp.text
    assert resp.json()["error"]["code"] == "draft_completed"

    session = SessionLocal()
    try:
        draft = session.query(MemberImportDraft).one()
        assert draft.payload == {}, "les données personnelles purgées ne doivent pas ressusciter"
        assert draft.completed_at is not None
    finally:
        session.close()

    # The only way out: repartir de zéro. A fresh draft then saves normally.
    headers = auth_headers(bob.google_sub, bob.email)
    assert client.delete("/api/v1/members/import/draft", headers=headers).status_code == 204
    resp = client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "suivant.csv", "payload": {"rows": rows}, "version": 0},
        headers=headers,
    )
    assert resp.status_code == 200
    assert resp.json()["draft"]["version"] == 1


def test_deleting_the_draft_is_audited(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)

    client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "recrutement.csv", "payload": {"rows": _draft_rows()}, "version": 0},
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


def test_dropping_the_receipt_of_a_committed_import_is_not_an_annulation(
    client, make_member, grant_permission
):
    """Supprimer un brouillon *terminé* n'annule rien : l'import a eu lieu, il est journalisé,
    et ce qui reste n'est qu'un reçu. Le front l'efface de lui-même passé quelques jours
    (hooks/useDraftUtility.tsx) — journaliser une annulation à chaque ouverture de page
    raconterait l'inverse de ce qui s'est passé."""
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)
    rows = _draft_rows()

    client.put(
        "/api/v1/members/import/draft",
        json={"file_name": "recrutement.csv", "payload": {"rows": rows}, "version": 0},
        headers=headers,
    )
    assert _commit(client, admin, rows).status_code == 200
    assert client.delete("/api/v1/members/import/draft", headers=headers).status_code == 204
    assert client.get("/api/v1/members/import/draft", headers=headers).json()["draft"] is None

    session = SessionLocal()
    try:
        actions = [log.action for log in session.query(Log).all()]
    finally:
        session.close()
    assert "member.import_cancelled" not in actions
    # L'import, lui, reste au journal : c'est là que se lit « qui a importé quoi, et quand ».
    assert "member.import_committed" in actions


# --------------------------------------------------------------------------- #
# Poste d'affectation (mandat sur l'année en cours)                            #
# --------------------------------------------------------------------------- #


def _org_admin(make_member, grant_permission):
    """An importer who may also hand out positions (eticmembers.org.manage)."""
    grant_permission("importer-org", "eticmembers.members.manage")
    grant_permission("importer-org", "eticmembers.org.manage")
    return make_member(
        sub="admin-import-org", email="admin.org@etic-insa.com", groups=["importer-org"]
    )


def _with_position(row: dict, position) -> dict:
    return {**row, "position_id": str(position.id)}


def _current_year() -> str:
    session = SessionLocal()
    try:
        return current_mandate_year(session)
    finally:
        session.close()


def _mandates_of(email: str) -> list[tuple[str, str]]:
    """``(position code, mandate year)`` of every mandate the member holds."""
    session = SessionLocal()
    try:
        member = session.query(Member).filter_by(email=email).one()
        return [(m.position.code, m.mandate_year) for m in member.mandates]
    finally:
        session.close()


def _add_mandate(member_id, position_id, mandate_year: str) -> None:
    session = SessionLocal()
    try:
        session.add(
            Mandate(member_id=member_id, position_id=position_id, mandate_year=mandate_year)
        )
        session.commit()
    finally:
        session.close()


def test_a_chosen_position_creates_a_mandate_on_the_current_year(
    client, make_member, grant_permission, make_position
):
    position = make_position(code="membre_si", name="Membre SI", category="member")
    admin = _org_admin(make_member, grant_permission)
    rows = [
        _with_position(_row("r1", "recrue@etic-insa.com", first_name="Ré"), position),
        _row("r2", "neutre@etic-insa.com"),
    ]

    body = _validate(client, admin, rows)
    by_key = {row["key"]: row for row in body["rows"]}
    assert by_key["r1"]["action"] == "create"
    assert by_key["r1"]["mandate_action"] == "create"
    assert by_key["r1"]["position"] == "Membre SI"
    assert by_key["r2"]["mandate_action"] is None
    assert body["counts"]["mandates_to_create"] == 1
    assert body["mandate_year"] == _current_year()

    resp = _commit(client, admin, rows)
    assert resp.status_code == 200, resp.text
    assert resp.json()["mandates_created"] == 1
    assert _mandates_of("recrue@etic-insa.com") == [("membre_si", _current_year())]
    # « — » is neutral: no mandate for the line that chose nothing.
    assert _mandates_of("neutre@etic-insa.com") == []


def test_a_board_position_is_handed_out_like_any_other(
    client, make_member, grant_permission, make_position
):
    board = make_position(code="administrateur", name="Administrateur", category="board")
    admin = _org_admin(make_member, grant_permission)
    rows = [_with_position(_row("r1", "recrue@etic-insa.com"), board)]

    body = _validate(client, admin, rows)
    assert body["rows"][0]["position_error"] is None
    assert body["rows"][0]["mandate_action"] == "create"
    resp = _commit(client, admin, rows)
    assert resp.status_code == 200, resp.text
    assert _mandates_of("recrue@etic-insa.com") == [("administrateur", _current_year())]


def test_an_officer_seat_already_held_this_year_blocks_the_row(
    client, make_member, grant_permission, make_position
):
    president = make_position(code="president", name="Président", category="president")
    admin = _org_admin(make_member, grant_permission)
    holder = make_member(sub="pres", email="pres@etic-insa.com", first_name="Ada")
    _add_mandate(holder.id, president.id, _current_year())
    rows = [_with_position(_row("r1", "recrue@etic-insa.com"), president)]

    body = _validate(client, admin, rows)
    # Refused in the table, naming the holder — not a commit rolled back on a 409.
    assert "Ada" in body["rows"][0]["position_error"]
    assert body["rows"][0]["mandate_action"] is None
    assert body["can_commit"] is False
    assert _commit(client, admin, rows).status_code == 409
    assert _member("recrue@etic-insa.com") is None


def test_two_lines_claiming_one_officer_seat_are_both_refused(
    client, make_member, grant_permission, make_position
):
    treasurer = make_position(code="tresorier", name="Trésorier", category="treasurer")
    admin = _org_admin(make_member, grant_permission)
    rows = [
        _with_position(_row("r1", "a@etic-insa.com"), treasurer),
        _with_position(_row("r2", "b@etic-insa.com"), treasurer),
    ]
    body = _validate(client, admin, rows)
    assert all("2 lignes" in row["position_error"] for row in body["rows"])
    assert body["can_commit"] is False

    # One line kept: accepted.
    body = _validate(client, admin, rows[:1])
    assert body["can_commit"] is True
    assert body["rows"][0]["mandate_action"] == "create"


def test_an_unknown_position_blocks_the_row(client, make_member, grant_permission):
    admin = _org_admin(make_member, grant_permission)
    row = {**_row("r1", "recrue@etic-insa.com"), "position_id": str(uuid.uuid4())}
    body = _validate(client, admin, [row])
    assert body["rows"][0]["position_error"] is not None
    assert body["can_commit"] is False


def test_a_member_holding_another_position_this_year_blocks_the_row(
    client, make_member, grant_permission, make_position
):
    held = make_position(code="membre_marketing", name="Membre Marketing", category="member")
    other = make_position(code="membre_si", name="Membre SI", category="member")
    admin = _org_admin(make_member, grant_permission)
    member = make_member(sub="in-office", email="in.office@etic-insa.com")
    _add_mandate(member.id, held.id, _current_year())

    # Another position: blocking, and the message names the one already held.
    body = _validate(client, admin, [_with_position(_row("r1", member.email), other)])
    row = body["rows"][0]
    assert "Membre Marketing" in row["position_error"]
    assert row["current_position"] == "Membre Marketing"
    assert body["can_commit"] is False

    # The same position: nothing to write.
    body = _validate(client, admin, [_with_position(_row("r1", member.email), held)])
    assert body["rows"][0]["action"] == "unchanged"
    assert body["rows"][0]["mandate_action"] == "unchanged"

    # « — » leaves their mandate alone.
    body = _validate(client, admin, [_row("r1", member.email)])
    assert body["can_commit"] is True
    assert body["rows"][0]["action"] == "unchanged"
    assert body["rows"][0]["current_position"] == "Membre Marketing"


def test_a_position_alone_makes_a_matched_member_an_update(
    client, make_member, grant_permission, make_position
):
    position = make_position(code="membre_si", name="Membre SI", category="member")
    admin = _org_admin(make_member, grant_permission)
    member = make_member(sub="known", email="known@etic-insa.com")
    rows = [_with_position(_row("r1", member.email), position)]

    body = _validate(client, admin, rows)
    assert body["rows"][0]["action"] == "update"
    assert body["rows"][0]["conflicts"] == []

    resp = _commit(client, admin, rows)
    assert resp.status_code == 200, resp.text
    assert resp.json()["updated"] == 1 and resp.json()["mandates_created"] == 1
    assert _mandates_of(member.email) == [("membre_si", _current_year())]


def test_handing_out_a_position_requires_org_manage(
    client, make_member, grant_permission, make_position
):
    position = make_position(code="membre_si", name="Membre SI", category="member")
    importer = _admin(make_member, grant_permission)
    rows = [_with_position(_row("r1", "recrue@etic-insa.com"), position)]

    body = _validate(client, importer, rows)
    assert body["can_commit"] is False
    assert any("eticmembers.org.manage" in error for error in body["errors"])
    # Nothing vetted, nothing announced: no mandate counted for a position the actor may not give.
    assert body["rows"][0]["mandate_action"] is None
    assert body["counts"]["mandates_to_create"] == 0
    assert _commit(client, importer, rows).status_code == 409
    assert _member("recrue@etic-insa.com") is None

    # A skipped line's position is irrelevant: it never blocks.
    skipped = [{**rows[0], "mode": "skip"}, _row("r2", "autre@etic-insa.com")]
    assert _validate(client, importer, skipped)["can_commit"] is True


def test_a_position_granting_rights_the_importer_lacks_is_refused_in_the_table(
    client, make_member, grant_permission, make_position
):
    grant_permission("powerful", "eticmembers.access.manage")
    position = make_position(code="resp_dsi", name="Responsable DSI", groups=["powerful"])
    admin = _org_admin(make_member, grant_permission)
    rows = [_with_position(_row("r1", "recrue@etic-insa.com"), position)]

    body = _validate(client, admin, rows)
    assert body["rows"][0]["position_error"] is not None
    assert body["can_commit"] is False


def test_the_poste_column_is_resolved_by_the_exact_position_name(
    client, make_member, grant_permission, make_position
):
    position = make_position(code="membre_si", name="Membre SI", category="member")
    make_position(code="president", name="Président", category="president")
    admin = _org_admin(make_member, grant_permission)

    def named(key, email, name):
        return {**_row(key, email), "position_name": name}

    rows = [
        named("exact", "a@etic-insa.com", "  Membre SI "),  # trimmed, nothing more
        named("case", "b@etic-insa.com", "membre si"),  # not the exact name
        named("unknown", "c@etic-insa.com", "Pôle SI"),
        named("board", "d@etic-insa.com", "Président"),
    ]
    body = _validate(client, admin, rows)
    by_key = {row["key"]: row for row in body["rows"]}

    assert by_key["exact"]["position_id"] == str(position.id)
    assert by_key["exact"]["mandate_action"] == "create"
    assert "membre si" in by_key["case"]["position_error"]
    assert "Pôle SI" in by_key["unknown"]["position_error"]
    # A board seat is resolved like any other position.
    assert by_key["board"]["mandate_action"] == "create"
    assert body["can_commit"] is False

    # The id the menu chose always wins over the file's cell.
    chosen = {**named("r1", "a@etic-insa.com", "Inconnu"), "position_id": str(position.id)}
    assert _validate(client, admin, [chosen])["can_commit"] is True


def test_two_positions_sharing_a_name_make_the_poste_cell_ambiguous(
    client, make_member, grant_permission, make_position
):
    make_position(code="membre_si", name="Membre", category="member", pole="si")
    make_position(code="membre_marketing", name="Membre", category="member", pole="marketing")
    admin = _org_admin(make_member, grant_permission)
    body = _validate(client, admin, [{**_row("r1", "a@etic-insa.com"), "position_name": "Membre"}])
    assert "Plusieurs postes" in body["rows"][0]["position_error"]


def test_a_poste_cell_requires_org_manage_too(client, make_member, grant_permission, make_position):
    make_position(code="membre_si", name="Membre SI", category="member")
    importer = _admin(make_member, grant_permission)
    rows = [{**_row("r1", "a@etic-insa.com"), "position_name": "Membre SI"}]
    body = _validate(client, importer, rows)
    assert body["can_commit"] is False
    assert any("eticmembers.org.manage" in error for error in body["errors"])


def test_a_poste_cell_commits_a_mandate(client, make_member, grant_permission, make_position):
    make_position(code="membre_si", name="Membre SI", category="member")
    admin = _org_admin(make_member, grant_permission)
    rows = [{**_row("r1", "recrue@etic-insa.com"), "position_name": "Membre SI"}]
    resp = _commit(client, admin, rows)
    assert resp.status_code == 200, resp.text
    assert resp.json()["mandates_created"] == 1
    assert _mandates_of("recrue@etic-insa.com") == [("membre_si", _current_year())]


def _etic_sample_positions(client, admin) -> list[str]:
    resp = client.get(
        "/api/v1/members/import/schema", headers=auth_headers(admin.google_sub, admin.email)
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    column = body["etic_sample_headers"].index("Poste")
    return [row[column] for row in body["etic_sample_rows"]]


def test_the_etic_sample_names_a_position_only_for_who_may_hand_it_out(
    client, make_member, grant_permission, make_position
):
    make_position(code="membre_si", name="Membre SI", category="member")
    # Without org.manage the sample would be refused on re-import: the cells stay neutral, the
    # column stays (it documents the format).
    assert _etic_sample_positions(client, _admin(make_member, grant_permission)) == ["", "", ""]
    assert _etic_sample_positions(client, _org_admin(make_member, grant_permission)) == [
        "Membre SI",
        "Membre SI",
        "",
    ]


def test_the_etic_sample_never_names_an_ambiguous_position(
    client, make_member, grant_permission, make_position
):
    # « Membre » exists in two poles (and sorts first): naming it would make the sample ambiguous.
    make_position(code="membre_achats", name="Membre", category="member", pole="achats")
    make_position(code="membre_zeta", name="Membre", category="member", pole="zeta")
    make_position(code="charge_si", name="Chargé SI", category="member", pole="si")
    admin = _org_admin(make_member, grant_permission)
    assert _etic_sample_positions(client, admin) == ["Chargé SI", "Chargé SI", ""]


def test_a_mandate_vanishing_mid_flight_stops_the_commit(
    client, make_member, grant_permission, make_position
):
    held = make_position(code="membre_si", name="Membre SI", category="member")
    admin = _org_admin(make_member, grant_permission)
    member = make_member(sub="in-office", email="in.office@etic-insa.com")
    _add_mandate(member.id, held.id, _current_year())
    rows = [_with_position(_row("r1", member.email, first_name="Nouveau"), held)]

    # Confirmed: an update of the first name, the member « déjà à ce poste ».
    headers = auth_headers(admin.google_sub, admin.email)
    preview = client.post("/api/v1/members/import/validate", json={"rows": rows}, headers=headers)
    confirmed = preview.json()["rows"][0]
    assert (confirmed["action"], confirmed["mandate_action"]) == ("update", "unchanged")

    # The mandate is deleted elsewhere before the commit.
    session = SessionLocal()
    try:
        session.query(Mandate).filter_by(member_id=member.id).delete()
        session.commit()
    finally:
        session.close()

    resp = _commit(
        client,
        admin,
        rows,
        expected={"r1": "update"},
        expected_mandate={"r1": "unchanged"},
    )
    # Still an « update », but it would now create a mandate nobody was shown.
    assert resp.status_code == 409, resp.text
    assert resp.json()["error"]["code"] == "plan_changed"
    assert _mandates_of(member.email) == []


def test_an_overlong_poste_cell_is_an_error_of_its_line_not_of_the_request(
    client, make_member, grant_permission
):
    admin = _org_admin(make_member, grant_permission)
    rows = [
        {**_row("r1", "a@etic-insa.com"), "position_name": "x" * 300},
        _row("r2", "b@etic-insa.com"),
    ]
    body = _validate(client, admin, rows)  # 200: the table still gets its verdict
    by_key = {row["key"]: row for row in body["rows"]}
    assert by_key["r1"]["position_error"] is not None
    assert by_key["r2"]["position_error"] is None


def test_the_etic_sample_never_names_a_position_the_actor_could_not_hand_out(
    client, make_member, grant_permission, make_position
):
    # « Achats » sorts first, but grants a permission the downloading admin does not hold.
    grant_permission("powerful", "eticmembers.access.manage")
    make_position(code="resp_achats", name="Achats", category="member", groups=["powerful"])
    make_position(code="membre_si", name="Membre SI", category="member")
    admin = _org_admin(make_member, grant_permission)
    assert _etic_sample_positions(client, admin) == ["Membre SI", "Membre SI", ""]


def test_the_etic_sample_never_names_an_officer_seat(
    client, make_member, grant_permission, make_position
):
    # « Président » sorts before « Responsable SI » but gives one seat to two recruits: refused.
    make_position(code="president", name="Président", category="president")
    make_position(code="resp_si", name="Responsable SI", category="board")
    admin = _org_admin(make_member, grant_permission)
    assert _etic_sample_positions(client, admin) == ["Responsable SI", "Responsable SI", ""]


def test_the_plan_flags_a_hubspot_id_the_importer_may_not_write(
    client, make_member, grant_permission
):
    # Refused on its line by /validate — not by a 403 rolling the whole commit back.
    grant_permission("docs_admin", "eticdocs.manage")
    privileged = make_member(groups=["docs_admin"], email="docs.admin@etic-insa.com")
    admin = _admin(make_member, grant_permission)
    rows = [
        _row("r1", privileged.email, hubspot_id="83871199"),
        _row("r2", "recrue@etic-insa.com", hubspot_id="83871200"),  # a new member holds nothing
    ]
    body = _validate(client, admin, rows)
    by_key = {row["key"]: row for row in body["rows"]}
    assert "hubspot_id" in by_key["r1"]["field_errors"]
    assert by_key["r2"]["field_errors"] == {}
    assert body["can_commit"] is False


def test_the_plan_flags_a_protected_member_the_importer_may_not_edit(
    client, make_member, grant_permission
):
    grant_permission("superadministrateur", "*")
    superadmin = make_member(groups=["superadministrateur"], email="sa@etic-insa.com")
    admin = _admin(make_member, grant_permission)
    body = _validate(client, admin, [_row("r1", superadmin.email, phone="0612345678")])
    assert any("droits protégés" in error for error in body["rows"][0]["errors"])
    assert body["can_commit"] is False
    # Nothing to change on them: nothing to refuse either.
    assert _validate(client, admin, [_row("r1", superadmin.email)])["can_commit"] is True
