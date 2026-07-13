"""CSV member-import business logic.

The utility adds several dozen members at once — typically right after a recruitment —
from a CSV in the format Google Workspace expects for its bulk user upload, so a single
file feeds both Google and ETIC Members. Three rules structure the design, mirroring the
mandate-handover utility:

* **Nothing is written until the explicit commit.** The in-progress import lives in the
  single shared :class:`~app.models.member_import.MemberImportDraft` row (replaced on
  save), so any admin can resume it from any browser. Preview and commit run the exact
  same validation (:func:`_build_plan`); commit refuses to run while any row carries a
  blocking error, and it reuses ``services.members.create_member`` / ``update_member`` so
  an imported member is byte-for-byte what the « Ajouter un membre » form would have
  produced — same validators, same person/functional invariant, same audit entries.
* **Create or update is derived, never chosen.** The e-mail is the member's unique
  identifier: a row whose e-mail is already in base updates that member, any other row
  creates one. The admin arbitrates nothing — the only decision left on a line is to import
  it or to leave it out (``mode``). On an update **the file is authoritative for every field
  it carries**: a value present in the CSV and different from the member's replaces it —
  ``status`` included, so an import can move somebody back to ``active`` or ``disabled``.
  What the file does *not* carry it does not touch: an empty cell means "not provided",
  never "erase". Nothing is written blind — the preview lists every value that would change
  (:func:`field_conflicts`), member by member, before the commit.
* **All or nothing.** The commit runs in the request transaction, so a failure anywhere
  (a race creating the same e-mail, a DB constraint…) rolls the whole import back.

The CSV itself is parsed client-side: this module receives rows already mapped to ETIC
field names and re-validates every value — the file is never trusted.
"""

from __future__ import annotations

import uuid
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from typing import Any

from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import AppError, conflict
from app.models import Member, MemberImportDraft
from app.models.member import MEMBER_GENDERS, MEMBER_STATUSES
from app.schemas.member import (
    MemberCreate,
    MemberUpdate,
    validate_email,
    validate_gender,
    validate_phone,
    validate_status,
)
from app.schemas.member_import import MemberImportFieldSpec
from app.services import audit, drafts
from app.services import members as members_service

# Cap on a single import. Comfortably above a recruitment wave (a few dozen), low enough
# that the whole plan stays one snappy request.
MAX_IMPORT_ROWS = 500

# Every column of ``members`` that an import must NOT be able to set, and why. Together with
# ``FIELD_SPECS`` below it partitions the table: each column is either importable or listed
# here (``tests/test_member_import.py`` asserts it, so adding a column to the model fails the
# suite until it is classified — see the "règle d'évolution" of the cahier, §8.2).
NON_IMPORTABLE_FIELDS: dict[str, str] = {
    "id": "Clé primaire générée par l'application.",
    "token_version": (
        "Génération de session, gérée par l'authentification (déconnexion, désactivation). "
        "Un CSV qui pourrait la rabaisser ressusciterait des jetons révoqués."
    ),
    "google_sub": (
        "Complété à la première connexion à partir de l'e-mail vérifié : un CSV ne doit pas "
        "pouvoir fixer l'identité Google d'un compte."
    ),
    "account_type": "L'import ne crée que des personnes ; un compte fonctionnel se crée à la main.",
    "role": "Propre aux comptes fonctionnels, que l'import ne crée pas.",
    "profile_picture_url": "Fichier : non exprimable dans un CSV.",
    "membership_form_url": "Fichier : non exprimable dans un CSV.",
    "email_verified": "Dérivé de l'authentification Google, jamais fourni par un appelant.",
    "disabled_at": "Dérivé du passage au statut « disabled ».",
    "last_login_at": "Dérivé de l'authentification.",
    "created_at": "Horodatage de la base.",
    "updated_at": "Horodatage de la base.",
}

