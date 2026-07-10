"""Member files router — bulletin PDF, profile photo (cahier §18.8, §22.8).

Shares the ``/members`` prefix with ``members.py``. Files are stored privately
(``settings.MEDIA_ROOT``) and only ever reachable through these authorized endpoints —
never behind a public static mount.
"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Request, UploadFile
from fastapi.responses import FileResponse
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


@router.post("/{member_id}/photo", response_model=FileUploadResponse)
async def upload_photo(
    member_id: uuid.UUID,
    request: Request,
    file: UploadFile,
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> FileUploadResponse:
    member = get_member_or_404(db, member_id)
    assert_profile_write_access(db, current, member)
    content = await file.read()
    url = files_service.validate_and_store_photo(
        db, member=member, upload=file, content=content, actor=current, request=request
    )
    return FileUploadResponse(member_id=member.id, url=url)


@router.get("/{member_id}/photo")
def download_photo(
    member_id: uuid.UUID,
    request: Request,
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> FileResponse:
    member = get_member_or_404(db, member_id)
    assert_profile_read_access(db, current, member)
    path, content_type, filename = files_service.get_photo_file(
        db, member=member, actor=current, request=request
    )
    return FileResponse(path, media_type=content_type, filename=filename)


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
async def upload_membership_form(
    member_id: uuid.UUID,
    request: Request,
    file: UploadFile,
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> FileUploadResponse:
    member = get_member_or_404(db, member_id)
    # Never self-serviceable: the membership form is an administrative document.
    assert_members_update_access(db, current)
    content = await file.read()
    url = files_service.validate_and_store_membership_form(
        db, member=member, upload=file, content=content, actor=current, request=request
    )
    return FileUploadResponse(member_id=member.id, url=url)


@router.get("/{member_id}/membership-form")
def download_membership_form(
    member_id: uuid.UUID,
    request: Request,
    current: Member = Depends(get_current_member),
    db: Session = Depends(get_db),
) -> FileResponse:
    member = get_member_or_404(db, member_id)
    assert_profile_read_access(db, current, member)
    path, filename = files_service.get_membership_form_file(
        db, member=member, actor=current, request=request
    )
    return FileResponse(path, media_type="application/pdf", filename=filename)
