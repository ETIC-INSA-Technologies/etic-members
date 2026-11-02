import { ErreurApi, type ParametresRequete } from "@etic-insa/auth";
import { api, apiLong, chemin } from "./client";
import type { FileUploadResponse, OkResponse } from "../types/api";

/**
 * Member file endpoints (membership PDF + profile photo), as published by the
 * backend's OpenAPI:
 *
 *   POST   /members/{id}/photo             multipart "file" -> FileUploadResponse
 *   GET    /members/{id}/photo              (served binary)
 *   DELETE /members/{id}/photo              -> OkResponse
 *   POST   /members/{id}/membership-form    multipart "file" -> FileUploadResponse
 *   GET    /members/{id}/membership-form    (served binary)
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
    throw new ErreurApi(
      413,
      "payload_too_large",
      `${label} dépasse la taille maximale autorisée (${maxMb} Mo).`,
      { max_bytes: maxBytes, size: file.size },
    );
  }
}

/**
 * Les octets d'un fichier stocké (photo, bulletin, aperçu de l'inventaire), avec le jeton
 * Bearer : un `<img src>` ou un `<a href>` ne peut pas s'authentifier. Délai long, comme l'envoi
 * (jusqu'à 5 Mo, au-delà des 30 s par défaut sur une connexion lente). Se passe tel quel en
 * `AuthImageCharger` (chemin, signal) ; `query` pour une route qui désigne le fichier par sa
 * chaîne de requête.
 */
export function lireFichier(
  chemin: string,
  signal?: AbortSignal,
  query?: ParametresRequete,
): Promise<Blob> {
  return apiLong.lireBlob(chemin, { signal, query });
}

export const filesApi = {
  // Les deux envois rendent un `FileUploadResponse` ({ member_id, url }) — et non
  // { profile_picture_url } / { membership_form_url } comme le prétendait ce fichier.
  uploadPhoto: async (memberId: string, file: File) => {
    assertMaxSize(file, MAX_PHOTO_SIZE_BYTES, "La photo");
    const form = new FormData();
    form.append("file", file);
    return apiLong.post<FileUploadResponse>(chemin`/members/${memberId}/photo`, form);
  },
  uploadMembershipForm: async (memberId: string, file: File) => {
    assertMaxSize(file, MAX_MEMBERSHIP_FORM_SIZE_BYTES, "Le bulletin d'adhésion");
    const form = new FormData();
    form.append("file", file);
    return apiLong.post<FileUploadResponse>(chemin`/members/${memberId}/membership-form`, form);
  },
  deletePhoto: (memberId: string) => api.delete<OkResponse>(chemin`/members/${memberId}/photo`),
  // GET endpoints require the Bearer header, so a plain <a href>/<img src> can't reach
  // them — fetch the bytes here and let the caller display them via an object URL.
  fetchPhoto: (memberId: string) => lireFichier(chemin`/members/${memberId}/photo`),
  fetchMembershipForm: (memberId: string) =>
    lireFichier(chemin`/members/${memberId}/membership-form`),
};
