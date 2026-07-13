"""Stockage des fichiers membres : bulletin d'adhésion PDF + photo de profil (cahier §18.8, §22.8).

Règles garanties ici :
- stockage privé par défaut (les fichiers vivent sous ``settings.MEDIA_ROOT``, jamais sous un
  montage public/statique) ;
- accès uniquement via les endpoints authentifiés/streamés de ``api/v1/files.py`` ;
- le contenu réel fait foi (sniffing des magic bytes), jamais le ``Content-Type`` déclaré
  par le client ;
- les formats de photo dangereux (SVG, HTML) sont refusés même déguisés en type image ;
- **journalisation** : les *écritures* (upload, remplacement, suppression) de ces documents
  sensibles sont toutes journalisées ; les *lectures* le sont pour le bulletin d'adhésion
  (dédupliquées sur une fenêtre, cf. ``get_membership_form_file``) et **ne le sont pas** pour
  la photo de profil (choix assumé, cf. ``get_photo_file``). Le journal n'est donc pas une
  trace exhaustive de tous les accès : ne pas prétendre le contraire en contrôle RGPD.

Deux invariants structurels, chacun corrigeant un scénario de perte de données réel :
1. **Publication différée** : le fichier de destination n'est jamais écrasé avant le COMMIT de
   la transaction (cf. ``_stage_write`` / ``_defer``) ;
2. **Sentinelle de volume** : rien n'est écrit dans une arborescence média dépourvue de sa
   sentinelle ``.media-root`` (cf. ``ensure_media_root``).
"""

from __future__ import annotations

import os
import re
import unicodedata
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import BinaryIO

from fastapi import Request, UploadFile
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.errors import AppError, conflict, not_found
from app.core.logging import get_logger
from app.models import Member
from app.services import app_settings, audit

logger = get_logger("services.files")

_PHOTO_SUBDIR = "photos"
_FORM_SUBDIR = "membership_forms"

# Sentinelle de volume : fichier marqueur posé une seule fois à la racine du stock média.
# Il vit DANS le volume, donc il voyage avec lui — son absence dans une arborescence
# existante signifie « ce n'est pas (ou plus) le bon volume ». Le reaper refuse de
# travailler sans elle (cf. ``maintenance/media.py``).
MEDIA_SENTINEL = ".media-root"

# Taille des blocs de streaming : assez gros pour amortir les appels système, assez petit
# pour que la RAM résidente par upload reste négligeable (cf. ``_stage_write``).
_CHUNK_SIZE = 64 * 1024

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


# --- Racine média + sentinelle de volume ------------------------------------------


def ensure_media_root() -> Path:
    """Retourne ``MEDIA_ROOT`` en garantissant la présence de la sentinelle ``.media-root``.

    POURQUOI. Le reaper supprime « tout ce que la base ne référence pas » : il est donc
    catastrophique de le laisser travailler sur une arborescence qui n'est pas le vrai volume
    média. Symétriquement, l'ancien ``mkdir(parents=True, exist_ok=True)`` recréait joyeusement
    l'arborescence dans le système de fichiers éphémère du conteneur quand le volume n'était pas
    monté : l'API acceptait alors des photos qui disparaissaient au redémarrage suivant, sans le
    moindre signal.

    INVARIANT. Un stock média porte toujours sa sentinelle. Elle est posée une seule fois, à la
    création du stock (ou adoptée bruyamment sur un stock préexistant, pour ne pas casser une
    installation antérieure à ce marqueur), et elle vit dans le volume : elle voyage donc avec
    lui. Le reaper refuse d'agir si la racine existe sans sentinelle (volume absent ou mal monté).

    L'ANGLE MORT, ET COMMENT ON LE FERME. Un répertoire de montage vide est indiscernable d'un
    volume neuf : sans marqueur ni contenu, rien ne dit si le volume a échoué à se monter ou si
    c'est une première installation — et poser la sentinelle est le bon choix dans le second cas,
    le mauvais dans le premier. C'est à l'exploitant de trancher, une fois pour toutes :
    ``MEDIA_ROOT_REQUIRE_SENTINEL=true`` (à activer une fois le stock initialisé) fait REFUSER le
    démarrage quand la sentinelle manque — voir :func:`bootstrap_media_root`, appelée par le
    ``lifespan``. Après cette bascule, une sentinelle absente ne peut plus vouloir dire « volume
    neuf », seulement « volume pas monté ».
    """
    root = Path(settings.MEDIA_ROOT)
    sentinel = root / MEDIA_SENTINEL
    if sentinel.exists():
        return root

    existed = root.is_dir()
    root.mkdir(parents=True, exist_ok=True)
    if existed and any(p for p in root.iterdir() if p.name != MEDIA_SENTINEL):
        # Stock déjà peuplé mais sans marqueur : soit une installation antérieure à la
        # sentinelle (cas normal, une seule fois), soit une arborescence écrite hors volume.
        logger.warning(
            "media: stock existant sans sentinelle dans %s — adoption et pose de %s "
            "(vérifiez que MEDIA_ROOT pointe bien sur le volume média)",
            root,
            MEDIA_SENTINEL,
        )
    sentinel.write_text(
        f"eticmembers media root\ncreated_at={datetime.now(UTC).isoformat()}\nid={uuid.uuid4()}\n",
        encoding="utf-8",
    )
    logger.info("media: sentinelle %s posée dans %s", MEDIA_SENTINEL, root)
    return root


