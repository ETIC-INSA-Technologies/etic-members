import { api, chemin } from "./client";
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
    api.get<PermissionsListResponse>("/permissions", {
      query: {
        limit: params.limit ?? 50,
        offset: params.offset ?? 0,
        app: params.app,
      },
      signal,
    }),
  prefixes: (signal?: AbortSignal) =>
    api.get<PermissionPrefixesResponse>("/permissions/prefixes", { signal }),
  create: (payload: PermissionCreateRequest) => api.post<Permission>("/permissions", payload),
  update: (id: string, payload: PermissionUpdateRequest) =>
    api.patch<Permission>(chemin`/permissions/${id}`, payload),
  // `confirm` acknowledges the cascade: the permission is detached from the groups
  // and applications still using it. Without it the backend answers 409.
  remove: (id: string, confirm = false) =>
    api.delete<PermissionDeleteResponse>(chemin`/permissions/${id}`, {
      query: confirm ? { confirm: true } : undefined,
    }),
};