# The importable fields: every member column a valid manual creation could set and that a CSV
# can carry. This list is the single source of truth — it drives the CSV column mapping, the
# in-table validation *and* both sample files (served by ``GET /members/import/schema``), so a
# new member field becomes importable everywhere by being added here, and nowhere else.
# ``max_length`` mirrors the column widths in ``models/member.py``: PostgreSQL would refuse a
# longer value, so the import must reject it with a field-level message instead.
FIELD_SPECS: list[MemberImportFieldSpec] = [
    MemberImportFieldSpec(
        key="email",
        label="E-mail",
        required=True,
        kind="email",
        max_length=320,
        help="Identifiant unique du membre. Le compte Google est lié à la première connexion.",
        csv_headers=["Email Address", "Email", "E-mail", "Adresse e-mail"],
    ),
    MemberImportFieldSpec(
        key="gender",
        label="Civilité",
        required=False,
        kind="enum",
        options=list(MEMBER_GENDERS),
        # Not required, unlike what the UI asks of a member on themselves: a recruitment file
        # rarely carries the civility, and the profile-completion prompt collects it at the
        # recruit's first login anyway. Failing the import over it would help nobody.
        help="Colonne propre à ETIC Members. « M » / « Mme » sont acceptés.",
        csv_headers=["Civilité", "Civilite", "Genre", "Gender"],
    ),
    MemberImportFieldSpec(
        key="first_name",
        label="Prénom",
        required=False,
        kind="text",
        max_length=255,
        csv_headers=["First Name", "Prénom", "Prenom", "Given Name"],
    ),
    MemberImportFieldSpec(
        key="last_name",
        label="Nom",
        required=False,
        kind="text",
        max_length=255,
        csv_headers=["Last Name", "Nom", "Nom de famille", "Family Name"],
    ),
    MemberImportFieldSpec(
        key="phone",
        label="Téléphone",
        required=False,
        kind="phone",
        max_length=30,
        help="Normalisé au format international (+33…). Numéro français accepté tel quel.",
        # Google spreads phone numbers over four columns: take the most personal one that
        # carries a value.
        csv_headers=[
            "Mobile Phone",
            "Recovery Phone",
            "Work Phone",
            "Home Phone",
            "Téléphone",
            "Phone",
        ],
    ),
    MemberImportFieldSpec(
        key="birth_date",
        label="Date de naissance",
        required=False,
        kind="date",
        help="Colonne propre à ETIC Members (Google n'en a pas). JJ/MM/AAAA ou AAAA-MM-JJ.",
        csv_headers=["Birth Date", "Date de naissance", "Date of Birth"],
    ),
    MemberImportFieldSpec(
        key="status",
        label="Statut",
        required=False,
        kind="enum",
        options=list(MEMBER_STATUSES),
        help="Colonne propre à ETIC Members. Par défaut : actif.",
        csv_headers=["Status", "Statut"],
    ),
    MemberImportFieldSpec(
        key="hubspot_id",
        label="ID HubSpot",
        required=False,
        kind="text",
        max_length=64,
        help="Colonne propre à ETIC Members.",
        csv_headers=["ID HubSpot", "HubSpot ID", "Hubspot Id"],
    ),
    MemberImportFieldSpec(
        key="slack_id",
        label="ID Slack",
        required=False,
        kind="text",
        max_length=64,
        help="Colonne propre à ETIC Members.",
        csv_headers=["ID Slack", "Slack ID", "Slack Id"],
    ),
]

IMPORT_FIELDS: tuple[str, ...] = tuple(spec.key for spec in FIELD_SPECS)
_SPEC_BY_KEY: dict[str, MemberImportFieldSpec] = {spec.key: spec for spec in FIELD_SPECS}

