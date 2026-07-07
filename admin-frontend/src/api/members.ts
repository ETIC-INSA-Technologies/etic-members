import { api } from "./client";
import type {
  MemberCreateRequest,
  MemberDetail,
  MemberDisableResponse,
  MemberGroupAssignResponse,
  MemberGroupRemoveResponse,
  MemberUpdateRequest,
  MembersListParams,
  PaginatedMembers,
} from "../types/api";

export const membersApi = {
  list: (params: MembersListParams = {}, signal?: AbortSignal) =>
    api.get<PaginatedMembers>(
      "/members",
      {
        status: params.status,
        group: params.group,
        account_type: params.account_type,
        search: params.search,
        sort_by: params.sort_by,
        sort_dir: params.sort_dir,
        limit: params.limit ?? 25,
        offset: params.offset ?? 0,
      },
      signal,
    ),
  get: (id: string) => api.get<MemberDetail>(`/members/${id}`),
  create: (payload: MemberCreateRequest) => api.post<MemberDetail>("/members", payload),
  update: (id: string, payload: MemberUpdateRequest) =>
    api.patch<MemberDetail>(`/members/${id}`, payload),
  disable: (id: string) => api.post<MemberDisableResponse>(`/members/${id}/disable`),
  /** Logical delete: sets status = disabled server-side (cahier §12.5). */
  remove: (id: string) => api.delete<MemberDisableResponse | void>(`/members/${id}`),
  assignGroup: (memberId: string, groupCode: string) =>
    api.post<MemberGroupAssignResponse>(`/members/${memberId}/groups`, { group_code: groupCode }),
  removeGroup: (memberId: string, groupCode: string) =>
    api.delete<MemberGroupRemoveResponse>(`/members/${memberId}/groups/${groupCode}`),
};
