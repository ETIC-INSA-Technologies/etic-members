import { api } from "./client";
import type {
  Permission,
  PermissionCreateRequest,
  PermissionUpdateRequest,
  PermissionsListParams,
  PermissionsListResponse,
} from "../types/api";

export const permissionsApi = {
  list: (params: PermissionsListParams = {}, signal?: AbortSignal) =>
    api.get<PermissionsListResponse>(
      "/permissions",
      { limit: params.limit ?? 50, offset: params.offset ?? 0 },
      signal,
    ),
  create: (payload: PermissionCreateRequest) => api.post<Permission>("/permissions", payload),
  update: (id: string, payload: PermissionUpdateRequest) =>
    api.patch<Permission>(`/permissions/${id}`, payload),
  remove: (id: string) => api.delete<void>(`/permissions/${id}`),
};