class MediaRootUnavailable(RuntimeError):
    """``MEDIA_ROOT`` n'est pas le volume média attendu : l'application doit refuser de démarrer."""


def bootstrap_media_root() -> Path:
    """Initialise (ou vérifie) le stock média au démarrage, avant de servir la moindre requête.

    Faire ce travail au démarrage plutôt qu'à la première écriture n'est pas cosmétique : la pose
    paresseuse de la sentinelle signifie que le diagnostic « ce n'est pas le bon volume » n'arrive
    qu'au moment où quelqu'un téléverse une photo — c'est-à-dire trop tard, et à quelqu'un qui n'y
    peut rien. Ici, l'exploitant l'apprend au déploiement.

    En mode strict (``MEDIA_ROOT_REQUIRE_SENTINEL``), une sentinelle absente est FATALE : sur une
    instance dont le stock est déjà initialisé, elle ne peut plus signifier « volume neuf » — elle
    signifie que le volume n'est pas monté. Démarrer quand même reviendrait à écrire des photos
    dans le système de fichiers éphémère du conteneur et à les perdre au redémarrage suivant, sans
    un mot. Mieux vaut ne pas démarrer.
    """
    root = Path(settings.MEDIA_ROOT)
    if settings.MEDIA_ROOT_REQUIRE_SENTINEL and not (root / MEDIA_SENTINEL).exists():
        raise MediaRootUnavailable(
            f"MEDIA_ROOT_REQUIRE_SENTINEL est actif mais la sentinelle {MEDIA_SENTINEL} est "
            f"absente de {root} : le volume média n'est probablement pas monté. Démarrer "
            f"écrirait les photos et bulletins hors du volume, pour les perdre au prochain "
            f"redémarrage. Vérifiez le montage, ou désactivez le mode strict si ce stock est "
            f"réellement neuf."
        )
    return ensure_media_root()


def _media_root() -> Path:
    return ensure_media_root()


# --- Publication différée (écriture visible seulement après COMMIT) ----------------

_PENDING_KEY = "media_pending_ops"


class _PendingReplace:
    """Renommage atomique du fichier temporaire sur sa destination, à exécuter au commit."""

    def __init__(self, tmp: Path, dest: Path) -> None:
        self.tmp = tmp
        self.dest = dest

    def commit(self) -> None:
        os.replace(self.tmp, self.dest)

    def rollback(self) -> None:
        self.tmp.unlink(missing_ok=True)


class _PendingUnlink:
    """Suppression du fichier, à exécuter au commit (jamais avant)."""

    def __init__(self, path: Path) -> None:
        self.path = path

    def commit(self) -> None:
        self.path.unlink(missing_ok=True)

    def rollback(self) -> None:
        pass


_PendingOp = _PendingReplace | _PendingUnlink


def _apply_pending(session: Session) -> None:
    ops: list[_PendingOp] = session.info.get(_PENDING_KEY) or []
    session.info[_PENDING_KEY] = []
    for op in ops:
        try:
            op.commit()
        except OSError as exc:  # pragma: no cover - erreur disque
            # La base est déjà committée : on ne peut plus revenir en arrière, mais un
            # échec ici est visible (log) et sans perte (l'ancien fichier reste en place).
            logger.error("media: publication différée échouée (%s) : %s", type(op).__name__, exc)


def _discard_pending(session: Session, previous_transaction: object | None = None) -> None:
    ops: list[_PendingOp] = session.info.get(_PENDING_KEY) or []
    session.info[_PENDING_KEY] = []
    for op in ops:
        try:
            op.rollback()
        except OSError as exc:  # pragma: no cover - erreur disque
            logger.warning("media: nettoyage après rollback échoué : %s", exc)


