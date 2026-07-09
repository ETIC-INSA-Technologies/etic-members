"""Member file storage: membership-form PDF + profile photo (cahier §18.8, §22.8).

Rules enforced here:
- private storage by default (files live under ``settings.MEDIA_ROOT``, never under a
  public/static mount);
- access only through the authorized streaming endpoints in ``api/v1/files.py``;
- real content is validated (magic-byte sniffing), never the client-supplied
  ``Content-Type`` header alone;
- dangerous photo formats (SVG, HTML) are rejected even if mislabeled as an image type;
- every access/modification of these sensitive documents is journalised.
"""

from __future__ import annotations

import os
import re
import unicodedata
from pathlib import Path

from fastapi import Request, UploadFile
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.errors import AppError, not_found
from app.models import Member
from app.services import audit, rbac

_PHOTO_SUBDIR = "photos"
_FORM_SUBDIR = "membership_forms"

# Magic-byte signatures for the photo formats we accept. Sniffing the real bytes is
# authoritative; the declared Content-Type is only used as an early, non-authoritative
# rejection of obviously-dangerous declared types.
_PHOTO_SIGNATURES: dict[str, bytes] = {
    "image/jpeg": b"\xff\xd8\xff",
    "image/png": b"\x89PNG\r\n\x1a\n",
}
_WEBP_RIFF = b"RIFF"
_WEBP_TAG = b"WEBP"

_DANGEROUS_DECLARED_TYPES = {"image/svg+xml", "text/html", "application/xhtml+xml"}
_DANGEROUS_CONTENT_MARKERS = (b"<svg", b"<!doctype html", b"<html", b"<script", b"<?xml")

# Human-readable download names. On disk every file is keyed by the member UUID (see
# module docstring / media reaper), but that is opaque when a human downloads and files
# the document. These helpers build a friendly ``Content-Disposition`` filename of the
# form ``BA_Nom_Prenom.pdf`` / ``Photo_Nom_Prenom.jpg`` — the type prefix plus the
# person's name — without touching the stable on-disk name.
_PHOTO_EXTENSIONS = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}


def _slug_name_part(value: str | None) -> str:
    """Transliterate a name to a filesystem-safe ASCII token (accents stripped, only
    letters/digits kept, other runs collapsed to a single hyphen)."""
    if not value:
        return ""
    ascii_str = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^A-Za-z0-9]+", "-", ascii_str).strip("-")


def _download_filename(member: Member, *, kind: str, content_type: str | None = None) -> str:
    """Build the ``Nom_Prenom``-style download filename for a member document.

    ``kind`` is ``"photo"`` or ``"membership_form"``. Falls back to the functional-account
    role, then a short id fragment, when the person's name is unavailable — so the name is
    always non-empty and unique enough to file by.
    """
    prefix = "Photo" if kind == "photo" else "BA"
    parts = [_slug_name_part(member.last_name), _slug_name_part(member.first_name)]
    name = "_".join(p for p in parts if p)
    if not name:
        name = _slug_name_part(member.role) or str(member.id)[:8]
    ext = _PHOTO_EXTENSIONS.get(content_type or "", "bin") if kind == "photo" else "pdf"
    return f"{prefix}_{name}.{ext}"


def _media_root() -> Path:
    root = Path(settings.MEDIA_ROOT)
    root.mkdir(parents=True, exist_ok=True)
    return root


def _atomic_write(path: Path, content: bytes) -> None:
    """Persist ``content`` at ``path`` so it can never be left half-written.

    Writes to a temp file in the same directory, fsyncs it, then atomically renames
    it over the destination. If the process is interrupted mid-write (crash, disk
    full), the previous file at ``path`` stays intact and only a stray temp file is
    left behind (the media reaper cleans it up). This guarantees that replacing a
    photo/PDF never corrupts or loses the existing one.
    """
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        with open(tmp, "wb") as fh:
            fh.write(content)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            tmp.unlink()


def _sniff_photo_content_type(content: bytes) -> str | None:
    for content_type, sig in _PHOTO_SIGNATURES.items():
        if content.startswith(sig):
            return content_type
    if content[:4] == _WEBP_RIFF and content[8:12] == _WEBP_TAG:
        return "image/webp"
    return None


def _looks_dangerous(content: bytes) -> bool:
    head = content[:4096].lower()
    return any(marker in head for marker in _DANGEROUS_CONTENT_MARKERS)


def assert_write_access(db: Session, current: Member, member: Member) -> None:
    """Write permission (cahier / ARCHITECTURE.md §9 permission map): ``eticmembers.members.update``
    or acting on one's own file."""
    if current.id == member.id:
        return
    if not rbac.has_permission(db, current.id, "eticmembers.members.update"):
        raise AppError(
            "forbidden",
            "Permission insuffisante.",
            403,
            {"required_permission": "eticmembers.members.update"},
        )


def assert_read_access(db: Session, current: Member, member: Member) -> None:
    """Read permission: ``eticmembers.members.read`` or self."""
    if current.id == member.id:
        return
    if not rbac.has_permission(db, current.id, "eticmembers.members.read"):
        raise AppError(
            "forbidden",
            "Permission insuffisante.",
            403,
            {"required_permission": "eticmembers.members.read"},
        )


