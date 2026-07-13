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
* **An existing member is never silently overwritten.** A row whose e-mail already exists
  is a *conflict*: it blocks the import until the admin explicitly picks « mettre à jour »
  or « ignorer » on that line. Even then an update only ever *fills* fields — an empty CSV
  cell means "not provided", never "erase".
* **All or nothing.** The commit runs in the request transaction, so a failure anywhere
  (a race creating the same e-mail, a DB constraint…) rolls the whole import back.

The CSV itself is parsed client-side: this module receives rows already mapped to ETIC
field names and re-validates every value — the file is never trusted.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from typing import Any

from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import conflict
from app.models import Member, MemberImportDraft
from app.models.member import MEMBER_STATUSES
from app.schemas.member import (
    MemberCreate,
    MemberUpdate,
    validate_email,
    validate_phone,
    validate_status,
)
from app.schemas.member_import import MemberImportFieldSpec
from app.services import audit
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
    """The single stored draft, or ``None``. Most recent wins if legacy extras exist."""
    return db.execute(
        select(MemberImportDraft).order_by(MemberImportDraft.updated_at.desc()).limit(1)
    ).scalar_one_or_none()


def save_draft(
    db: Session,
    *,
    actor_member_id: uuid.UUID,
    file_name: str | None,
    payload: dict[str, Any],
) -> MemberImportDraft:
    """Store the in-progress import, replacing any previous draft (single-draft rule).

    The payload is opaque UI state — a draft may be arbitrarily incomplete, so the strict
    validation only happens at preview/commit time. Saving is deliberately not audited:
    the UI autosaves continuously, and the commit/cancel actions are the audited events.
    """
    rows = list(db.execute(select(MemberImportDraft)).scalars().all())
    draft = rows[0] if rows else None
    for extra in rows[1:]:
        db.delete(extra)
    if draft is None:
        draft = MemberImportDraft(file_name=file_name, payload=payload)
        db.add(draft)
    else:
        draft.file_name = file_name
        draft.payload = payload
        # A new save reopens a completed draft: the admin resumed the process.
        draft.completed_at = None
    draft.updated_by = actor_member_id
    db.flush()
    return draft


def delete_draft(
    db: Session,
    *,
    actor_member_id: uuid.UUID,
    request: Request | None = None,
) -> None:
    """Drop the stored draft (« annuler l'import » / « repartir de zéro »)."""
    rows = list(db.execute(select(MemberImportDraft)).scalars().all())
    for row in rows:
        db.delete(row)
    if rows:
        db.flush()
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
    mode: str  # create | update | skip
    values: dict[str, str | None]  # normalised
    existing: Member | None = None
    field_errors: dict[str, str] = field(default_factory=dict)
    errors: list[str] = field(default_factory=list)
    # Fields whose imported value differs from the existing member's (update rows).
    changes: dict[str, str | None] = field(default_factory=dict)
    # This row's e-mail appears on another (non-skipped) row of the same file.
    is_duplicate: bool = False

    @property
    def is_valid(self) -> bool:
        return not self.field_errors and not self.errors

    @property
    def action(self) -> str:
        if self.mode == "skip":
            return "skip"
        if not self.is_valid:
            return "none"
        if self.mode == "update":
            return "update" if self.changes else "unchanged"
        return "create"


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
                clean[key] = validate_email(value)
            elif spec.kind == "phone":
                # Normalised to E.164 — same as a member typed into the form.
                clean[key] = validate_phone(value)
            elif spec.kind == "date":
                clean[key] = _parse_date(value)
            elif spec.kind == "enum":
                clean[key] = validate_status(value)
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
    seen: dict[str, int] = {}
    for row in considered:
        email = (row.values.get("email") or "").lower()
        if email:
            seen[email] = seen.get(email, 0) + 1
    for row in considered:
        email = (row.values.get("email") or "").lower()
        if email and seen.get(email, 0) > 1:
            row.is_duplicate = True
            row.errors.append(
                "Cette adresse e-mail apparaît sur plusieurs lignes du fichier : ne gardez "
                "qu'une seule ligne (supprimez ou ignorez les autres)."
            )

    # --- Conflicts with members already in base ---------------------------------------
    # Looked up for every row, skipped ones included: an ignored line is usually ignored
    # *because* it collides with someone, and the table keeps showing who.
    existing = _existing_by_email(
        db,
        [(row.values.get("email") or "").lower() for row in plan_rows if row.values.get("email")],
    )
    for row in plan_rows:
        email = (row.values.get("email") or "").lower()
        row.existing = existing.get(email) if email else None

    for row in considered:
        member = row.existing

        if member is None:
            if row.mode == "update":
                row.errors.append(
                    "Aucun membre existant ne porte cette adresse e-mail : cette ligne ne peut "
                    "pas être une mise à jour. Repassez-la en « Créer »."
                )
            continue

        if row.mode == "create":
            row.errors.append(
                f"Un membre existe déjà avec cette adresse e-mail : « {member.display_label} » "
                f"({member.email}). Choisissez « Mettre à jour » pour compléter sa fiche, ou "
                "ignorez la ligne."
            )
            continue

        # mode == "update": the admin explicitly asked to touch this member.
        if member.is_functional:
            row.errors.append(
                "Le membre existant est un compte fonctionnel : l'import de membres ne peut pas "
                "le modifier. Ignorez la ligne."
            )
            continue
        # An empty cell means "not provided": only a value actually present in the file, and
        # actually different, is written. Nothing is ever erased by an import.
        row.changes = {
            key: value
            for key, value in row.values.items()
            if key != "email" and value is not None and value != _member_value(member, key)
        }

    if not considered:
        errors.append(
            "Aucune ligne à importer : toutes les lignes sont ignorées ou le fichier est vide."
        )

    return _Plan(plan_rows, errors)


