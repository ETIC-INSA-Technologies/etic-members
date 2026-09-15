import { api } from "./client";
import type {
  Application,
  ApplicationCreateRequest,
  ApplicationCreatedResponse,
  ApplicationPermissionActionResponse,
  ApplicationPermissionsResponse,
  ApplicationUpdateRequest,
  ApplicationsListResponse,
} from "../types/api";

export const applicationsApi = {
  list: () => api.get<ApplicationsListResponse>("/applications"),
  get: (id: string) => api.get<Application>(`/applications/${id}`),
  // La création rend un `ApplicationCreatedResponse` : c'est l'unique moment où le serveur
  // livre le secret en clair. Le typer `Application` effaçait ce champ du contrat côté front.
  create: (payload: ApplicationCreateRequest) =>
    api.post<ApplicationCreatedResponse>("/applications", payload),
  update: (id: string, payload: ApplicationUpdateRequest) =>
    api.patch<Application>(`/applications/${id}`, payload),
  /** Régénère le secret et le rend en clair, une seule fois (comme à la création). */
  rotateSecret: (id: string) =>
    api.post<ApplicationCreatedResponse>(`/applications/${id}/rotate-secret`),
  /**
   * Coupe tout de suite l'ancien secret encore accepté après une rotation (fuite) au lieu
   * d'attendre `previous_secret_expires_at`, qui revient alors à null. Idempotent.
   */
  revokePreviousSecret: (id: string) =>
    api.post<Application>(`/applications/${id}/revoke-previous-secret`),
  /**
   * Suppression définitive : scopes, codes et sessions SSO, permissions du préfixe et leurs
   * liens aux groupes. Seul le journal d'audit reste. Pour couper l'accès sans rien perdre,
   * révoquer (`setActive(id, false)`).
   */
  remove: (id: string) => api.delete<void>(`/applications/${id}`),
  /** Révocation réversible : PATCH is_active. */
  setActive: (id: string, isActive: boolean) =>
    api.patch<Application>(`/applications/${id}`, { is_active: isActive }),
  /** Droits rattachés (scopes) et droits acquis par le préfixe de l'application. */
  permissions: (id: string) =>
    api.get<ApplicationPermissionsResponse>(`/applications/${id}/permissions`),
  attachPermission: (id: string, permissionCode: string) =>
    api.post<ApplicationPermissionActionResponse>(`/applications/${id}/permissions`, {
      permission_code: permissionCode,
    }),
  detachPermission: (id: string, permissionCode: string) =>
    api.delete<ApplicationPermissionActionResponse>(
      `/applications/${id}/permissions/${encodeURIComponent(permissionCode)}`,
    ),
};
