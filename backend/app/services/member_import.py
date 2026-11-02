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
* **A position is chosen in the table, or named by the file.** Each row may carry the position
  (« poste d'affectation ») the member takes on the *current* mandate year — any position, board
  seats included — picked in the table's menu or given by the ETIC-only « Poste » column,
  resolved here by the position's *exact* name. The commit creates the mandate through
  ``services.mandates.create_mandate``, so the same rules hold as on the Mandats page: one
  position per member and per year (a matched member already holding *another* position this
  year blocks the row — the neutral choice leaves their mandates alone), one holder per officer
  seat and per year, and the anti-escalation guards — all checked here in the plan so the table
  shows them before the commit. Handing out a position is managing the organisation: it requires
  ``eticmembers.org.manage`` on top of the import's own permission, as the handover does.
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

from app.core.constants import MANDATE_TYPE_LABELS
from app.core.errors import AppError, conflict
from app.models import Mandate, Member, MemberImportDraft, Position
from app.models.member import MEMBER_GENDERS, MEMBER_STATUSES
from app.schemas.member import (
    GENDER_ALIASES,
    MemberCreate,
    MemberUpdate,
    validate_email,
    validate_gender,
    validate_hubspot_id,
    validate_phone,
    validate_status,
)
from app.schemas.member_import import MemberImportFieldSpec
from app.services import audit, drafts, rbac
from app.services import directory as directory_service
from app.services import mandates as mandates_service
from app.services import members as members_service
from app.services import positions as positions_service

# Cap on a single import. Comfortably above a recruitment wave (a few dozen), low enough
# that the whole plan stays one snappy request.
MAX_IMPORT_ROWS = 500

# Handing out a position is managing the organisation (POST /mandate/mandates requires it).
POSITION_PERMISSION = "eticmembers.org.manage"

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
    "notes": "Note interne saisie au cas par cas sur une fiche, hors d'un import de masse.",
    "email_verified": "Dérivé de l'authentification Google, jamais fourni par un appelant.",
    "disabled_at": "Dérivé du passage au statut « disabled ».",
    "theme": "Préférence d'affichage choisie par le membre lui-même, pas une donnée d'adhésion.",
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
        # A CSV cell says « Mme », never « female ». The aliases travel with the spec so the
        # browser can canonicalise the cell as it reads the file — exactly as the server would.
        option_aliases=dict(GENDER_ALIASES),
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
        help=(
            "Colonne propre à ETIC Members. Identifiant d'UTILISATEUR HubSpot (numérique), "
            "unique par membre — jamais un identifiant de contact."
        ),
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

# The « Poste » column of the ETIC format. Not a member field — it is not in ``FIELD_SPECS``,
# which partitions the ``members`` columns: its cell fills the row's position (a mandate on the
# current year), resolved by the position's *exact* name. Served with the fields so the browser
# maps it like any other column.
POSITION_COLUMN = MemberImportFieldSpec(
    key="position",
    label="Poste",
    required=False,
    kind="text",
    max_length=255,
    help=(
        "Colonne propre à ETIC Members. Nom exact d'un poste : crée un mandat sur "
        "l'année de mandat en cours."
    ),
    csv_headers=["Poste"],
)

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

# The Google template can't express a birth date, a status, the external ids or a position, so
# a second sample exists for ETIC Members only, covering every importable column. Its headers
# are the columns' own labels — each one an accepted header (asserted by
# tests/test_member_import.py).
ETIC_SAMPLE_HEADERS: list[str] = [spec.label for spec in FIELD_SPECS] + [POSITION_COLUMN.label]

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
        "Mme",
        "Inès",
        "Bernard",
        "",
        "",
        "alumni",
        "",
        "",
    ],
]