def _defer(db: Session, op: _PendingOp) -> None:
    """Programme une mutation du stock média pour APRÈS le commit de la transaction.

    POURQUOI (bug historique). L'écriture se faisait *avant* ``flush``/audit/commit, directement
    sur le chemin final. Si la transaction échouait ensuite (erreur SQL, 500, déconnexion), la
    base continuait de pointer sur le MÊME chemin — dont le contenu était désormais le nouveau
    fichier. L'ancienne photo/le bulletin précédent était perdu **sans orphelin, sans entrée
    d'audit (rollbackée), sans anomalie détectable**, et le miroir de sauvegarde propageait la
    substitution au cycle suivant.

    CHOIX. On diffère le ``os.replace`` (et le ``unlink`` d'une suppression) au hook
    ``after_commit`` de la session, plutôt que d'adopter des clés versionnées (``uuid4`` en base).
    Les clés versionnées auraient exigé une nouvelle colonne — donc une migration Alembic et un
    changement de ``models/member.py`` — et auraient cassé le nommage ``<member_id>.bin`` /
    ``<member_id>.pdf`` dont dépendent le reaper et l'inventaire de stockage. La publication
    différée obtient la même garantie sans changer le schéma ni le format sur disque :
    tant que la transaction n'est pas committée, le stock est *strictement inchangé* ; en cas de
    rollback, seul un fichier temporaire (nettoyé ici, et à défaut par le reaper) a existé.

    Fenêtre résiduelle : entre le COMMIT et le ``os.replace``, la base référence déjà la nouvelle
    URL. Elle est de l'ordre du renommage d'un inode (atomique, même répertoire), et son pire cas
    — un crash entre les deux — laisse *l'ancien fichier intact* : on dégrade en « la mise à jour
    n'a pas pris », jamais en perte.
    """
    ops = db.info.get(_PENDING_KEY)
    if ops is None:
        ops = []
        db.info[_PENDING_KEY] = ops
        event.listen(db, "after_commit", _apply_pending)
        event.listen(db, "after_soft_rollback", _discard_pending)
    ops.append(op)


def _stage_write(
    dest: Path,
    *,
    head: bytes,
    stream: BinaryIO,
    max_bytes: int,
    too_large_message: str,
) -> tuple[Path, int]:
    """Écrit le flux d'upload dans un fichier temporaire voisin de ``dest``, par blocs de 64 Kio.

    Ne touche JAMAIS ``dest`` : le basculement est fait par ``_PendingReplace`` après le commit.

    - **Mémoire** : le contenu n'est jamais matérialisé entièrement en RAM (l'ancien
      ``await file.read()`` gardait 5-6 Mio résidents par upload en vol).
    - **Taille** : le plafond est vérifié de façon *incrémentale* — dès qu'il est franchi on
      abandonne, sans lire la suite du flux ni conserver le fichier temporaire.
    - **Intégrité** : ``fsync`` avant renommage, donc pas de fichier à moitié écrit après crash.
    - **Concurrence** : le nom temporaire porte un ``uuid4`` (et non le seul PID) — deux uploads
      simultanés sur le même membre s'exécutent dans le threadpool, partagent donc le PID, et
      entrelaceraient leurs écritures (le ``unlink`` de l'un supprimant le ``.tmp`` de l'autre).
    """
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(f".{dest.name}.{uuid.uuid4().hex}.tmp")
    size = 0
    try:
        with open(tmp, "wb") as fh:
            chunk = head
            while chunk:
                size += len(chunk)
                if size > max_bytes:
                    raise AppError(
                        "validation_error", too_large_message, 422, {"max_bytes": max_bytes}
                    )
                fh.write(chunk)
                chunk = stream.read(_CHUNK_SIZE)
            fh.flush()
            os.fsync(fh.fileno())
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    return tmp, size


def _read_head(upload: UploadFile) -> bytes:
    """Premier bloc du flux : suffisant pour sniffer les magic bytes et détecter un SVG/HTML."""
    src = upload.file
    src.seek(0)
    return src.read(_CHUNK_SIZE)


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


def validate_and_store_photo(
    db: Session,
    *,
    member: Member,
    upload: UploadFile,
    actor: Member,
    request: Request | None = None,
) -> str:
    """Valide + persiste une photo de profil. Retourne l'URL (endpoint authentifié) à stocker
    dans ``members.profile_picture_url``.

    Le fichier n'est réellement publié qu'au commit de la transaction (cf. ``_defer``) : un
    échec après cet appel laisse l'ancienne photo intacte.
    """
    head = _read_head(upload)
    if not head:
        raise AppError("validation_error", "Fichier vide.", 422)
    max_bytes = app_settings.get_value(db, "max_photo_size_bytes")

    declared = (upload.content_type or "").lower()
    if declared in _DANGEROUS_DECLARED_TYPES:
        raise AppError(
            "validation_error",
            "Format de photo interdit (SVG/HTML).",
            422,
            {"content_type": declared},
        )
    if _looks_dangerous(head):
        raise AppError(
            "validation_error",
            "Format de photo interdit (SVG/HTML détecté dans le contenu).",
            422,
        )

    sniffed = _sniff_photo_content_type(head)
    if sniffed is None:
        raise AppError(
            "validation_error",
            "Type de fichier non supporté pour une photo (JPEG, PNG ou WEBP attendu).",
            422,
        )

    path = _media_root() / _PHOTO_SUBDIR / f"{member.id}.bin"
    tmp, size = _stage_write(
        path,
        head=head,
        stream=upload.file,
        max_bytes=max_bytes,
        too_large_message="Photo trop volumineuse.",
    )
    _defer(db, _PendingReplace(tmp, path))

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
            "size_bytes": size,
        },
        request=request,
    )
    return new_url