def validate_and_store_photo(
    db: Session,
    *,
    member: Member,
    upload: UploadFile,
    content: bytes,
    actor: Member,
    request: Request | None = None,
) -> str:
    """Validate + persist a profile photo. Returns the authorized-endpoint URL to store
    in ``members.profile_picture_url``."""
    if len(content) == 0:
        raise AppError("validation_error", "Fichier vide.", 422)
    if len(content) > settings.MAX_PHOTO_SIZE_BYTES:
        raise AppError(
            "validation_error",
            "Photo trop volumineuse.",
            422,
            {"max_bytes": settings.MAX_PHOTO_SIZE_BYTES},
        )

    declared = (upload.content_type or "").lower()
    if declared in _DANGEROUS_DECLARED_TYPES:
        raise AppError(
            "validation_error",
            "Format de photo interdit (SVG/HTML).",
            422,
            {"content_type": declared},
        )
    if _looks_dangerous(content):
        raise AppError(
            "validation_error",
            "Format de photo interdit (SVG/HTML détecté dans le contenu).",
            422,
        )

    sniffed = _sniff_photo_content_type(content)
    if sniffed is None:
        raise AppError(
            "validation_error",
            "Type de fichier non supporté pour une photo (JPEG, PNG ou WEBP attendu).",
            422,
        )

    root = _media_root() / _PHOTO_SUBDIR
    root.mkdir(parents=True, exist_ok=True)
    path = root / f"{member.id}.bin"
    _atomic_write(path, content)

    old_url = member.profile_picture_url
    new_url = f"/api/v1/members/{member.id}/photo"
    member.profile_picture_url = new_url
    db.flush()

    audit.record(
        db,
        actor_member_id=actor.id,
        action="member.photo.updated",
        resource_type="member",
        resource_id=member.id,
        old_value={"profile_picture_url": old_url},
        new_value={
            "profile_picture_url": new_url,
            "content_type": sniffed,
            "size_bytes": len(content),
        },
        request=request,
    )
    return new_url


def validate_and_store_membership_form(
    db: Session,
    *,
    member: Member,
    upload: UploadFile,
    content: bytes,
    actor: Member,
    request: Request | None = None,
) -> str:
    """Validate + persist the membership-form PDF. Returns the authorized-endpoint URL to
    store in ``members.membership_form_url``."""
    # A functional account is a position, not a person: it has no membership form.
    if member.is_functional:
        raise AppError(
            "conflict",
            "Un compte fonctionnel ne peut pas avoir de bulletin d'adhésion.",
            409,
            {"reason": "functional_account"},
        )
    if len(content) == 0:
        raise AppError("validation_error", "Fichier vide.", 422)
    if len(content) > settings.MAX_MEMBERSHIP_FORM_SIZE_BYTES:
        raise AppError(
            "validation_error",
            "Fichier trop volumineux.",
            422,
            {"max_bytes": settings.MAX_MEMBERSHIP_FORM_SIZE_BYTES},
        )

    declared = (upload.content_type or "").lower()
    if declared and declared != "application/pdf":
        raise AppError(
            "validation_error",
            "Seul le format PDF est accepté pour le bulletin d'adhésion.",
            422,
            {"content_type": declared},
        )
    if not content.startswith(b"%PDF-"):
        raise AppError("validation_error", "Le fichier n'est pas un PDF valide.", 422)

    root = _media_root() / _FORM_SUBDIR
    root.mkdir(parents=True, exist_ok=True)
    path = root / f"{member.id}.pdf"
    _atomic_write(path, content)

    old_url = member.membership_form_url
    new_url = f"/api/v1/members/{member.id}/membership-form"
    member.membership_form_url = new_url
    db.flush()

    audit.record(
        db,
        actor_member_id=actor.id,
        action="member.membership_form.updated",
        resource_type="member",
        resource_id=member.id,
        old_value={"membership_form_url": old_url},
        new_value={"membership_form_url": new_url, "size_bytes": len(content)},
        request=request,
    )
    return new_url


def delete_photo(
    db: Session, *, member: Member, actor: Member, request: Request | None = None
) -> None:
    """Remove a member's profile photo: on-disk file + ``profile_picture_url``."""
    path = _media_root() / _PHOTO_SUBDIR / f"{member.id}.bin"
    if member.profile_picture_url is None and not path.exists():
        raise not_found("Aucune photo pour ce membre.")
    path.unlink(missing_ok=True)

    old_url = member.profile_picture_url
    member.profile_picture_url = None
    db.flush()

    audit.record(
        db,
        actor_member_id=actor.id,
        action="member.photo.deleted",
        resource_type="member",
        resource_id=member.id,
        old_value={"profile_picture_url": old_url},
        new_value={"profile_picture_url": None},
        request=request,
    )


def get_photo_file(
    db: Session, *, member: Member, actor: Member, request: Request | None = None
) -> tuple[Path, str, str]:
    """Returns ``(path, content_type, download_filename)``."""
    path = _media_root() / _PHOTO_SUBDIR / f"{member.id}.bin"
    if not path.exists():
        raise not_found("Aucune photo pour ce membre.")
    content_type = _sniff_photo_content_type(path.read_bytes()) or "application/octet-stream"
    filename = _download_filename(member, kind="photo", content_type=content_type)

    audit.record(
        db,
        actor_member_id=actor.id,
        action="member.photo.accessed",
        resource_type="member",
        resource_id=member.id,
        request=request,
    )
    return path, content_type, filename


def get_membership_form_file(
    db: Session, *, member: Member, actor: Member, request: Request | None = None
) -> tuple[Path, str]:
    """Returns ``(path, download_filename)``."""
    path = _media_root() / _FORM_SUBDIR / f"{member.id}.pdf"
    if not path.exists():
        raise not_found("Aucun bulletin d'adhésion pour ce membre.")
    filename = _download_filename(member, kind="membership_form")

    audit.record(
        db,
        actor_member_id=actor.id,
        action="member.membership_form.accessed",
        resource_type="member",
        resource_id=member.id,
        request=request,
    )
    return path, filename