def etic_sample_rows(db: Session, *, actor: Member) -> list[list[str]]:
    """``ETIC_SAMPLE_ROWS`` plus their « Poste » cell.

    The sample is meant to import as-is *by whoever downloads it*, so the cell names a real
    position (no hard-coded name is guaranteed to exist) only when it would be accepted: the
    actor may hand positions out, the name designates exactly one position — two « Membre »
    in two poles would make it ambiguous, hence refused —, it is no officer seat (the sample
    gives it to two recruits), and it grants nothing the actor could not hand out (the
    anti-escalation guard). Otherwise the cells stay empty (neutral);
    the column itself is always there, it documents the format.
    """
    name = ""
    if rbac.has_permission(db, actor.id, POSITION_PERMISSION):
        # Uniqueness is counted over *every* position; the candidates are taken by name, minus
        # the officer seats — one holder per year, so two recruits sharing one is refused.
        rows = db.execute(
            select(Position.id, Position.name, Position.category).order_by(Position.name)
        ).all()
        counts = Counter(row.name for row in rows)
        candidates = [
            r.id
            for r in rows
            if counts[r.name] == 1 and not mandates_service.is_officer_category(r.category)
        ]
        positions = positions_service.load_by_ids(db, candidates)
        for position_id in candidates:
            try:
                # The same guard the import applies to a member it creates (somebody else by
                # construction): a position granting rights the actor lacks would be refused.
                mandates_service.guard_position_holding(
                    db,
                    actor_member_id=actor.id,
                    member_id=None,  # type: ignore[arg-type]
                    position=positions[position_id],
                    granting=True,
                )
            except AppError:
                continue
            name = positions[position_id].name
            break
    # The recruits get the position; the re-imported alumnus does not.
    cells = [name, name, ""]
    return [[*row, cell] for row, cell in zip(ETIC_SAMPLE_ROWS, cells, strict=True)]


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
    """Drop the stored draft (« annuler l'import » / « repartir de zéro »).

    Supprimer le reçu d'un import déjà enregistré n'annule rien : `delete_single` ne rend donc
    que les vraies annulations, et c'est tout ce que le journal retient.
    """
    cancelled = drafts.delete_single(db, MemberImportDraft)
    if cancelled is not None:
        audit.record(
            db,
            actor_member_id=actor_member_id,
            action="member.import_cancelled",
            resource_type="member_import",
            new_value={"file_name": cancelled.file_name},
            request=request,
        )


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
    # The position chosen for the row (``position_id``), resolved — ``None`` if unknown.
    position_id: uuid.UUID | None = None
    # The file's « Poste » cell, when the row carries a name rather than an id, and how many
    # positions bear exactly that name (only one designates a position).
    position_name: str | None = None
    position_name_matches: int = 0
    position: Position | None = None
    # Why that position cannot be handed out — blocking, like a field error, mais tenu à part :
    # ``field_errors`` ne porte que des colonnes de fiche (``FIELD_SPECS``).
    position_error: str | None = None
    # The mandate the matched member already holds on the current mandate year, if any.
    current_mandate: Mandate | None = None
    # What the commit does about the chosen position — set by _build_plan, and only for a
    # position that passed its checks on a valid row (never when the actor may not hand
    # positions out: announcing a mandate nobody vetted would describe nothing real):
    #   create    — a mandate is created on the current mandate year
    #   unchanged — the member already holds that very position this year
    mandate_action: str | None = None

    @property
    def is_valid(self) -> bool:
        return not self.field_errors and not self.errors and self.position_error is None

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
        return "update" if self.changes or self.mandate_action == "create" else "unchanged"


@dataclass
class _Plan:
    rows: list[_PlanRow]
    errors: list[str]  # global blocking errors
    # The mandate year the chosen positions are taken on.
    mandate_year: str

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
            elif key == "hubspot_id":
                # Identity-matching key: same format rule as the form and the satellite link.
                clean[key] = validate_hubspot_id(value)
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


def _position_ids_by_name(db: Session, names: set[str]) -> dict[str, list[uuid.UUID]]:
    """The id of every position carrying each given *exact* name — board ones included, so a
    « Poste » cell naming the president is refused for what it is rather than reported unknown.
    Ids only: the resolved positions are loaded once, with the others (positions.load_by_ids)."""
    if not names:
        return {}
    by_name: dict[str, list[uuid.UUID]] = {}
    for position_id, name in db.execute(
        select(Position.id, Position.name).where(Position.name.in_(names))
    ):
        by_name.setdefault(name, []).append(position_id)
    return by_name


