import { api, ApiError } from "./client";

/**
 * Member file endpoints (membership PDF + profile photo).
 *
 * The cahier (§4, §17.1, §18.8) and ARCHITECTURE.md (`api/v1/files.py`,
 * owned by Agent B) require this feature but do not publish exact
 * request/response shapes or route names. The paths below are a reasonable
 * REST convention and MUST be confirmed/adjusted against Agent B's actual
 * implementation:
 *
 *   POST   /members/{id}/photo             multipart "file" -> { profile_picture_url }
 *   GET    /members/{id}/photo              (served/redirected binary)
 *   DELETE /members/{id}/photo              -> { ok }
 *   POST   /members/{id}/membership-form    multipart "file" -> { membership_form_url }
 *   GET    /members/{id}/membership-form    (served/redirected binary)
 *
 * Permissions (see backend `services/members.py`):
 *   photo            read: profile.read (own) | members.read (others)
 *                    write: profile.update (own) | members.update (others)
 *   membership form  read: profile.read (own) | members.read (others)
 *                    write: members.update — always, even on one's own record: an
 *                    administrative document is not self-serviceable.
 */
// Mirror the backend caps (settings.MAX_PHOTO_SIZE_BYTES / MAX_MEMBERSHIP_FORM_SIZE_BYTES)
// so an oversized file is refused with a clear message before any upload starts.
export const MAX_PHOTO_SIZE_BYTES = 5 * 1024 * 1024;
export const MAX_MEMBERSHIP_FORM_SIZE_BYTES = 5 * 1024 * 1024;

function assertMaxSize(file: File, maxBytes: number, label: string): void {
  if (file.size > maxBytes) {
    const maxMb = Math.round(maxBytes / (1024 * 1024));
    throw new ApiError(
      413,
      "payload_too_large",
      `${label} dépasse la taille maximale autorisée (${maxMb} Mo).`,
      { max_bytes: maxBytes, size: file.size },
    );
  }
}

export const filesApi = {
  uploadPhoto: async (memberId: string, file: File) => {
    assertMaxSize(file, MAX_PHOTO_SIZE_BYTES, "La photo");
    const form = new FormData();
    form.append("file", file);
    return api.postForm<{ profile_picture_url: string }>(`/members/${memberId}/photo`, form);
  },
  uploadMembershipForm: async (memberId: string, file: File) => {
    assertMaxSize(file, MAX_MEMBERSHIP_FORM_SIZE_BYTES, "Le bulletin d'adhésion");
    const form = new FormData();
    form.append("file", file);
    return api.postForm<{ membership_form_url: string }>(
      `/members/${memberId}/membership-form`,
      form,
    );
  },
  deletePhoto: (memberId: string) => api.delete<{ ok: boolean }>(`/members/${memberId}/photo`),
  // GET endpoints require the Bearer header, so a plain <a href>/<img src> can't reach
  // them — fetch the bytes here and let the caller display them via an object URL.
  fetchPhoto: (memberId: string) => api.getBlob(`/members/${memberId}/photo`),
  fetchMembershipForm: (memberId: string) => api.getBlob(`/members/${memberId}/membership-form`),
};