# The Google Workspace bulk-upload template, verbatim. The sample file we hand out uses
# exactly these columns and nothing else, so it can be uploaded to the Google admin
# console as-is — Google rejects a file carrying columns it does not know.
GOOGLE_TEMPLATE_HEADERS: list[str] = [
    "First Name [Required]",
    "Last Name [Required]",
    "Email Address [Required]",
    "Password [Required]",
    "Password Hash Function [UPLOAD ONLY]",
    "Org Unit Path [Required]",
    "New Primary Email [UPLOAD ONLY]",
    "Recovery Email",
    "Home Secondary Email",
    "Work Secondary Email",
    "Recovery Phone [MUST BE IN THE E.164 FORMAT]",
    "Work Phone",
    "Home Phone",
    "Mobile Phone",
    "Work Address",
    "Home Address",
    "Employee ID",
    "Employee Type",
    "Employee Title",
    "Manager Email",
    "Department",
    "Cost Center",
    "Building ID",
    "Floor Name",
    "Floor Section",
    "Change Password at Next Sign-In",
    "New Status [UPLOAD ONLY]",
    "Advanced Protection Program enrollment",
]


def _sample_row(first: str, last: str, email: str, mobile: str, title: str, dept: str) -> list[str]:
    by_header = {
        "First Name [Required]": first,
        "Last Name [Required]": last,
        "Email Address [Required]": email,
        # Google requires a password on a new account; the member changes it at first
        # sign-in thanks to the flag below. ETIC Members ignores both columns.
        "Password [Required]": "MotDePasseProvisoire1!",
        "Org Unit Path [Required]": "/",
        "Mobile Phone": mobile,
        "Employee Title": title,
        "Department": dept,
        "Change Password at Next Sign-In": "TRUE",
    }
    return [by_header.get(header, "") for header in GOOGLE_TEMPLATE_HEADERS]


SAMPLE_ROWS: list[list[str]] = [
    _sample_row(
        "Camille", "Durand", "camille.durand@etic-insa.com", "+33612345678", "Membre", "ETIC"
    ),
    _sample_row("Noé", "Lefèvre", "noe.lefevre@etic-insa.com", "06 98 76 54 32", "Membre", "ETIC"),
    _sample_row("Inès", "Bernard", "ines.bernard@etic-insa.com", "", "Membre", "ETIC"),
]


# --- ETIC Members sample (the complete one) --------------------------------------------
# The Google template cannot express a birth date, a status or the external ids: it has no
# such column, and adding one would make the file unusable in the Google admin console. So
# a second sample exists, for ETIC Members only, covering *every* importable field. Its
# headers are simply the fields' own labels — each one is an accepted header (asserted by
# ``tests/test_member_import.py``), so the file maps onto itself with nothing left over.
ETIC_SAMPLE_HEADERS: list[str] = [spec.label for spec in FIELD_SPECS]

ETIC_SAMPLE_ROWS: list[list[str]] = [
    # A complete member.
    [
        "camille.durand@etic-insa.com",
        "Mme",
        "Camille",
        "Durand",
        "+33612345678",
        "1999-05-04",
        "active",
        "83871199",
        "U09BG3TKT32",
    ],
    # Only what a recruitment form actually collects: everything else may stay empty.
    [
        "noe.lefevre@etic-insa.com",
        "M",
        "Noé",
        "Lefèvre",
        "06 98 76 54 32",
        "14/02/2003",
        "active",
        "",
        "",
    ],
    # An alumnus re-imported: the status column is what makes the difference.
    [
        "ines.bernard@etic-insa.com",
        "",
        "Inès",
        "Bernard",
        "",
        "",
        "alumni",
        "",
        "",
    ],
]


# --- Draft (single shared row) --------------------------------------------------------


def get_draft(db: Session) -> MemberImportDraft | None:
    """The single stored draft, or ``None`` (see :mod:`app.services.drafts`)."""
    return drafts.get_single(db, MemberImportDraft)


def save_draft(
    db: Session,
    *,
    actor_member_id: uuid.UUID,
    file_name: str | None,
    payload: dict[str, Any],
    expected_version: int,
) -> MemberImportDraft:
    """Store the in-progress import (single-draft rules in :mod:`app.services.drafts`).

    ``expected_version`` is the version the client read: a stale one is refused rather than
    winning silently, and a committed draft is not writable at all (its payload — the
    recruits' personal data — was purged and must stay so).
    """
    return drafts.save_single(
        db,
        MemberImportDraft,
        actor_member_id=actor_member_id,
        payload=payload,
        expected_version=expected_version,
        fields={"file_name": file_name},
    )