def _check_update_authority(db: Session, *, actor: Member, row: _PlanRow) -> None:
    """The guards ``update_member`` applies to the actor, run on the row before the commit does.

    Without them a file touching a protected member, or writing a more privileged member's
    HubSpot id, would pass the preview and fail the whole commit on one 403 naming no line —
    the opposite of what the plan is for. Same functions as the commit, so the same verdict.
    """
    member = row.existing
    assert member is not None  # noqa: S101 — only called on matched rows
    try:
        rbac.require_authority_over_member(db, actor, member, action="member.updated")
    except AppError:
        row.errors.append(
            f"« {member.email} » détient des droits protégés (super-administrateur ou autorité "
            "critique) : seule l'autorité d'administration système peut modifier sa fiche. "
            "Ignorez la ligne."
        )
        return
    if "hubspot_id" in row.changes:
        try:
            members_service.require_hubspot_id_authority(
                db, actor=actor, member=member, new_hubspot_id=row.changes["hubspot_id"]
            )
        except AppError as exc:
            row.field_errors["hubspot_id"] = exc.message


def _check_superadmin_remains(db: Session, rows: list[_PlanRow]) -> None:
    """The rows disabling members, taken together — the commit applies them in one
    transaction — must leave an active superadministrateur (rbac §Invariant 4). Without this,
    a file disabling the last one passed the preview, then ``update_member`` failed the whole
    commit on a 403 naming no line. Same function as the commit, so the same verdict and
    message; said on the rows that disable an active superadministrateur.

    A superadministrateur the same file reactivates counts as active: the commit applies
    the deactivations last (:func:`_commit_order`), so ``update_member`` sees them back."""
    disabling = {
        row.existing.id: row
        for row in rows
        if row.existing is not None and row.changes.get("status") == "disabled"
    }
    if not disabling:
        return
    reactivating = [
        row.existing.id
        for row in rows
        if row.existing is not None
        and row.existing.status == "disabled"
        and row.changes.get("status") not in (None, "disabled")
    ]
    # Read-only preview: no lock (the commit's ``update_member`` takes it before writing).
    for member_id in rbac.superadmins_none_would_remain(
        db, disabling, also=reactivating, lock=False
    ):
        disabling[member_id].field_errors["status"] = rbac.LAST_SUPERADMIN_MESSAGE


def _commit_order(rows: list[_PlanRow]) -> list[_PlanRow]:
    """The file's order, applied deactivations last: a superadministrateur the file
    reactivates must be back before ``update_member`` checks that another one may go
    (Invariant 4). Skipped and unchanged rows keep their place, the report lists them in
    the file's order."""
    return sorted(
        rows, key=lambda row: row.action == "update" and row.changes.get("status") == "disabled"
    )


def _check_officer_seats(db: Session, rows: list[_PlanRow], mandate_year: str) -> None:
    """One holder per year for each officer seat (président, trésorier, secrétaire général).

    ``create_mandate`` refuses a second holder, but at commit time — rolling the whole import
    back on one line. So the plan checks it on the rows that would create such a mandate, both
    against the seat's current holder and between the file's own lines (two « Président » in
    one file: neither is kept, the admin chooses). Not part of :func:`_position_error`: the
    verdict depends on the other lines, which its per-position memo cannot see.
    """
    claims: dict[str, list[_PlanRow]] = {}
    for row in rows:
        position = row.position
        if (
            row.mandate_action == "create"
            and position is not None
            and mandates_service.is_officer_category(position.category)
        ):
            claims.setdefault(position.category, []).append(row)
    if not claims:
        return
    _year, holders = mandates_service.get_current_officers(db)
    for category, claimants in claims.items():
        label = MANDATE_TYPE_LABELS.get(category, category).lower()
        holder = holders.get(category)
        if holder is not None:
            message = (
                f"{holder[0].display_label} est déjà {label} pour l'année de mandat "
                f"{mandate_year} : un seul titulaire par an. Changez-le depuis la page Mandats "
                "ou la passation, ou choisissez « — »."
            )
        elif len(claimants) > 1:
            message = (
                f"{len(claimants)} lignes du fichier attribuent le poste de {label} : un seul "
                "titulaire par an. N'en gardez qu'une (« — » sur les autres)."
            )
        else:
            continue
        for row in claimants:
            row.position_error = message
            row.mandate_action = None