def validate_and_store_membership_form(
    db: Session,
    *,
    member: Member,
    upload: UploadFile,
    actor: Member,
    request: Request | None = None,
) -> str:
    """Valide + persiste le bulletin d'adhésion PDF. Retourne l'URL (endpoint authentifié) à
    stocker dans ``members.membership_form_url``.

    Comme pour la photo, l'ancien bulletin n'est remplacé qu'au commit (cf. ``_defer``).
    """
    # A functional account is a position, not a person: it has no membership form.
    if member.is_functional:
        raise conflict(
            "Un compte fonctionnel ne peut pas avoir de bulletin d'adhésion.",
            reason="functional_account",
        )
    head = _read_head(upload)
    if not head:
        raise AppError("validation_error", "Fichier vide.", 422)
    max_bytes = app_settings.get_value(db, "max_membership_form_size_bytes")

    declared = (upload.content_type or "").lower()
    if declared and declared != "application/pdf":
        raise AppError(
            "validation_error",
            "Seul le format PDF est accepté pour le bulletin d'adhésion.",
            422,
            {"content_type": declared},
        )
    if not head.startswith(b"%PDF-"):
        raise AppError("validation_error", "Le fichier n'est pas un PDF valide.", 422)

    path = _media_root() / _FORM_SUBDIR / f"{member.id}.pdf"
    tmp, size = _stage_write(
        path,
        head=head,
        stream=upload.file,
        max_bytes=max_bytes,
        too_large_message="Fichier trop volumineux.",
    )
    _defer(db, _PendingReplace(tmp, path))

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
        new_value={"membership_form_url": new_url, "size_bytes": size},
        request=request,
    )
    return new_url


def delete_photo(
    db: Session, *, member: Member, actor: Member, request: Request | None = None
) -> None:
    """Supprime la photo d'un membre : fichier sur disque + ``profile_picture_url``.

    La suppression sur disque est elle aussi différée au commit : un rollback après coup
    laisserait sinon la base pointer sur un fichier déjà effacé (référence morte).
    """
    path = _media_root() / _PHOTO_SUBDIR / f"{member.id}.bin"
    if member.profile_picture_url is None and not path.exists():
        raise not_found("Aucune photo pour ce membre.")
    _defer(db, _PendingUnlink(path))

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


def get_photo_file(member: Member) -> tuple[Path, str, str]:
    """Returns ``(path, content_type, download_filename)``.

    Ne lit que les 16 premiers octets : c'est tout ce dont le sniffing a besoin, et c'est
    l'endpoint le plus chaud du projet (un avatar est refetché à chaque ligne de liste). Charger
    le fichier entier en RAM ici n'apportait rien — ``FileResponse`` relit de toute façon le
    fichier depuis le disque en streaming.

    Non audité : un avatar est refetché par chaque ligne de liste et chaque re-render, une entrée
    par lecture noierait le journal. Les *uploads* et *suppressions* de photo restent audités
    (cahier §19.1, qui demande les écritures, pas les lectures).
    """
    path = _media_root() / _PHOTO_SUBDIR / f"{member.id}.bin"
    if not path.exists():
        raise not_found("Aucune photo pour ce membre.")
    with open(path, "rb") as fh:
        head = fh.read(16)
    content_type = _sniff_photo_content_type(head) or "application/octet-stream"
    filename = _download_filename(member, kind="photo", content_type=content_type)
    return path, content_type, filename


def get_membership_form_file(
    db: Session, *, member: Member, actor: Member, request: Request | None = None
) -> tuple[Path, str]:
    """Returns ``(path, download_filename)``.

    Audité, contrairement à la photo : le bulletin est un document administratif nominatif
    (adresse, date de naissance, signature) et savoir qui l'a ouvert a de la valeur. Dédupliqué
    sur une fenêtre, donc rouvrir le document dans la même session ne journalise qu'une fois.
    """
    path = _media_root() / _FORM_SUBDIR / f"{member.id}.pdf"
    if not path.exists():
        raise not_found("Aucun bulletin d'adhésion pour ce membre.")
    filename = _download_filename(member, kind="membership_form")

    audit.record_deduped(
        db,
        actor_member_id=actor.id,
        action="member.membership_form.accessed",
        resource_type="member",
        resource_id=member.id,
        request=request,
    )
    return path, filename