def preview(db: Session, payload: Any) -> _Plan:
    return _build_plan(db, payload)


def field_conflicts(row: _PlanRow) -> list[tuple[str, str | None, str | None]]:
    """``(field, current value, incoming value)`` for every field of an existing member the
    file would change — what the UI shows as « les données du fichier qui entrent en conflit »."""
    if row.existing is None:
        return []
    out: list[tuple[str, str | None, str | None]] = []
    for key in IMPORT_FIELDS:
        if key == "email":
            continue
        incoming = row.values.get(key)
        if incoming is None:
            continue
        current = _member_value(row.existing, key)
        if incoming != current:
            out.append((key, current, incoming))
    return out


# --- Commit ---------------------------------------------------------------------------


def commit(
    db: Session,
    *,
    actor: Member,
    payload: Any,
    request: Request | None = None,
) -> dict[str, Any]:
    """Execute a validated import in the request transaction (all-or-nothing).

    Members go through ``services.members.create_member`` / ``update_member``, so an
    imported member is indistinguishable from one added by hand: same validation, same
    person/functional invariant, same per-member audit entry. Any error raised there
    aborts the whole request and ``get_db`` rolls every row back.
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

    created = updated = unchanged = 0
    skipped_rows: list[dict[str, str | None]] = []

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
            members_service.create_member(
                db,
                data=MemberCreate(
                    email=row.values["email"],  # type: ignore[arg-type]
                    first_name=row.values.get("first_name"),
                    last_name=row.values.get("last_name"),
                    phone=row.values.get("phone"),
                    birth_date=row.values.get("birth_date"),  # type: ignore[arg-type]
                    status=row.values.get("status") or "active",
                    account_type="person",
                    hubspot_id=row.values.get("hubspot_id"),
                    slack_id=row.values.get("slack_id"),
                ),
                actor=actor,
                request=request,
            )
            created += 1
        elif row.action == "update":
            member = members_service.get_member_or_404(db, row.existing.id)  # type: ignore[union-attr]
            members_service.update_member(
                db,
                member=member,
                data=MemberUpdate(**row.changes),  # type: ignore[arg-type]
                actor=actor,
                request=request,
            )
            updated += 1

    # The committed draft is kept (flagged) so the utility can later offer to resume it.
    draft = get_draft(db)
    if draft is not None:
        draft.completed_at = datetime.now(UTC)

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
            "file_name": draft.file_name if draft is not None else None,
        },
        request=request,
    )
    return summary