def _position_error(
    db: Session,
    *,
    actor: Member,
    row: _PlanRow,
    mandate_year: str,
) -> str | None:
    """Why the row's chosen position cannot be handed out — ``None`` when it can.

    The same rules ``create_mandate`` enforces at commit time, collected rather than raised so
    the table shows them: a commit that fails on them would roll the whole import back with a
    single message naming nobody.
    """
    position = row.position
    if row.position_id is None and row.position_name is not None:
        if row.position_name_matches > 1:
            return (
                f"Plusieurs postes s'appellent « {row.position_name} » : choisissez le bon dans "
                "le menu."
            )
        return (
            f"« {row.position_name} » ne correspond à aucun poste : la colonne « Poste » doit "
            "porter le nom exact d'un poste (page Pôles et postes). Choisissez-le dans le menu "
            "ou « — »."
        )
    if position is None:
        return "Poste inconnu : il a peut-être été supprimé. Choisissez-en un autre ou « — »."
    mandate = row.current_mandate
    if mandate is not None and mandate.position_id != position.id:
        # Le conflit est énoncé par `mandates`, qui le lèvera au commit : une seule rédaction
        # de la règle, suivie de la seule chose que l'import ajoute — comment s'en sortir.
        conflict = mandates_service.member_year_conflict_error(mandate, mandate_year)
        return f"{conflict.message} Choisissez « — » pour ne rien modifier."
    if mandate is not None:
        return None  # already holds it: nothing will be written, nothing to guard
    # A member the import creates is somebody else by construction: ``None`` never equals the
    # actor, so the guard applies its « nobody hands out what they do not hold » branch.
    target_id: Any = row.existing.id if row.existing is not None else None
    try:
        mandates_service.guard_position_holding(
            db,
            actor_member_id=actor.id,
            member_id=target_id,
            position=position,
            granting=True,
        )
    except AppError as exc:
        return exc.message
    return None


