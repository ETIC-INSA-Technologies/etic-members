"""Table backing the « Sauvegarder maintenant » button of the "Gestion serveur" page.

The dumps and the media archives are not taken by the API: they are taken by the
``backup`` container (``app.maintenance.backup``), which alone holds the PostgreSQL client
and the encryption key, and ships them to the S3 bucket. So the API cannot run a backup
itself — it queues a row here, and the backup service, which already polls the database
while waiting for its next CRON tick (``app.maintenance.schedule``), picks it up on its
next poll, runs its normal cycle and writes the outcome back.

One row = one forced run. Rows requested but never claimed (backup service down) are
swept to ``failed`` after ``_STALE_AFTER`` by ``services/backup_runs.py``, so a dead
service cannot leave the button disabled forever.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, String, Text, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, uuid_pk


class BackupRun(Base, TimestampMixin):
    __tablename__ = "backup_runs"

    id: Mapped[uuid.UUID] = uuid_pk()
    # "database" (pg_dump par base) or "media" (archive) — see services/backup_runs.TARGETS.
    target: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    # Pour un run "database" : la base de l'instance ETIC Data concernée ("eticmembers",
    # "eticdocs"), ou "globals" pour le dump des rôles/GRANTs (pg_dumpall --globals-only,
    # une fois par exécution). NULL = run agrégé (une exécution forcée couvrant toutes les
    # bases), run "media", ou ligne antérieure à la bascule sur ETIC Data non backfillée.
    # L'historique de l'ancienne base locale est backfillé avec 'etic' (migration 0028).
    database_name: Mapped[str | None] = mapped_column(String(64), index=True)
    # Taille de l'artefact produit (octets), renseignée par le service backup sur succès.
    size_bytes: Mapped[int | None] = mapped_column(BigInteger)
    # pending -> running -> success | failed. ``created_at`` is the moment it was asked for.
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    requested_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("members.id", ondelete="SET NULL")
    )
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Why it failed, when it did (shown as-is under the button).
    message: Mapped[str | None] = mapped_column(Text)
