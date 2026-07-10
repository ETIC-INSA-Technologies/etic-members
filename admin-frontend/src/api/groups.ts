import { api } from "./client";
import type {
  Group,
  GroupCreateRequest,
  GroupPermissionAssignResponse,
  GroupPermissionRemoveResponse,
  GroupUpdateRequest,
  GroupsListResponse,
  Member,
  Permission,
  PermissionsListResponse,
} from "../types/api";

export const groupsApi = {
  list: () => api.get<GroupsListResponse>("/groups"),
  create: (payload: GroupCreateRequest) => api.post<Group>("/groups", payload),
  update: (id: string, payload: GroupUpdateRequest) => api.patch<Group>(`/groups/${id}`, payload),
  // `confirm` acknowledges the cascade: the group is detached from its remaining
  // members. Without it the backend answers 409 when the group is not empty.
  remove: (id: string, confirm = false) =>
    api.delete<void>(`/groups/${id}`, confirm ? { confirm: true } : undefined),
  // Not explicitly documented as a separate endpoint in the cahier; the admin
  // UI derives "members of a group" by listing members filtered by group
  // (GET /members?group=code), which IS documented (§12.1).
  members: (code: string) => api.get<{ items: Member[] }>("/members", { group: code, limit: 200 }),
  // ASSUMED endpoint (natural GET counterpart to §14.5/14.6's POST/DELETE on
  // the same sub-resource). Confirm with Agent C; if missing, this must be
  // added so the admin UI can display a group's current permissions.
  permissions: (groupId: string) =>
    api.get<PermissionsListResponse>(`/groups/${groupId}/permissions`) as Promise<{
      items: Permission[];
    }>,
  assignPermission: (groupId: string, permissionCode: string) =>
    api.post<GroupPermissionAssignResponse>(`/groups/${groupId}/permissions`, {
      permission_code: permissionCode,
    }),
  removePermission: (groupId: string, permissionCode: string) =>
    api.delete<GroupPermissionRemoveResponse>(`/groups/${groupId}/permissions/${permissionCode}`),
};