def _build_plan(db: Session, payload: Any, *, actor: Member) -> _Plan:
    """Resolve an import request against the live database.

    Every row is re-validated and re-matched against today's members, so a preparation
    made days ago cannot commit on stale assumptions. All problems are collected (never
    raised) so the table can show every error at once.
    """
    errors: list[str] = []
    rows_in = list(payload.rows)
    # The live reader, not the cached one: the commit must land on the year an admin just set.
    mandate_year = mandates_service.current_mandate_year(db)

    if len(rows_in) > MAX_IMPORT_ROWS:
        errors.append(
            f"{len(rows_in)} lignes : l'import est limité à {MAX_IMPORT_ROWS} membres à la fois. "
            "Découpez le fichier."
        )
        return _Plan([], errors, mandate_year)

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
                position_id=row_in.position_id,
                # An id, when there is one, is what the admin chose in the menu: it wins.
                position_name=None if row_in.position_id else _clean(row_in.position_name),
            )
        )

    considered = [row for row in plan_rows if row.mode != "skip"]

    # Duplicates inside the file.
    seen = Counter(email for row in considered if (email := _row_email(row)))
    for row in considered:
        if seen[_row_email(row)] > 1:
            row.is_duplicate = True
            row.errors.append(
                "Cette adresse e-mail apparaît sur plusieurs lignes du fichier : ne gardez "
                "qu'une seule ligne (supprimez ou ignorez les autres)."
            )

    # Matching members already in base. The e-mail alone decides create vs update. Looked up for
    # every row, skipped ones included, so the table keeps naming the member an ignored line
    # would have updated.
    existing = _existing_by_email(db, [email for row in plan_rows if (email := _row_email(row))])
    for row in plan_rows:
        member = existing.get(_row_email(row))
        row.existing = member
        if member is None:
            continue  # nobody carries this e-mail: the row creates a member

        # What the file would change on that member — the single definition of it (the commit
        # hands exactly this to update_member, the preview shows exactly this via
        # field_conflicts). An empty cell means "not provided", never "erase". Computed for
        # every matched row, ignored ones included, so the table shows what a left-out line
        # would have changed.
        row.changes = {
            key: value
            for key, value in row.values.items()
            if key != "email" and value is not None and value != _member_value(member, key)
        }

    # What the matched members hold this year — for every matched row, ignored ones included, so
    # the table can say « actuellement : … » whatever the admin chooses.
    current = directory_service.mandates_by_member(
        db, [row.existing.id for row in plan_rows if row.existing is not None], mandate_year
    )
    # A « Poste » cell is resolved by the position's exact name, and only an unambiguous one: the
    # file names a function, it must designate exactly one position.
    by_name = _position_ids_by_name(
        db, {row.position_name for row in plan_rows if row.position_name}
    )
    for row in plan_rows:
        if row.position_name is not None:
            matches = by_name.get(row.position_name, [])
            row.position_name_matches = len(matches)
            if len(matches) == 1:
                row.position_id = matches[0]
    positions = positions_service.load_by_ids(
        db, (row.position_id for row in plan_rows if row.position_id)
    )
    for row in plan_rows:
        if row.existing is not None:
            row.current_mandate = current.get(row.existing.id)
        if row.position_id is not None:
            row.position = positions.get(row.position_id)

    for row in considered:
        # The one match the import cannot honour: a functional account is a role mailbox, and
        # this utility only ever deals with persons. Refuse the line rather than convert it.
        if row.existing is not None and row.existing.is_functional:
            row.errors.append(
                f"« {row.existing.email} » est un compte fonctionnel : l'import de membres ne "
                "peut pas le modifier. Ignorez la ligne, ou corrigez l'adresse."
            )
        elif row.existing is not None and row.changes:
            _check_update_authority(db, actor=actor, row=row)
    _check_superadmin_remains(db, considered)

    with_position = [
        row for row in considered if row.position_id is not None or row.position_name is not None
    ]
    if with_position and not rbac.has_permission(db, actor.id, POSITION_PERMISSION):
        # One global error rather than one per row: it is the admin, not the lines, that lacks
        # something. Choosing « — » everywhere lifts it.
        errors.append(
            f"Attribuer un poste nécessite la permission {POSITION_PERMISSION} : remettez les "
            "postes sur « — », ou demandez à un administrateur qui la détient."
        )
    else:
        # Le verdict ne dépend que du poste choisi et de l'état du mandat courant, jamais du
        # reste de la ligne : sans ce mémo, les trois lectures RBAC de l'acteur étaient
        # refaites pour chacune des lignes (1 500 requêtes identiques pour 500 lignes).
        verdicts: dict[tuple[uuid.UUID, uuid.UUID | None, bool], str | None] = {}
        for row in with_position:
            # A functional account already carries its blocking error: no second one.
            if row.existing is not None and row.existing.is_functional:
                continue
            if row.position_id is None:
                # Nom non résolu : le message cite ce que la ligne a écrit, il ne se partage
                # donc pas — et cette branche ne lit rien en base.
                message = _position_error(db, actor=actor, row=row, mandate_year=mandate_year)
            else:
                # La cible compte dans la clé : l'anti-escalade ne dit pas la même chose quand
                # l'acteur s'attribue le poste à lui-même.
                key = (
                    row.position_id,
                    row.current_mandate.id if row.current_mandate is not None else None,
                    row.existing is not None and row.existing.id == actor.id,
                )
                if key not in verdicts:
                    verdicts[key] = _position_error(
                        db, actor=actor, row=row, mandate_year=mandate_year
                    )
                message = verdicts[key]
            if message is not None:
                row.position_error = message
            elif row.is_valid:
                # Another position this year is a blocking error (above): only the same is left.
                row.mandate_action = "unchanged" if row.current_mandate is not None else "create"
        _check_officer_seats(db, plan_rows, mandate_year)

    if not considered:
        errors.append(
            "Aucune ligne à importer : toutes les lignes sont ignorées ou le fichier est vide."
        )

    return _Plan(plan_rows, errors, mandate_year)


