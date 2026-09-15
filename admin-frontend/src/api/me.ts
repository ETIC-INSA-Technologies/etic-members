import { api } from "./client";
import type {
  MeResponse,
  MeGroupsResponse,
  MePermissionsResponse,
  MePreferencesUpdateRequest,
  MeUpdateRequest,
} from "../types/api";

export const meApi = {
  get: () => api.get<MeResponse>("/me"),
  /**
   * Ferme la session **côté serveur** (204). Le backend incrémente un `token_version` qui
   * invalide immédiatement toutes les sessions du membre : sans cet appel, se déconnecter ne
   * faisait qu'oublier le jeton dans ce navigateur — un jeton volé restait valide jusqu'à
   * trente jours. Envoyé avec credentials : la réponse efface aussi le cookie SSO.
   */
  logout: () => api.post<void>("/auth/logout", undefined, { credentials: "include" }),
  groups: () => api.get<MeGroupsResponse>("/me/groups"),
  permissions: () => api.get<MePermissionsResponse>("/me/permissions"),
  /** Edit one's own profile. Only the self-editable fields are accepted (see MeUpdateRequest). */
  update: (body: MeUpdateRequest) => api.patch<MeResponse>("/me", body),
  /** Interface preferences (theme) — authentication only, no permission required. */
  updatePreferences: (body: MePreferencesUpdateRequest) =>
    api.patch<MeResponse>("/me/preferences", body),
};
