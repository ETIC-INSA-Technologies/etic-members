"""``members`` table (cahier §8.2)."""

from __future__ import annotations

import uuid
from datetime import date, datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Index,
    Integer,
    String,
    Text,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, uuid_pk

# Controlled status values (ARCHITECTURE.md §7, cahier §8.2).
MEMBER_STATUSES = ("active", "alumni", "disabled")

# Kind of account: a real person vs a functional/role account (ex. responsable.dsi@…).
# A functional account keeps its RBAC groups/permissions but has no mandate and no
# membership form (bulletin d'adhésion).
MEMBER_ACCOUNT_TYPES = ("person", "functional")

# Civility of a person. Stored as a technical code (like ``status`` / ``account_type``) and
# displayed as "M" / "Mme" by the frontend (``GENDER_LABELS``).
#
# Nullable, and deliberately so — like ``birth_date``. A member is very often created before
# anybody knows their civility: a Google Workspace CSV has no such column, SSO auto-enrolment
# has nothing but a verified e-mail, and a recruitment file rarely carries it. Making the column
# mandatory would forbid those, so the obligation lives where it can actually be met: the
# **profile-completion prompt**, which asks the member for it at their first login and keeps
# asking until it is filled (``admin-frontend/src/utils/profileCompletion.ts``). Neither the
# creation form nor the CSV import demands it — a member without a civility is a normal,
# incomplete member, not an invalid one.
#
# What a member genuinely cannot exist without is ``NON_CLEARABLE_FIELDS``
# (``services/members.py``): e-mail, status, account type. That list — restricted to the columns
# a CSV can carry — is what the import marks as required, and a test holds the two together:
# ``test_the_import_requires_exactly_what_a_member_cannot_live_without`` (tests/test_member_import).
MEMBER_GENDERS = ("male", "female")

# Appearance of the admin UI chosen by the member. ``system`` follows the OS / browser setting
# (``prefers-color-scheme``); ``light`` and ``dark`` force a theme. Stored on the account — not
# only in the browser — so the choice follows the member from one device to another.
MEMBER_THEMES = ("system", "light", "dark")


