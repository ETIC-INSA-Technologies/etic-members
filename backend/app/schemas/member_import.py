"""Schemas of the CSV member-import utility (``/members/import/*``).

The same row payload (:class:`MemberImportPlanRequest`) feeds the validation preview and
the commit: what the admin confirmed is exactly what gets executed. The draft payload, by
contrast, is an opaque dict — a draft may be arbitrarily incomplete and is only strictly
validated when previewed or committed.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

# The only decision left to the admin on a row: import it, or leave it out.
#   import — take the row into the import (the default)
#   skip   — leave the row out entirely
# Whether importing it *creates* or *updates* is not a choice: it follows from the e-mail,
# the member's unique identifier (see :data:`MemberImportAction`).
MemberImportMode = Literal["import", "skip"]

# What the commit will actually do with the row — derived, never chosen:
#   create    — no member carries this e-mail yet
#   update    — a member does: the row fills in what the file brings
#   unchanged — a member does, and already holds every value the file brings
#   none      — the row carries a blocking error and would not be written
MemberImportAction = Literal["create", "update", "unchanged", "skip", "none"]

# What the commit does about a row's position (see ``MemberImportRowOut.mandate_action``).
MemberImportMandateAction = Literal["create", "unchanged"]


class MemberImportFieldSpec(BaseModel):
    """One ETIC Members field an imported row may fill."""

    key: str
    label: str
    required: bool
    # Drives the client-side input + instant validation; the server stays authoritative.
    kind: Literal["email", "text", "phone", "date", "enum"]
    max_length: int | None = None
    options: list[str] | None = None
    # For an ``enum``: what a human may write in the cell, lower-cased, mapped to the option it
    # means (« mme » -> « female »). Served rather than kept server-side because the CSV is read
    # in the browser: without it the table would keep the file's own wording, which no option of
    # the cell's `<select>` matches — so the cell would look *empty* while carrying a value, and
    # be flagged invalid even though the server accepts it. The client canonicalises on read; the
    # server re-validates through the same table (``schemas.member.GENDER_ALIASES``).
    option_aliases: dict[str, str] | None = None
    help: str | None = None
    # CSV column headers auto-mapped to this field, in priority order: the first header
    # present in the file with a non-empty cell wins (ex. Mobile Phone before Work Phone).
    csv_headers: list[str]


class MemberImportSchemaResponse(BaseModel):
    """The two downloadable samples are deliberately different files.

    ``sample_*`` is the Google bulk-upload template verbatim, so the very same file creates
    the Google accounts *and* imports into ETIC Members — at the price of the fields Google
    has no column for. ``etic_sample_*`` covers every importable field, with explicit
    headers, but is for ETIC Members only.
    """

    fields: list[MemberImportFieldSpec]
    # The « Poste » column: not a member field (it fills the row's position, which creates a
    # mandate), but mapped from the CSV like one. Its cell must carry a position's exact name.
    position_column: MemberImportFieldSpec
    max_rows: int
    sample_headers: list[str]
    sample_rows: list[list[str]]
    etic_sample_headers: list[str]
    etic_sample_rows: list[list[str]]


class MemberImportDraftOut(BaseModel):
    file_name: str | None = None
    # Emptied once the import is committed: it holds a copy of the recruits' personal data,
    # which has no reason to outlive the members it created (services/drafts.mark_completed).
    payload: dict[str, Any]
    completed_at: datetime | None = None
    updated_at: datetime
    updated_by: uuid.UUID | None = None
    # The draft is shared by every admin: resuming one means resuming *somebody's* work, so
    # the utility names them rather than showing a bare timestamp.
    updated_by_label: str | None = None
    # The version the next save must carry (optimistic lock, services/drafts.save_single).
    version: int


class MemberImportDraftResponse(BaseModel):
    draft: MemberImportDraftOut | None = None


# Nothing an import request can carry may exceed this. It sits above ``MAX_IMPORT_ROWS`` (the
# functional limit, which answers with a sentence telling the admin to split the file) because
# the two say different things: this one is the structural bound past which a body is not a
# plausible import at all, and it is what keeps an arbitrarily large payload from reaching the
# database — the draft is stored as opaque JSON, so without it the only ceiling would be the
# global request-size limit.
HARD_ROW_CAP = 1000


class MemberImportDraftPut(BaseModel):
    file_name: str | None = Field(None, max_length=255)
    # The version the client read (0 when it found no draft): the save is refused if the
    # stored draft has moved on since — the autosave of a second admin would otherwise
    # overwrite the first one's work, silently, every second.
    version: int = Field(..., ge=0)
    payload: dict[str, Any]

    @field_validator("payload")
    @classmethod
    def _payload_stays_a_plausible_import(cls, value: dict[str, Any]) -> dict[str, Any]:
        """The payload is deliberately opaque UI state — but « opaque » is not « unbounded »:
        it is persisted verbatim, so its one row count still has to be a sane one."""
        rows = value.get("rows")
        if isinstance(rows, list) and len(rows) > HARD_ROW_CAP:
            raise ValueError(f"Brouillon trop volumineux : maximum {HARD_ROW_CAP} lignes.")
        return value


class MemberImportRowIn(BaseModel):
    """One row of the table, as edited by the admin. ``values`` are keyed by ETIC field
    name (the CSV -> field mapping happens client-side); unknown keys are ignored."""

    model_config = ConfigDict(extra="forbid")

    # Client-side row id, echoed back so the UI can attach errors to the right line.
    key: str = Field(..., max_length=64)
    mode: MemberImportMode = "import"
    values: dict[str, str | None] = Field(default_factory=dict)
    # The position (« poste d'affectation ») the member takes on the current mandate year —
    # chosen in the table's menu, or resolved from the file's « Poste » cell. ``None`` (and no
    # ``position_name``) is the neutral choice: no mandate is created or touched. Not a
    # ``values`` entry: those are member columns (FIELD_SPECS).
    position_id: uuid.UUID | None = None
    # The « Poste » cell of the file, when the browser could not turn it into a position id
    # (no position by that exact name among those it may offer, or the list not loadable). The
    # server resolves it — exact name — or reports why not. Ignored when ``position_id`` is set.
    # The bound is structural only, well above ``positions.name`` (255): a longer cell is a
    # real error of *that* line (« ne correspond à aucun poste »), not a malformed request that
    # would leave the whole table without a verdict.
    position_name: str | None = Field(None, max_length=2000)


class MemberImportPlanRequest(BaseModel):
    # Hard cap on one import; the UI refuses a bigger file up front with a clearer message.
    rows: list[MemberImportRowIn] = Field(default_factory=list, max_length=HARD_ROW_CAP)
    # The file the rows came from, echoed back at commit time so the audit entry names what
    # was actually imported rather than whatever the stored draft last happened to hold.
    file_name: str | None = Field(None, max_length=255)


class MemberImportCommitRowIn(MemberImportRowIn):
    """A row as *confirmed* by the admin: it also carries the action they were shown.

    The commit re-derives the plan from the live database (a member created between the
    validation and the commit must not become a duplicate). Re-deriving it silently, though,
    means the admin can confirm « 12 créations » and get « 11 créations + 1 fiche modifiée » —
    an update rewrites every field the file carries. So the row carries back what ``/validate``
    announced, and a divergence stops the commit (``plan_changed``) instead of executing a plan
    nobody confirmed.
    """

    expected_action: MemberImportAction
    # Likewise for the mandate: a mandate deleted in the meantime would otherwise turn a confirmed
    # « déjà à ce poste » into a mandate creation nobody was shown.
    expected_mandate_action: MemberImportMandateAction | None = None


class MemberImportCommitRequest(MemberImportPlanRequest):
    rows: list[MemberImportCommitRowIn] = Field(default_factory=list, max_length=HARD_ROW_CAP)


class ExistingMemberBrief(BaseModel):
    """The member a row matches, so the UI can show *who* is about to be updated."""

    id: uuid.UUID
    label: str
    email: str
    status: str
    account_type: str


class FieldConflict(BaseModel):
    """One field whose imported value differs from the existing member's: exactly what the
    update would change on them, shown before the commit."""

    field: str
    current: str | None
    incoming: str | None


class MemberImportRowOut(BaseModel):
    key: str
    mode: MemberImportMode
    action: MemberImportAction
    # Values after server-side normalisation (phone in E.164, date in ISO): what would be
    # written. The UI shows these back so a corrected value is visible before the commit.
    values: dict[str, str | None]
    # Blocking, per-field: "obligatoire", "format invalide", "trop long"…
    field_errors: dict[str, str]
    # Blocking, whole-row: duplicate inside the file, functional account…
    errors: list[str]
    existing: ExistingMemberBrief | None = None
    conflicts: list[FieldConflict] = []
    # L'identifiant du poste retenu — y compris quand la ligne portait un *nom* que le serveur
    # a résolu : le commit renvoie cet id, pour confirmer un poste et non un nom à rechercher
    # une seconde fois (voir `expected_action`).
    position_id: uuid.UUID | None = None
    # Name of the chosen position (``None`` when none is chosen, or when it no longer exists).
    position: str | None = None
    # Name of the position the matched member already holds on the current mandate year.
    current_position: str | None = None
    # Why the chosen position cannot be handed out — ``None`` when it can. Hors ``field_errors``,
    # qui ne porte que des colonnes de fiche (``FIELD_SPECS``).
    position_error: str | None = None
    # What the commit does about the chosen position:
    #   create    — a mandate is created on the current mandate year
    #   unchanged — the member already holds that very position this year
    # ``None`` when no position is chosen, or when the row would not be written.
    mandate_action: MemberImportMandateAction | None = None


class MemberImportCounts(BaseModel):
    total: int
    to_create: int
    to_update: int
    # Rows matching an existing member whose values are already identical: nothing to write.
    unchanged: int
    skipped: int
    invalid: int
    # Rows whose e-mail appears more than once in the file.
    duplicates: int
    # Mandates the commit will create (rows carrying a position their member does not hold yet).
    mandates_to_create: int


class MemberImportPreviewResponse(BaseModel):
    rows: list[MemberImportRowOut]
    counts: MemberImportCounts
    errors: list[str]
    can_commit: bool
    # ETIC fields the import will actually fill (at least one row carries a value).
    filled_fields: list[str]
    # The mandate year the chosen positions are taken on (the current one).
    mandate_year: str


#: Why a row was left out. A *code*, not a sentence: the final report groups the rows by reason
#: and names each group once, so the wording belongs to the UI (which owns every other label) —
#: repeating a full sentence on every line was unreadable past a handful of rows.
SkippedReason = Literal["excluded_by_admin", "already_up_to_date"]


class SkippedRowOut(BaseModel):
    email: str | None = None
    reason: SkippedReason


class MemberImportCommitResponse(BaseModel):
    created: int
    updated: int
    unchanged: int
    skipped: int
    mandates_created: int
    # The lines left out, for the final report ("les lignes qui n'ont pas été importées").
    skipped_rows: list[SkippedRowOut]
    # The import disabled the admin's own account: the page logs them out.
    self_disabled: bool