def delete_draft(
    db: Session,
    *,
    actor_member_id: uuid.UUID,
    request: Request | None = None,
) -> None:
    """Drop the stored draft (« annuler l'import » / « repartir de zéro »)."""
    rows = drafts.delete_all(db, MemberImportDraft)
    if rows:
        audit.record(
            db,
            actor_member_id=actor_member_id,
            action="member.import_cancelled",
            resource_type="member_import",
            new_value={"file_name": rows[0].file_name},
            request=request,
        )


# --- Plan computation (shared by preview and commit) ----------------------------------


@dataclass
class _PlanRow:
    key: str
    mode: str  # import | skip
    values: dict[str, str | None]  # normalised
    existing: Member | None = None
    field_errors: dict[str, str] = field(default_factory=dict)
    errors: list[str] = field(default_factory=list)
    # Fields whose imported value differs from the existing member's (matched rows).
    changes: dict[str, str | None] = field(default_factory=dict)
    # This row's e-mail appears on another (non-skipped) row of the same file.
    is_duplicate: bool = False

    @property
    def is_valid(self) -> bool:
        return not self.field_errors and not self.errors

    @property
    def action(self) -> str:
        """Create or update is *derived* from the e-mail, never chosen: the e-mail is the
        member's unique identifier, so a row either designates somebody already in base — and
        fills in what the file brings — or it designates a new member."""
        if self.mode == "skip":
            return "skip"
        if not self.is_valid:
            return "none"
        if self.existing is None:
            return "create"
        return "update" if self.changes else "unchanged"


@dataclass
class _Plan:
    rows: list[_PlanRow]
    errors: list[str]  # global blocking errors

    @property
    def can_commit(self) -> bool:
        return not self.errors and all(row.is_valid for row in self.rows)

    @property
    def filled_fields(self) -> list[str]:
        """ETIC fields at least one imported row actually carries a value for — the basis
        of the recap's « champs qui seront renseignés »."""
        written = [row for row in self.rows if row.action in ("create", "update")]
        return [
            key for key in IMPORT_FIELDS if any(row.values.get(key) is not None for row in written)
        ]


def _clean(value: str | None) -> str | None:
    """Trim, and treat an empty cell as "not provided" — never as "erase"."""
    if value is None:
        return None
    trimmed = value.strip()
    return trimmed or None


# The validator of every ``kind="enum"`` field, keyed by field. Each one is the very function
# a manual creation goes through (``schemas.member``), so the file and the form accept exactly
# the same values — and both normalise what an admin typed by hand ("Mme") to what the column
# stores ("female").
_ENUM_VALIDATORS: dict[str, Callable[[str], str]] = {
    "status": validate_status,
    "gender": validate_gender,
}


def _parse_date(value: str) -> str:
    """Accept the ISO form and the French one; return ISO (what the DB column stores)."""
    for fmt in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%d.%m.%Y"):
        try:
            return datetime.strptime(value, fmt).date().isoformat()
        except ValueError:
            continue
    raise ValueError("Date invalide. Formats acceptés : JJ/MM/AAAA ou AAAA-MM-JJ.")


def _validate_values(values: dict[str, str | None]) -> tuple[dict[str, str | None], dict[str, str]]:
    """Normalise and validate one row's values against the member rules.

    Returns ``(normalised values, per-field error messages)``. The rules are the ones a
    manual creation goes through (``schemas.member``), plus the column widths the database
    would otherwise enforce with an opaque error.
    """
    clean: dict[str, str | None] = {key: _clean(values.get(key)) for key in IMPORT_FIELDS}
    errors: dict[str, str] = {}

    for key, value in clean.items():
        spec = _SPEC_BY_KEY[key]
        if value is None:
            if spec.required:
                errors[key] = "Champ obligatoire."
            continue
        if spec.max_length is not None and len(value) > spec.max_length:
            errors[key] = f"Trop long : {len(value)} caractères (maximum {spec.max_length})."
            continue
        try:
            if spec.kind == "email":
                # Lower-cased, and not merely validated: the e-mail is the account's identity
                # anchor. It is stored verbatim, and the Google sub is bound on first login by
                # matching the *verified* address Google sends — always lower-case. A CSV cell
                # reading "Camille.Durand@…" would therefore create a member no Google account
                # can ever bind to, silently. The duplicate/conflict lookups below already
                # compare case-insensitively; writing the address that way closes the loop.
                clean[key] = validate_email(value).lower()
            elif spec.kind == "phone":
                # Normalised to E.164 — same as a member typed into the form.
                clean[key] = validate_phone(value)
            elif spec.kind == "date":
                clean[key] = _parse_date(value)
            elif spec.kind == "enum":
                clean[key] = _ENUM_VALIDATORS[key](value)
        except ValueError as exc:
            errors[key] = str(exc)

    return clean, errors


