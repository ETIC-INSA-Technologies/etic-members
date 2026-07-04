import { api } from "./client";
import type {
  Application,
  ApplicationCreateRequest,
  ApplicationUpdateRequest,
  ApplicationsListResponse,
} from "../types/api";

export const applicationsApi = {
  list: () => api.get<ApplicationsListResponse>("/applications"),
  create: (payload: ApplicationCreateRequest) => api.post<Application>("/applications", payload),
  update: (id: string, payload: ApplicationUpdateRequest) =>
    api.patch<Application>(`/applications/${id}`, payload),
  remove: (id: string) => api.delete<void>(`/applications/${id}`),
  /** Convenience: revoke = PATCH is_active:false; matches "active/revoked state" from the brief. */
  setActive: (id: string, isActive: boolean) =>
    api.patch<Application>(`/applications/${id}`, { is_active: isActive }),
};