def preview(db: Session, payload: Any, *, actor: Member) -> _Plan:
    return _build_plan(db, payload, actor=actor)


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
            "expected_mandate": row_in.expected_mandate_action,
            "actual_mandate": row.mandate_action,
        }
        for row, row_in in zip(plan.rows, payload.rows, strict=True)
        if (row_in.expected_action, row_in.expected_mandate_action)
        != (row.action, row.mandate_action)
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
    plan = _build_plan(db, payload, actor=actor)
    if not plan.can_commit:
        details = plan.errors + [
            err
            for row in plan.rows
            for err in [
                *row.errors,
                *row.field_errors.values(),
                *filter(None, [row.position_error]),
            ]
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

    created = updated = unchanged = mandates_created = 0
    skipped_rows: list[dict[str, str | None]] = []
    # The members this batch actually wrote. Each one also gets its own ``member.created`` /
    # ``member.updated`` entry (the services record those), but nothing would tie them back to
    # the import: answering « qu'a changé cet import ? » would mean correlating on timestamp
    # and actor. The commit entry therefore names them.
    touched: list[dict[str, str]] = []

    # Invariant-4 lock before the first write, when the file disables anyone: each
    # ``update_member`` takes it, but only after the earlier rows' writes — an order that could
    # deadlock with a request holding it and writing one of those members.
    if any(row.action == "update" and row.changes.get("status") == "disabled" for row in plan.rows):
        rbac.lock_superadmin_invariant(db)
    for row in _commit_order(plan.rows):
        if row.action == "skip":
            skipped_rows.append(
                {
                    "email": row.values.get("email"),
                    "reason": "excluded_by_admin",
                }
            )
            continue
        if row.action == "unchanged":
            unchanged += 1
            skipped_rows.append(
                {
                    "email": row.values.get("email"),
                    "reason": "already_up_to_date",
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
            entry = {"action": "created", "id": str(member.id), "email": member.email}
        elif row.action == "update":
            # ``row.existing`` was read from this very session by ``_build_plan``: it is the
            # live instance, no need to fetch it again.
            member = row.existing
            assert member is not None  # noqa: S101 — an "update" action implies a match
            # A row may update nothing but the mandate: no empty member update then.
            if row.changes:
                members_service.update_member(
                    db,
                    member=member,
                    data=MemberUpdate(**row.changes),  # type: ignore[arg-type]
                    actor=actor,
                    request=request,
                    # A file states everyone's status, the admin's own included: allowed here,
                    # unlike from the record (and like the handover's scheduled statuses).
                    allow_self_disable=True,
                )
            updated += 1
            entry = {
                "action": "updated",
                "id": str(member.id),
                "email": member.email,
                # The fields this import actually rewrote on an existing member — the one
                # thing the per-member entry cannot say was *the file's* doing.
                "fields": ", ".join(sorted(row.changes)),
            }
        else:
            continue

        if row.mandate_action == "create":
            assert row.position is not None  # noqa: S101 — implied by mandate_action
            # Same path as the Mandats page: same guards, same « mandate.created » entry.
            mandates_service.create_mandate(
                db,
                actor_member_id=actor.id,
                member_id=member.id,
                position_id=row.position.id,
                mandate_year=plan.mandate_year,
                request=request,
            )
            mandates_created += 1
            entry["position"] = row.position.name
        touched.append(entry)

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
        "mandates_created": mandates_created,
        "skipped_rows": skipped_rows,
        # The file may disable the admin's own account (allowed here), which revokes their
        # session: the page logs them out at once and says why, rather than letting the next
        # request's 401 open « Session expirée ». ``actor`` is the live instance
        # ``update_member`` just changed.
        "self_disabled": actor.status == "disabled",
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
            "mandates_created": mandates_created,
            "mandate_year": plan.mandate_year,
            "file_name": file_name,
            "members": touched,
        },
        request=request,
    )
    return summary