def _existing_by_email(db: Session, emails: list[str]) -> dict[str, Member]:
    """Members already in base, keyed by lower-cased e-mail.

    The lookup is case-insensitive on purpose: ``members.email`` is unique verbatim, so
    "A.B@etic-insa.com" would slip past the constraint next to "a.b@etic-insa.com" and
    create a second account for the same person. Both are the same conflict here.
    """
    if not emails:
        return {}
    rows = db.execute(select(Member).where(func.lower(Member.email).in_(emails))).scalars().all()
    return {member.email.lower(): member for member in rows}


def _row_email(row: _PlanRow) -> str:
    """The row's e-mail, lower-cased — ``""`` when the cell is empty (an invalid row).

    Everything that identifies a member is keyed on this form: the duplicate detection inside
    the file and the lookup of existing members, which is case-insensitive because
    ``members.email`` is unique verbatim (see :func:`_existing_by_email`).
    """
    return (row.values.get("email") or "").lower()


def _member_value(member: Member, key: str) -> str | None:
    value = getattr(member, key, None)
    if value is None:
        return None
    return value.isoformat() if isinstance(value, date) else str(value)


def _build_plan(db: Session, payload: Any) -> _Plan:
    """Resolve an import request against the live database.

    Every row is re-validated and re-matched against today's members, so a preparation
    made days ago cannot commit on stale assumptions. All problems are collected (never
    raised) so the table can show every error at once.
    """
    errors: list[str] = []
    rows_in = list(payload.rows)

    if len(rows_in) > MAX_IMPORT_ROWS:
        errors.append(
            f"{len(rows_in)} lignes : l'import est limité à {MAX_IMPORT_ROWS} membres à la fois. "
            "Découpez le fichier."
        )
        return _Plan([], errors)

    plan_rows: list[_PlanRow] = []
    for row_in in rows_in:
        values, field_errors = _validate_values(row_in.values)
        plan_rows.append(
            _PlanRow(
                key=row_in.key,
                mode=row_in.mode,
                values=values,
                # A skipped row is left out of the import, so it can never block it: its
                # errors are irrelevant and are not even reported.
                field_errors={} if row_in.mode == "skip" else field_errors,
            )
        )

    considered = [row for row in plan_rows if row.mode != "skip"]

    # --- Duplicates inside the file ---------------------------------------------------
    seen = Counter(email for row in considered if (email := _row_email(row)))
    for row in considered:
        if seen[_row_email(row)] > 1:
            row.is_duplicate = True
            row.errors.append(
                "Cette adresse e-mail apparaît sur plusieurs lignes du fichier : ne gardez "
                "qu'une seule ligne (supprimez ou ignorez les autres)."
            )

    # --- Matching members already in base ---------------------------------------------
    # The e-mail is the member's unique identifier, so it alone decides create vs update —
    # there is nothing for the admin to arbitrate. Looked up for every row, skipped ones
    # included, so the table keeps naming the member an ignored line would have updated.
    existing = _existing_by_email(db, [email for row in plan_rows if (email := _row_email(row))])
    for row in plan_rows:
        member = existing.get(_row_email(row))
        row.existing = member
        if member is None:
            continue  # nobody carries this e-mail: the row creates a member

        # What the file would change on that member. The single definition of it: the commit
        # hands exactly this to ``update_member``, and the preview shows exactly this
        # (:func:`field_conflicts`) — the two can never drift apart. An empty cell means "not
        # provided": only a value actually present in the file, and actually different, is
        # written. An import fills a member in, it never erases them. Computed for every
        # matched row, ignored ones included, so the table keeps showing what a line left out
        # *would have* changed.
        row.changes = {
            key: value
            for key, value in row.values.items()
            if key != "email" and value is not None and value != _member_value(member, key)
        }

    for row in considered:
        # The one match the import cannot honour: a functional account is a role mailbox, and
        # this utility only ever deals with persons. Refuse the line rather than convert it.
        if row.existing is not None and row.existing.is_functional:
            row.errors.append(
                f"« {row.existing.email} » est un compte fonctionnel : l'import de membres ne "
                "peut pas le modifier. Ignorez la ligne, ou corrigez l'adresse."
            )

    if not considered:
        errors.append(
            "Aucune ligne à importer : toutes les lignes sont ignorées ou le fichier est vide."
        )

    return _Plan(plan_rows, errors)