class Member(Base, TimestampMixin):
    __tablename__ = "members"
    __table_args__ = (
        # ``hubspot_id`` is an identity-matching key (the HubSpot USER id a satellite resolves
        # a CRM user to a member with), not a profile field: two members carrying the same
        # value would make the match ambiguous. Partial: NULL is the common case.
        Index(
            "uq_members_hubspot_id",
            "hubspot_id",
            unique=True,
            postgresql_where=text("hubspot_id IS NOT NULL"),
            sqlite_where=text("hubspot_id IS NOT NULL"),
        ),
        CheckConstraint(
            "status IN ('active', 'alumni', 'disabled')",
            name="ck_members_status",
        ),
        CheckConstraint(
            "account_type IN ('person', 'functional')",
            name="ck_members_account_type",
        ),
        CheckConstraint(
            "gender IS NULL OR gender IN ('male', 'female')",
            name="ck_members_gender",
        ),
        CheckConstraint(
            "theme IN ('system', 'light', 'dark')",
            name="ck_members_theme",
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    google_sub: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, index=True)
    email: Mapped[str] = mapped_column(String(320), unique=True, nullable=False, index=True)
    email_verified: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Person-only identity fields (NULL on a functional account).
    gender: Mapped[str | None] = mapped_column(String(10))
    first_name: Mapped[str | None] = mapped_column(String(255))
    last_name: Mapped[str | None] = mapped_column(String(255))
    phone: Mapped[str | None] = mapped_column(String(30))
    birth_date: Mapped[date | None] = mapped_column(Date)
    # Functional-only field: label of the position (ex. "Responsable DSI"); NULL on a person.
    role: Mapped[str | None] = mapped_column(String(255))
    profile_picture_url: Mapped[str | None] = mapped_column(Text)
    membership_form_url: Mapped[str | None] = mapped_column(Text)
    # Free-form note, common to both account types (person and functional) — not listed in
    # PERSON_ONLY_FIELDS/FUNCTIONAL_ONLY_FIELDS below, so a type conversion never clears it.
    # TEXT, not a bounded VARCHAR: the length cap is a business rule carried by the Pydantic
    # schemas (settings.NOTES_MAX_LENGTH), so tuning it never needs a migration.
    notes: Mapped[str | None] = mapped_column(Text)
    # External service identifiers (technical). ``hubspot_id`` is the HubSpot USER id (the
    # CRM seat of the person — numeric, never a contact id): satellites match the connected
    # HubSpot user to a member with it (directory ``?hubspot_id=``), and a satellite may
    # write it once on the member's behalf (``PATCH /api/ext/v1/me``). Unique when set.
    hubspot_id: Mapped[str | None] = mapped_column(String(64))
    slack_id: Mapped[str | None] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(20), default="active", nullable=False, index=True)
    account_type: Mapped[str] = mapped_column(
        String(20), default="person", nullable=False, index=True
    )
    disabled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Génération de session. Reprise dans le jeton de session (claim ``tv``) et comparée à
    # chaque requête : l'incrémenter invalide instantanément TOUS les jetons de ce membre
    # (déconnexion, désactivation, suppression, jeton volé) sans toucher à ceux des autres.
    # C'est le seul état serveur d'une session par ailleurs stateless — voir auth/session.py.
    token_version: Mapped[int] = mapped_column(
        Integer, default=1, server_default="1", nullable=False
    )
    # Interface preference (MEMBER_THEMES), not profile data, shared by the whole suite:
    # written by the member only, without any permission, never audited
    # (services.members.update_preferences).
    theme: Mapped[str] = mapped_column(
        String(10), default="system", server_default="system", nullable=False
    )
    # Last time this account authenticated (admin view or satellite app); NULL if never.
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)

    group_links: Mapped[list[MemberGroup]] = relationship(  # noqa: F821
        back_populates="member",
        foreign_keys="MemberGroup.member_id",
        cascade="all, delete-orphan",
        # Deleting a member: the base removes the rows (``ON DELETE CASCADE``), no need to
        # load the collection first.
        passive_deletes=True,
    )
    groups: Mapped[list[Group]] = relationship(  # noqa: F821
        secondary="member_groups",
        primaryjoin="Member.id == MemberGroup.member_id",
        secondaryjoin="Group.id == MemberGroup.group_id",
        viewonly=True,
    )
    mandates: Mapped[list[Mandate]] = relationship(  # noqa: F821
        back_populates="member", cascade="all, delete-orphan", passive_deletes=True
    )

    @property
    def is_disabled(self) -> bool:
        return self.status == "disabled"

    @property
    def is_functional(self) -> bool:
        return self.account_type == "functional"

    @property
    def display_label(self) -> str:
        """Human label: "Prénom Nom" for a person, the role for a functional account
        (which has no name), falling back to the email when nothing else is set. Mirrored
        client-side by ``memberDisplayName`` (admin-frontend/src/utils/memberName.ts)."""
        if self.is_functional:
            return self.role or self.email
        full_name = f"{self.first_name or ''} {self.last_name or ''}".strip()
        return full_name or self.email

    # Fields that belong to exactly one account type; the other type keeps them NULL.
    PERSON_ONLY_FIELDS = (
        "gender",
        "first_name",
        "last_name",
        "phone",
        "birth_date",
        "hubspot_id",
        "slack_id",
    )
    FUNCTIONAL_ONLY_FIELDS = ("role",)

    def foreign_type_fields(self) -> tuple[str, ...]:
        """Names of the profile fields that must stay NULL for this account type."""
        return self.FUNCTIONAL_ONLY_FIELDS if not self.is_functional else self.PERSON_ONLY_FIELDS
