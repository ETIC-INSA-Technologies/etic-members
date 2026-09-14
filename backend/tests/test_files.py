"""Member file endpoint tests (cahier §18.8, §22.8)."""

from __future__ import annotations

import pytest

from tests.conftest import auth_headers

PDF_MAGIC = b"%PDF-1.4\n%mock pdf content\n" + b"0" * 32
PNG_MAGIC = b"\x89PNG\r\n\x1a\n" + b"\x00" * 100
PNG_MAGIC_V2 = b"\x89PNG\r\n\x1a\n" + b"\x01" * 200  # une *autre* photo, distinguable de la 1re
SVG_CONTENT = b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"
HTML_CONTENT = b"<!DOCTYPE html><html><body><script>alert(1)</script></body></html>"


@pytest.fixture(autouse=True)
def _media_tmp(monkeypatch, tmp_path):
    from app.core.config import settings

    monkeypatch.setattr(settings, "MEDIA_ROOT", str(tmp_path))
    yield


def _admin(make_member, grant_permission, group_code="file_admin"):
    for perm in ("eticmembers.members.read", "eticmembers.members.manage"):
        grant_permission(group_code, perm)
    return make_member(groups=[group_code])


# --- photo upload ----------------------------------------------------------------


def test_upload_photo_success(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["member_id"] == str(target.id)
    assert body["url"] == f"/api/v1/members/{target.id}/photo"


def test_upload_photo_rejects_svg(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("evil.svg", SVG_CONTENT, "image/svg+xml")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


def test_upload_photo_rejects_html_masquerading_as_png(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("evil.png", HTML_CONTENT, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


def test_upload_photo_rejects_oversized(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()
    big = PNG_MAGIC + b"\x00" * (6 * 1024 * 1024)

    resp = client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("big.png", big, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


def test_upload_photo_rejects_wrong_type(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("doc.pdf", PDF_MAGIC, "application/pdf")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


def test_upload_photo_requires_write_access(client, make_member):
    stranger = make_member()
    target = make_member()

    resp = client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(stranger.google_sub, stranger.email),
    )
    assert resp.status_code == 403


def test_upload_own_photo_allowed_with_profile_update(client, make_member, grant_permission):
    """Self-access is an explicit permission (profile.update), not a hardcoded id bypass."""
    grant_permission("membre", "eticmembers.profile.update")
    target = make_member(groups=["membre"])

    resp = client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(target.google_sub, target.email),
    )
    assert resp.status_code == 200


def test_upload_own_photo_denied_without_profile_update(client, make_member):
    """No profile.update -> a member cannot even touch their own photo."""
    target = make_member()

    resp = client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(target.google_sub, target.email),
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["required_permission"] == "eticmembers.profile.update"


# --- photo delete ----------------------------------------------------------------


def test_delete_photo_success(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()
    client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )

    resp = client.delete(
        f"/api/v1/members/{target.id}/photo",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    assert resp.json()["ok"] is True

    # The photo is gone and the member's profile_picture_url is cleared.
    resp = client.get(
        f"/api/v1/members/{target.id}/photo",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 404
    resp = client.get(
        f"/api/v1/members/{target.id}",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.json()["profile_picture_url"] is None


def test_delete_photo_requires_write_access(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()
    client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )

    stranger = make_member()
    resp = client.delete(
        f"/api/v1/members/{target.id}/photo",
        headers=auth_headers(stranger.google_sub, stranger.email),
    )
    assert resp.status_code == 403


def test_delete_own_photo_allowed_with_profile_update(client, make_member, grant_permission):
    grant_permission("membre", "eticmembers.profile.update")
    target = make_member(groups=["membre"])
    client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(target.google_sub, target.email),
    )

    resp = client.delete(
        f"/api/v1/members/{target.id}/photo",
        headers=auth_headers(target.google_sub, target.email),
    )
    assert resp.status_code == 200


def test_delete_missing_photo_404(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.delete(
        f"/api/v1/members/{target.id}/photo",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 404


# --- membership form upload -----------------------------------------------------


def test_upload_membership_form_success(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.post(
        f"/api/v1/members/{target.id}/membership-form",
        files={"file": ("form.pdf", PDF_MAGIC, "application/pdf")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    assert resp.json()["url"] == f"/api/v1/members/{target.id}/membership-form"


def test_upload_own_membership_form_denied_even_with_profile_update(
    client, make_member, grant_permission
):
    """The membership form is an administrative document: being its subject does not
    authorize replacing it. Always needs members.update, even on one's own record."""
    grant_permission("membre", "eticmembers.profile.update")
    target = make_member(groups=["membre"])

    resp = client.post(
        f"/api/v1/members/{target.id}/membership-form",
        files={"file": ("ba.pdf", PDF_MAGIC, "application/pdf")},
        headers=auth_headers(target.google_sub, target.email),
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["required_permission"] == "eticmembers.members.manage"


def test_download_own_membership_form_denied_with_profile_read(
    client, make_member, grant_permission
):
    """Le BA est un document nominatif signé : le LIRE exige members.manage, même sur son propre
    bulletin. profile.read / members.read (la permission la plus distribuée) ne suffisent plus."""
    admin = _admin(make_member, grant_permission)
    grant_permission("membre", "eticmembers.profile.read")
    target = make_member(groups=["membre"])
    client.post(
        f"/api/v1/members/{target.id}/membership-form",
        files={"file": ("ba.pdf", PDF_MAGIC, "application/pdf")},
        headers=auth_headers(admin.google_sub, admin.email),
    )

    resp = client.get(
        f"/api/v1/members/{target.id}/membership-form",
        headers=auth_headers(target.google_sub, target.email),
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["details"]["required_permission"] == "eticmembers.members.manage"


def test_download_membership_form_denied_with_members_read_only(
    client, make_member, grant_permission
):
    """members.read donne l'annuaire, pas les pièces signées des autres."""
    admin = _admin(make_member, grant_permission)
    grant_permission("lecteur", "eticmembers.members.read")
    reader = make_member(groups=["lecteur"])
    target = make_member()
    client.post(
        f"/api/v1/members/{target.id}/membership-form",
        files={"file": ("ba.pdf", PDF_MAGIC, "application/pdf")},
        headers=auth_headers(admin.google_sub, admin.email),
    )

    resp = client.get(
        f"/api/v1/members/{target.id}/membership-form",
        headers=auth_headers(reader.google_sub, reader.email),
    )
    assert resp.status_code == 403


def test_download_membership_form_allowed_with_members_manage(
    client, make_member, grant_permission
):
    admin = _admin(make_member, grant_permission)
    target = make_member()
    client.post(
        f"/api/v1/members/{target.id}/membership-form",
        files={"file": ("ba.pdf", PDF_MAGIC, "application/pdf")},
        headers=auth_headers(admin.google_sub, admin.email),
    )

    resp = client.get(
        f"/api/v1/members/{target.id}/membership-form",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200


def test_upload_membership_form_rejected_for_functional_account(
    client, make_member, grant_permission
):
    admin = _admin(make_member, grant_permission)
    target = make_member(email="dsi@etic-insa.com", account_type="functional")

    resp = client.post(
        f"/api/v1/members/{target.id}/membership-form",
        files={"file": ("form.pdf", PDF_MAGIC, "application/pdf")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 409


def test_upload_membership_form_rejects_non_pdf(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.post(
        f"/api/v1/members/{target.id}/membership-form",
        files={"file": ("form.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


def test_upload_membership_form_rejects_oversized(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()
    # > MAX_MEMBERSHIP_FORM_SIZE_BYTES (5 MB) but < the global body cap (8 MB), so the
    # per-file 422 is what fires — the 413 middleware path has its own test below.
    big = PDF_MAGIC + b"\x00" * (6 * 1024 * 1024)

    resp = client.post(
        f"/api/v1/members/{target.id}/membership-form",
        files={"file": ("big.pdf", big, "application/pdf")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


# --- download / authorization ----------------------------------------------------


def test_download_photo_requires_authorization(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()
    client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )

    stranger = make_member()
    resp = client.get(
        f"/api/v1/members/{target.id}/photo",
        headers=auth_headers(stranger.google_sub, stranger.email),
    )
    assert resp.status_code == 403


def test_download_photo_self_allowed(client, make_member, grant_permission):
    """Self read of one's own photo goes through profile.read, not members.read."""
    admin = _admin(make_member, grant_permission)
    grant_permission("membre", "eticmembers.profile.read")
    target = make_member(groups=["membre"])
    client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )

    resp = client.get(
        f"/api/v1/members/{target.id}/photo",
        headers=auth_headers(target.google_sub, target.email),
    )
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "image/png"


def test_download_photo_authorized_reader_allowed(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()
    client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )

    resp = client.get(
        f"/api/v1/members/{target.id}/photo",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200


def test_download_missing_photo_404(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()

    resp = client.get(
        f"/api/v1/members/{target.id}/photo",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 404


def test_download_membership_form_requires_authorization(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()
    client.post(
        f"/api/v1/members/{target.id}/membership-form",
        files={"file": ("form.pdf", PDF_MAGIC, "application/pdf")},
        headers=auth_headers(admin.google_sub, admin.email),
    )

    stranger = make_member()
    resp = client.get(
        f"/api/v1/members/{target.id}/membership-form",
        headers=auth_headers(stranger.google_sub, stranger.email),
    )
    assert resp.status_code == 403


def test_download_photo_uses_readable_filename(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member(first_name="Jean", last_name="Dupont")
    client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("blob.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )

    resp = client.get(
        f"/api/v1/members/{target.id}/photo",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    assert "Photo_Dupont_Jean.png" in resp.headers["content-disposition"]


def test_download_membership_form_uses_readable_filename(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member(first_name="Éloïse", last_name="Le Guen")
    client.post(
        f"/api/v1/members/{target.id}/membership-form",
        files={"file": ("blob.pdf", PDF_MAGIC, "application/pdf")},
        headers=auth_headers(admin.google_sub, admin.email),
    )

    resp = client.get(
        f"/api/v1/members/{target.id}/membership-form",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200
    # Accents transliterated, spaces collapsed to a hyphen, ASCII-safe token.
    assert "BA_Le-Guen_Eloise.pdf" in resp.headers["content-disposition"]


def test_photo_upload_is_audited_but_reads_are_not(client, make_member, grant_permission):
    """Uploads are journalised; reads are not — an avatar is fetched by every list row."""
    from app.core.db import SessionLocal
    from app.models import Log

    admin = _admin(make_member, grant_permission)
    target = make_member()
    client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    for _ in range(3):
        client.get(
            f"/api/v1/members/{target.id}/photo",
            headers=auth_headers(admin.google_sub, admin.email),
        )

    session = SessionLocal()
    try:
        updated = session.query(Log).filter_by(action="member.photo.updated").all()
        accessed = session.query(Log).filter_by(action="member.photo.accessed").all()
        assert any(str(e.resource_id) == str(target.id) for e in updated)
        assert accessed == []
    finally:
        session.close()


def test_membership_form_reads_are_audited_once_per_window(client, make_member, grant_permission):
    """The form is a personal document: its reads stay journalised, but repeats collapse."""
    from app.core.db import SessionLocal
    from app.models import Log

    admin = _admin(make_member, grant_permission)
    target = make_member()
    client.post(
        f"/api/v1/members/{target.id}/membership-form",
        files={"file": ("form.pdf", PDF_MAGIC, "application/pdf")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    for _ in range(3):
        client.get(
            f"/api/v1/members/{target.id}/membership-form",
            headers=auth_headers(admin.google_sub, admin.email),
        )

    session = SessionLocal()
    try:
        accessed = session.query(Log).filter_by(action="member.membership_form.accessed").all()
        assert len(accessed) == 1
        assert str(accessed[0].resource_id) == str(target.id)
    finally:
        session.close()


# --- global request body cap (BodySizeLimitMiddleware) ---------------------------


def test_request_body_over_global_cap_rejected_413(client, make_member, grant_permission):
    """Any body above MAX_REQUEST_BODY_BYTES is refused before per-file validation."""
    from app.core.config import settings

    admin = _admin(make_member, grant_permission)
    target = make_member()
    big = PNG_MAGIC + b"\x00" * (settings.MAX_REQUEST_BODY_BYTES + 1024)

    resp = client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("huge.png", big, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 413
    assert resp.json()["error"]["code"] == "payload_too_large"


def test_chunked_body_over_global_cap_rejected_413(client, make_member, grant_permission):
    """Without Content-Length (chunked transfer) the cap is enforced mid-stream, so a
    lying/streaming client cannot get an unbounded body buffered."""
    from app.core.config import settings

    admin = _admin(make_member, grant_permission)
    target = make_member()

    def body_chunks():
        chunk = b"\x00" * (1024 * 1024)
        for _ in range(settings.MAX_REQUEST_BODY_BYTES // len(chunk) + 2):
            yield chunk

    resp = client.post(
        f"/api/v1/members/{target.id}/photo",
        content=body_chunks(),
        headers={
            **auth_headers(admin.google_sub, admin.email),
            "Content-Type": "multipart/form-data; boundary=deadbeef",
        },
    )
    assert resp.status_code == 413
    assert resp.json()["error"]["code"] == "payload_too_large"


def test_photo_cap_honours_admin_setting(client, make_member, grant_permission, db):
    """Lowering max_photo_size_bytes in app_settings takes effect immediately."""
    from app.services import app_settings

    admin = _admin(make_member, grant_permission)
    target = make_member()
    photo = PNG_MAGIC + b"\x00" * 4096  # ~4 KiB, well under the 5 MB default

    # Accepted under the default cap.
    ok = client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", photo, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert ok.status_code == 200

    # Drop the cap below the file size: the very next upload is refused (422), proving
    # the service reads the live DB value rather than the .env default.
    app_settings.update(db, changes={"max_photo_size_bytes": 1024}, actor_member_id=admin.id)
    db.commit()

    refused = client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", photo, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert refused.status_code == 422
    assert refused.json()["error"]["details"]["max_bytes"] == 1024


# --- Publication différée : le stock n'est jamais muté avant le COMMIT ------------


def _photo_path(root, member_id):
    from app.services.files import _PHOTO_SUBDIR

    return root / _PHOTO_SUBDIR / f"{member_id}.bin"


def _upload_file(data: bytes, *, filename: str, content_type: str):
    import io

    from starlette.datastructures import Headers, UploadFile

    return UploadFile(
        file=io.BytesIO(data),
        filename=filename,
        headers=Headers({"content-type": content_type}),
    )


def test_upload_endpoints_are_sync_defs(client):
    """Les uploads doivent rester des ``def`` (threadpool) : en ``async def`` leur écriture
    disque + fsync bloquait la boucle d'événements, gelant TOUTES les requêtes du process."""
    import inspect

    from app.api.v1 import files as files_router

    assert not inspect.iscoroutinefunction(files_router.upload_photo)
    assert not inspect.iscoroutinefunction(files_router.upload_membership_form)


def test_photo_replacement_is_not_published_before_commit(
    client, make_member, grant_permission, tmp_path
):
    """Le remplacement d'une photo ne touche PAS le fichier existant tant que la transaction
    n'est pas committée : un rollback (erreur DB, 500) laisse l'ancienne photo intacte."""
    from app.core.db import SessionLocal
    from app.models import Member
    from app.services import files as files_service

    admin = _admin(make_member, grant_permission)
    target = make_member()
    client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    path = _photo_path(tmp_path, target.id)
    assert path.read_bytes() == PNG_MAGIC

    session = SessionLocal()
    try:
        member = session.get(Member, target.id)
        actor = session.get(Member, admin.id)
        files_service.validate_and_store_photo(
            session,
            member=member,
            upload=_upload_file(PNG_MAGIC_V2, filename="new.png", content_type="image/png"),
            actor=actor,
        )
        # Avant commit : le stock est strictement inchangé.
        assert path.read_bytes() == PNG_MAGIC
        # La transaction échoue (erreur SQL, 500, déconnexion) -> rollback.
        session.rollback()
    finally:
        session.close()

    # L'ancienne photo est toujours là, et aucun fichier temporaire ne traîne.
    assert path.read_bytes() == PNG_MAGIC
    assert list(path.parent.glob(".*.tmp")) == []


def test_photo_replacement_is_published_on_commit(client, make_member, grant_permission, tmp_path):
    """Le pendant du test précédent : après commit, la nouvelle photo est bien publiée."""
    admin = _admin(make_member, grant_permission)
    target = make_member()
    for data in (PNG_MAGIC, PNG_MAGIC_V2):
        resp = client.post(
            f"/api/v1/members/{target.id}/photo",
            files={"file": ("photo.png", data, "image/png")},
            headers=auth_headers(admin.google_sub, admin.email),
        )
        assert resp.status_code == 200

    path = _photo_path(tmp_path, target.id)
    assert path.read_bytes() == PNG_MAGIC_V2
    assert list(path.parent.glob(".*.tmp")) == []

    resp = client.get(
        f"/api/v1/members/{target.id}/photo",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.content == PNG_MAGIC_V2


def test_membership_form_replacement_is_not_published_before_commit(
    client, make_member, grant_permission, tmp_path
):
    """Même invariant pour le bulletin d'adhésion (document signé : sa perte est irréparable)."""
    from app.core.db import SessionLocal
    from app.models import Member
    from app.services import files as files_service
    from app.services.files import _FORM_SUBDIR

    admin = _admin(make_member, grant_permission)
    target = make_member()
    client.post(
        f"/api/v1/members/{target.id}/membership-form",
        files={"file": ("ba.pdf", PDF_MAGIC, "application/pdf")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    path = tmp_path / _FORM_SUBDIR / f"{target.id}.pdf"
    assert path.read_bytes() == PDF_MAGIC

    new_pdf = b"%PDF-1.7\nnouveau bulletin\n" + b"1" * 64
    session = SessionLocal()
    try:
        files_service.validate_and_store_membership_form(
            session,
            member=session.get(Member, target.id),
            upload=_upload_file(new_pdf, filename="ba2.pdf", content_type="application/pdf"),
            actor=session.get(Member, admin.id),
        )
        assert path.read_bytes() == PDF_MAGIC
        session.rollback()
    finally:
        session.close()

    assert path.read_bytes() == PDF_MAGIC
    assert list(path.parent.glob(".*.tmp")) == []


def test_photo_deletion_is_rolled_back_with_the_transaction(
    client, make_member, grant_permission, tmp_path
):
    """La suppression sur disque est elle aussi différée : un rollback ne doit pas laisser la
    base pointer sur un fichier déjà effacé."""
    from app.core.db import SessionLocal
    from app.models import Member
    from app.services import files as files_service

    admin = _admin(make_member, grant_permission)
    target = make_member()
    client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    path = _photo_path(tmp_path, target.id)

    session = SessionLocal()
    try:
        files_service.delete_photo(
            session,
            member=session.get(Member, target.id),
            actor=session.get(Member, admin.id),
        )
        assert path.exists()
        session.rollback()
    finally:
        session.close()

    assert path.read_bytes() == PNG_MAGIC


def test_rejected_upload_leaves_no_temp_file(client, make_member, grant_permission, tmp_path):
    """Un upload refusé (trop volumineux, détecté en cours de flux) ne laisse aucun résidu."""
    admin = _admin(make_member, grant_permission)
    target = make_member()
    big = PNG_MAGIC + b"\x00" * (6 * 1024 * 1024)

    resp = client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("big.png", big, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422

    photos = tmp_path / "photos"
    assert not any(p.name.endswith(".tmp") for p in photos.iterdir()) if photos.is_dir() else True


def test_media_root_sentinel_is_created(client, make_member, grant_permission, tmp_path):
    """La sentinelle de volume est posée dès la première écriture média : c'est elle qui permet
    au reaper de détecter un volume absent ou mal monté."""
    from app.services.files import MEDIA_SENTINEL

    admin = _admin(make_member, grant_permission)
    target = make_member()
    client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", PNG_MAGIC, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert (tmp_path / MEDIA_SENTINEL).exists()


# --- browser cache of downloads (derogation to the global no-store) ------------------------


def _upload_photo(client, admin, target, content=PNG_MAGIC):
    resp = client.post(
        f"/api/v1/members/{target.id}/photo",
        files={"file": ("photo.png", content, "image/png")},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200, resp.text


def test_photo_download_is_privately_cacheable_and_revalidated(
    client, make_member, grant_permission
):
    """``private, no-cache`` instead of ``no-store``: the browser keeps the avatar and
    revalidates it — a 304 without a body while the file has not changed."""
    admin = _admin(make_member, grant_permission)
    target = make_member()
    _upload_photo(client, admin, target)
    h = auth_headers(admin.google_sub, admin.email)
    url = f"/api/v1/members/{target.id}/photo"

    first = client.get(url, headers=h)
    assert first.status_code == 200
    assert first.headers["cache-control"] == "private, no-cache"
    etag, last_modified = first.headers["etag"], first.headers["last-modified"]
    # The other security headers still apply.
    assert first.headers["x-content-type-options"] == "nosniff"

    revalidated = client.get(url, headers={**h, "If-None-Match": etag})
    assert revalidated.status_code == 304
    assert revalidated.content == b""
    assert revalidated.headers["etag"] == etag
    assert revalidated.headers["cache-control"] == "private, no-cache"

    by_date = client.get(url, headers={**h, "If-Modified-Since": last_modified})
    assert by_date.status_code == 304

    stale = client.get(url, headers={**h, "If-None-Match": '"not-the-etag"'})
    assert stale.status_code == 200
    assert stale.content == first.content


def test_replacing_the_photo_changes_its_etag(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()
    h = auth_headers(admin.google_sub, admin.email)
    url = f"/api/v1/members/{target.id}/photo"
    _upload_photo(client, admin, target)
    etag = client.get(url, headers=h).headers["etag"]

    _upload_photo(client, admin, target, content=PNG_MAGIC_V2)
    resp = client.get(url, headers={**h, "If-None-Match": etag})
    assert resp.status_code == 200
    assert resp.content == PNG_MAGIC_V2
    assert resp.headers["etag"] != etag


def test_revalidation_still_goes_through_access_control(client, make_member, grant_permission):
    """``no-cache`` means every use hits the server: an actor without read access gets a
    403, never a 304 confirming their cached copy."""
    admin = _admin(make_member, grant_permission)
    target = make_member()
    _upload_photo(client, admin, target)
    url = f"/api/v1/members/{target.id}/photo"
    etag = client.get(url, headers=auth_headers(admin.google_sub, admin.email)).headers["etag"]

    outsider = make_member()
    resp = client.get(
        url, headers={**auth_headers(outsider.google_sub, outsider.email), "If-None-Match": etag}
    )
    assert resp.status_code == 403
    assert resp.headers["cache-control"] == "no-store"


def test_membership_form_download_is_privately_cacheable(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    target = make_member()
    h = auth_headers(admin.google_sub, admin.email)
    client.post(
        f"/api/v1/members/{target.id}/membership-form",
        files={"file": ("ba.pdf", PDF_MAGIC, "application/pdf")},
        headers=h,
    )
    url = f"/api/v1/members/{target.id}/membership-form"
    first = client.get(url, headers=h)
    assert first.status_code == 200
    assert first.headers["cache-control"] == "private, no-cache"
    assert client.get(url, headers={**h, "If-None-Match": first.headers["etag"]}).status_code == 304
