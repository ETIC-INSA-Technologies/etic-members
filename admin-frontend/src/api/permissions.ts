import { api } from "./client";
import type {
  Permission,
  PermissionCreateRequest,
  PermissionDeleteResponse,
  PermissionPrefixesResponse,
  PermissionUpdateRequest,
  PermissionsListParams,
  PermissionsListResponse,
} from "../types/api";

export const permissionsApi = {
  list: (params: PermissionsListParams = {}, signal?: AbortSignal) =>
    api.get<PermissionsListResponse>(
      "/permissions",
      {
        limit: params.limit ?? 50,
        offset: params.offset ?? 0,
        ...(params.app ? { app: params.app } : {}),
      },
      signal,
    ),
  prefixes: (signal?: AbortSignal) =>
    api.get<PermissionPrefixesResponse>("/permissions/prefixes", undefined, signal),
  create: (payload: PermissionCreateRequest) => api.post<Permission>("/permissions", payload),
  update: (id: string, payload: PermissionUpdateRequest) =>
    api.patch<Permission>(`/permissions/${id}`, payload),
  // `confirm` acknowledges the cascade: the permission is detached from the groups
  // and applications still using it. Without it the backend answers 409.
  remove: (id: string, confirm = false) =>
    api.delete<PermissionDeleteResponse>(
      `/permissions/${id}`,
      confirm ? { confirm: true } : undefined,
    ),
};