def preview(db: Session, payload: Any) -> _Plan:
    return _build_plan(db, payload)


def field_conflicts(row: _PlanRow) -> list[tuple[str, str | None, str | None]]:
    """``(field, current value, incoming value)`` for every field of an existing member the
    file would change — what the preview shows before the commit writes it.

    Read straight from ``row.changes``, which is what the commit hands to ``update_member``:
    the preview cannot promise something else than what will be written, and there is a
    single definition of "the file changes this field" (in :func:`_build_plan`) to keep true.
    Ordered by ``IMPORT_FIELDS`` so the list reads in the table's column order.
    """
    if row.existing is None:
        return []
    return [
        (key, _member_value(row.existing, key), row.changes[key])
        for key in IMPORT_FIELDS
        if key in row.changes
    ]


# --- Commit ---------------------------------------------------------------------------


def _diverged_rows(plan: _Plan, payload: Any) -> list[dict[str, str | None]]:
    """The rows whose action moved between the admin's validation and this commit.

    The plan is always re-derived from the *live* database — a member created through the form
    in the meantime must land as an update, never as a duplicate. But re-deriving it silently
    is what made the utility lie: on an update « le fichier fait autorité sur chaque champ
    qu'il porte », so a row confirmed as a creation would rewrite an existing member's fields
    without a word. The admin therefore sends back the action ``/validate`` showed them, and a
    divergence stops the commit — nothing is written from a plan nobody confirmed.
    """
    return [
        {
            "key": row.key,
            "email": row.values.get("email"),
            "expected": row_in.expected_action,
            "actual": row.action,
        }
        for row, row_in in zip(plan.rows, payload.rows, strict=True)
        if row_in.expected_action != row.action
    ]


