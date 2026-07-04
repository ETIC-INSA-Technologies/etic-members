import { api } from "./client";
import type {
  Permission,
  PermissionCreateRequest,
  PermissionUpdateRequest,
  PermissionsListResponse,
} from "../types/api";

export const permissionsApi = {
  list: () => api.get<PermissionsListResponse>("/permissions"),
  create: (payload: PermissionCreateRequest) => api.post<Permission>("/permissions", payload),
  update: (id: string, payload: PermissionUpdateRequest) =>
    api.patch<Permission>(`/permissions/${id}`, payload),
  remove: (id: string) => api.delete<void>(`/permissions/${id}`),
};
