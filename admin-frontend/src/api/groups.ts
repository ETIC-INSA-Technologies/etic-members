import { api, chemin } from "./client";
import type {
  Group,
  GroupCreateRequest,
  GroupDeleteResponse,
  GroupPermissionAssignResponse,
  GroupPermissionRemoveResponse,
  GroupPermissionsResponse,
  GroupUpdateRequest,
  GroupsListResponse,
  PaginatedMembers,
} from "../types/api";

export const groupsApi = {
  list: () => api.get<GroupsListResponse>("/groups"),
  create: (payload: GroupCreateRequest) => api.post<Group>("/groups", payload),
  update: (id: string, payload: GroupUpdateRequest) => api.patch<Group>(chemin`/groups/${id}`, payload),
  // `confirm` acknowledges the cascade: the group is detached from its remaining
  // members. Without it the backend answers 409 when the group is not empty.
  remove: (id: string, confirm = false) =>
    api.delete<GroupDeleteResponse>(chemin`/groups/${id}`, {
      query: confirm ? { confirm: true } : undefined,
    }),
  // Les membres d'un groupe passent par la liste filtrée (GET /members?group=code) :
  // c'est bien une réponse paginée, pas un simple { items }.
  members: (code: string) =>
    api.get<PaginatedMembers>("/members", { query: { group: code, limit: 200 } }),
  // L'endpoint existe bel et bien (GET /groups/{id}/permissions) mais rend des
  // `PermissionBrief` (id/code/nom), pas des `Permission` complètes : le cast qui
  // promettait ici description/scope/is_system était faux.
  permissions: (groupId: string) =>
    api.get<GroupPermissionsResponse>(chemin`/groups/${groupId}/permissions`),
  assignPermission: (groupId: string, permissionCode: string) =>
    api.post<GroupPermissionAssignResponse>(chemin`/groups/${groupId}/permissions`, {
      permission_code: permissionCode,
    }),
  removePermission: (groupId: string, permissionCode: string) =>
    api.delete<GroupPermissionRemoveResponse>(chemin`/groups/${groupId}/permissions/${permissionCode}`),
};