def commit(
    db: Session,
    *,
    actor: Member,
    payload: Any,
    request: Request | None = None,
) -> dict[str, Any]:
    """Execute a *confirmed* import in the request transaction (all-or-nothing).

    Members go through ``services.members.create_member`` / ``update_member``, so an
    imported member is indistinguishable from one added by hand: same validation, same
    person/functional invariant, same per-member audit entry. Any error raised there
    aborts the whole request and ``get_db`` rolls every row back.

    ``payload`` is a :class:`~app.schemas.member_import.MemberImportCommitRequest`: each row
    carries the action the admin confirmed, and the commit refuses to execute anything else
    (see :func:`_diverged_rows`).
    """
    plan = _build_plan(db, payload)
    if not plan.can_commit:
        details = plan.errors + [
            err for row in plan.rows for err in [*row.errors, *row.field_errors.values()]
        ]
        raise conflict(
            "L'import contient des erreurs bloquantes : corrigez-les avant d'enregistrer.",
            reason="member_import_invalid",
            errors=details,
        )

    diverged = _diverged_rows(plan, payload)
    if diverged:
        raise AppError(
            "plan_changed",
            f"La base a changé depuis votre validation : {len(diverged)} ligne(s) ne feraient "
            "plus ce que vous avez confirmé. Revalidez l'import avant de l'enregistrer.",
            409,
            {"rows": diverged},
        )

    created = updated = unchanged = 0
    skipped_rows: list[dict[str, str | None]] = []
    # The members this batch actually wrote. Each one also gets its own ``member.created`` /
    # ``member.updated`` entry (the services record those), but nothing would tie them back to
    # the import: answering « qu'a changé cet import ? » would mean correlating on timestamp
    # and actor. The commit entry therefore names them.
    touched: list[dict[str, str]] = []

    for row in plan.rows:
        if row.action == "skip":
            skipped_rows.append(
                {
                    "email": row.values.get("email"),
                    "reason": "Ligne ignorée : exclue de l'import par l'administrateur.",
                }
            )
            continue
        if row.action == "unchanged":
            unchanged += 1
            skipped_rows.append(
                {
                    "email": row.values.get("email"),
                    "reason": "Membre déjà à jour : aucune donnée du fichier ne le modifie.",
                }
            )
            continue
        if row.action == "create":
            member = members_service.create_member(
                db,
                # Built from ``IMPORT_FIELDS``, not from a hand-written argument list: adding a
                # field to ``FIELD_SPECS`` must be enough to make it importable everywhere, as
                # this module's docstring promises. A field listed there but forgotten here
                # would validate and preview perfectly, then silently not be written.
                data=MemberCreate(
                    **{key: row.values.get(key) for key in IMPORT_FIELDS if key != "status"},
                    status=row.values.get("status") or "active",  # the model's default
                    # The import only ever creates persons (see ``NON_IMPORTABLE_FIELDS``).
                    account_type="person",
                ),
                actor=actor,
                request=request,
            )
            created += 1
            touched.append({"action": "created", "id": str(member.id), "email": member.email})
        elif row.action == "update":
            # ``row.existing`` was read from this very session by ``_build_plan``: it is the
            # live instance, no need to fetch it again.
            member = row.existing
            assert member is not None  # noqa: S101 — an "update" action implies a match
            members_service.update_member(
                db,
                member=member,
                data=MemberUpdate(**row.changes),  # type: ignore[arg-type]
                actor=actor,
                request=request,
            )
            updated += 1
            touched.append(
                {
                    "action": "updated",
                    "id": str(member.id),
                    "email": member.email,
                    # The fields this import actually rewrote on an existing member — the one
                    # thing the per-member entry cannot say was *the file's* doing.
                    "fields": ", ".join(sorted(row.changes)),
                }
            )

    # The committed draft is kept (flagged) so reopening the utility can say the import was
    # already carried through — but its payload, a copy of every recruit's personal data, is
    # dropped: the members now live in their own table, and nothing else would ever clear it.
    draft = drafts.mark_completed(db, MemberImportDraft, datetime.now(UTC), purge_payload=True)

    # The file the audit names is the one the *committed* table came from, which the request
    # carries: the stored draft may lag behind it (the commit re-validates the rows it is
    # sent, not the ones last autosaved) or be absent entirely.
    file_name = payload.file_name or (draft.file_name if draft is not None else None)

    # ``skipped`` counts the lines the admin left out; ``skipped_rows`` also lists the
    # already-up-to-date ones, since the final report is about everything *not* written.
    # created + updated + unchanged + skipped therefore adds up to the number of rows.
    summary: dict[str, Any] = {
        "created": created,
        "updated": updated,
        "unchanged": unchanged,
        "skipped": sum(1 for row in plan.rows if row.action == "skip"),
        "skipped_rows": skipped_rows,
    }
    audit.record(
        db,
        actor_member_id=actor.id,
        action="member.import_committed",
        resource_type="member_import",
        new_value={
            "created": created,
            "updated": updated,
            "unchanged": unchanged,
            "skipped": summary["skipped"],
            "file_name": file_name,
            "members": touched,
        },
        request=request,
    )
    return summary
