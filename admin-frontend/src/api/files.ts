import { api } from "./client";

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
export const filesApi = {
  uploadPhoto: (memberId: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return api.postForm<{ profile_picture_url: string }>(`/members/${memberId}/photo`, form);
  },
  uploadMembershipForm: (memberId: string, file: File) => {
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
