"""Member file endpoint tests (cahier §18.8, §22.8)."""

from __future__ import annotations

import pytest

from tests.conftest import auth_headers

PDF_MAGIC = b"%PDF-1.4\n%mock pdf content\n" + b"0" * 32
PNG_MAGIC = b"\x89PNG\r\n\x1a\n" + b"\x00" * 100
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


def test_download_own_membership_form_allowed_with_profile_read(
    client, make_member, grant_permission
):
    """Reading one's own form stays possible (profile.read) — only writing is admin-only."""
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
