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

from pydantic import BaseModel, ConfigDict, Field

# What the admin decided for one row of the file.
#   create — add a new member (the default)
#   update — the row matches an existing member: apply the file's values to it (opt-in,
#            never automatic: an existing member is never silently overwritten)
#   skip   — leave the row out of the import entirely
MemberImportMode = Literal["create", "update", "skip"]

# What the commit will actually do with the row.
#   unchanged — an update whose values all already match the existing member
#   none      — the row carries a blocking error and would not be written
MemberImportAction = Literal["create", "update", "unchanged", "skip", "none"]


# --- Schema (field spec driving the CSV mapping + the client-side validation) ---------


class MemberImportFieldSpec(BaseModel):
    """One ETIC Members field an imported row may fill."""

    key: str
    label: str
    required: bool
    # Drives the client-side input + instant validation; the server stays authoritative.
    kind: Literal["email", "text", "phone", "date", "enum"]
    max_length: int | None = None
    options: list[str] | None = None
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
    max_rows: int
    sample_headers: list[str]
    sample_rows: list[list[str]]
    etic_sample_headers: list[str]
    etic_sample_rows: list[list[str]]


# --- Draft (single shared row) --------------------------------------------------------


class MemberImportDraftOut(BaseModel):
    file_name: str | None = None
    payload: dict[str, Any]
    completed_at: datetime | None = None
    updated_at: datetime
    updated_by: uuid.UUID | None = None


class MemberImportDraftResponse(BaseModel):
    draft: MemberImportDraftOut | None = None


class MemberImportDraftPut(BaseModel):
    file_name: str | None = Field(None, max_length=255)
    payload: dict[str, Any]


# --- Plan (validation preview + commit) -----------------------------------------------


class MemberImportRowIn(BaseModel):
    """One row of the table, as edited by the admin. ``values`` are keyed by ETIC field
    name (the CSV -> field mapping happens client-side); unknown keys are ignored."""

    model_config = ConfigDict(extra="forbid")

    # Client-side row id, echoed back so the UI can attach errors to the right line.
    key: str = Field(..., max_length=64)
    mode: MemberImportMode = "create"
    values: dict[str, str | None] = Field(default_factory=dict)


class MemberImportPlanRequest(BaseModel):
    # Hard cap on one import; the UI refuses a bigger file up front with a clearer message.
    rows: list[MemberImportRowIn] = Field(default_factory=list, max_length=1000)


class ExistingMemberBrief(BaseModel):
    """The member a row collides with, so the UI can show *who* it is before deciding."""

    id: uuid.UUID
    label: str
    email: str
    status: str
    account_type: str


class FieldConflict(BaseModel):
    """One field whose imported value differs from the existing member's."""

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
    # Blocking, whole-row: duplicate in the file, conflict with an existing member…
    errors: list[str]
    existing: ExistingMemberBrief | None = None
    conflicts: list[FieldConflict] = []


class MemberImportCounts(BaseModel):
    total: int
    to_create: int
    to_update: int
    # Rows matching an existing member whose values are already identical: nothing to write.
    unchanged: int
    skipped: int
    invalid: int
    # Rows matching a member already in base (whatever the chosen mode).
    conflicts: int
    # Rows whose e-mail appears more than once in the file.
    duplicates: int


class MemberImportPreviewResponse(BaseModel):
    rows: list[MemberImportRowOut]
    counts: MemberImportCounts
    errors: list[str]
    can_commit: bool
    # ETIC fields the import will actually fill (at least one row carries a value).
    filled_fields: list[str]


class SkippedRowOut(BaseModel):
    email: str | None = None
    reason: str


class MemberImportCommitResponse(BaseModel):
    created: int
    updated: int
    unchanged: int
    skipped: int
    # The lines left out, for the final report ("les lignes qui n'ont pas été importées").
    skipped_rows: list[SkippedRowOut]
