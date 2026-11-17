"""Router des fichiers membres — bulletin PDF, photo de profil (cahier §18.8, §22.8).

Partage le préfixe ``/members`` avec ``members.py``. Les fichiers sont stockés en privé
(``settings.MEDIA_ROOT``) et ne sont jamais atteignables autrement que par ces endpoints
authentifiés — jamais derrière un montage statique public.

Endpoints **synchrones** (``def``), comme les ~89 autres du projet : Starlette les exécute dans
le threadpool. Les uploads faisaient auparavant des I/O disque bloquantes (``write`` + ``fsync``
de plusieurs Mio) DANS la boucle d'événements, seuls ``async def`` du projet : pendant le
``fsync``, plus aucune requête n'était servie, pas même ``/api/health``. Le corps de l'upload
est déjà tamponné par Starlette dans un ``SpooledTemporaryFile`` : le service le relit en flux
(blocs de 64 Kio), sans jamais matérialiser le fichier entier en RAM.
"""

from __future__ import annotations

import os
import uuid
from email.utils import parsedate_to_datetime
from pathlib import Path

from fastapi import APIRouter, Depends, Request, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.auth.deps import get_current_member
from app.core.db import get_db
from app.models import Member
from app.schemas.common import OkResponse
from app.services import files as files_service
from app.services.members import (
    assert_members_update_access,
    assert_profile_read_access,
    assert_profile_write_access,
    get_member_or_404,
)

router = APIRouter(prefix="/members", tags=["files"])


class FileUploadResponse(BaseModel):
    member_id: uuid.UUID
    url: str


# Dérogation au ``Cache-Control: no-store`` global (main._SECURITY_HEADERS, posé avec
# ``setdefault`` : la valeur de la route gagne). Une photo est refetchée à chaque ligne de liste
# et à chaque rendu ; en ``no-store`` le navigateur la retéléchargeait intégralement à chaque
# fois. ``private`` : jamais dans un cache partagé (proxy) ; ``no-cache`` : le navigateur garde
# sa copie mais REVALIDE à chaque usage — la requête repasse donc toujours par l'authentification
# et le contrôle d'accès ci-dessous, et un droit retiré est effectif immédiatement. Seul le
# corps est économisé : 304 quand l'ETag / Last-Modified (dérivés de la date de modification et
# de la taille du fichier, que tout remplacement change) n'ont pas bougé.
_PRIVATE_FILE_CACHE_CONTROL = "private, no-cache"


def _is_not_modified(request: Request, etag: str, last_modified: str) -> bool:
    """Requête conditionnelle satisfaite (RFC 9110 §13.1.2 / §13.1.3) : ``If-None-Match``
    prime ; ``If-Modified-Since`` n'est regardé qu'en son absence."""
    if_none_match = request.headers.get("if-none-match")
    if if_none_match is not None:
        tags = [tag.strip().removeprefix("W/") for tag in if_none_match.split(",")]
        return "*" in tags or etag in tags
    if_modified_since = request.headers.get("if-modified-since")
    if if_modified_since is None:
        return False
    try:
        return parsedate_to_datetime(last_modified) <= parsedate_to_datetime(if_modified_since)
    except (TypeError, ValueError):
        return False


def _private_file_response(
    request: Request, path: Path, *, media_type: str, filename: str
) -> Response:
    """``FileResponse`` avec cache privé revalidé, et le 304 que ``FileResponse`` ne sait pas
    rendre seul (il pose ETag et Last-Modified mais ignore les en-têtes conditionnels)."""
    response = FileResponse(
        path,
        media_type=media_type,
        filename=filename,
        stat_result=os.stat(path),
        headers={"Cache-Control": _PRIVATE_FILE_CACHE_CONTROL},
    )
    etag, last_modified = response.headers["etag"], response.headers["last-modified"]
    if _is_not_modified(request, etag, last_modified):
        return Response(
            status_code=304,
            headers={
                "Cache-Control": _PRIVATE_FILE_CACHE_CONTROL,
                "ETag": etag,
                "Last-Modified": last_modified,
            },
        )
    return response


@router.post("/{member_id}/photo", response_model=FileUploadResponse)
def upload_photo(
    member_id: uuid.UUID,
    request: Request,
    file: UploadFile,
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> FileUploadResponse:
    member = get_member_or_404(db, member_id)
    assert_profile_write_access(db, current, member)
    url = files_service.validate_and_store_photo(
        db, member=member, upload=file, actor=current, request=request
    )
    return FileUploadResponse(member_id=member.id, url=url)


@router.get("/{member_id}/photo")
def download_photo(
    member_id: uuid.UUID,
    request: Request,
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> Response:
    member = get_member_or_404(db, member_id)
    assert_profile_read_access(db, current, member)
    path, content_type, filename = files_service.get_photo_file(member)
    return _private_file_response(request, path, media_type=content_type, filename=filename)


@router.delete("/{member_id}/photo", response_model=OkResponse)
def delete_photo(
    member_id: uuid.UUID,
    request: Request,
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> OkResponse:
    member = get_member_or_404(db, member_id)
    assert_profile_write_access(db, current, member)
    files_service.delete_photo(db, member=member, actor=current, request=request)
    return OkResponse()


@router.post("/{member_id}/membership-form", response_model=FileUploadResponse)
def upload_membership_form(
    member_id: uuid.UUID,
    request: Request,
    file: UploadFile,
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> FileUploadResponse:
    member = get_member_or_404(db, member_id)
    # Never self-serviceable: the membership form is an administrative document.
    assert_members_update_access(db, current)
    url = files_service.validate_and_store_membership_form(
        db, member=member, upload=file, actor=current, request=request
    )
    return FileUploadResponse(member_id=member.id, url=url)


@router.get("/{member_id}/membership-form")
def download_membership_form(
    member_id: uuid.UUID,
    request: Request,
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> Response:
    member = get_member_or_404(db, member_id)
    # Lecture réservée à ``members.manage``, y compris sur son propre bulletin. Le BA est un
    # document nominatif signé (adresse, date de naissance, signature manuscrite) : le lire
    # ne relève pas de ``members.read``, la permission la plus largement distribuée — sinon
    # tout membre disposant de l'annuaire pourrait aspirer les pièces d'identité de tous les
    # autres. Lecture et écriture exigent donc désormais le même droit d'administration.
    assert_members_update_access(db, current)
    path, filename = files_service.get_membership_form_file(
        db, member=member, actor=current, request=request
    )
    return _private_file_response(request, path, media_type="application/pdf", filename=filename)
