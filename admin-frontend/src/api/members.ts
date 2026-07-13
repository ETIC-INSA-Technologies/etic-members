import { api } from "./client";
import type {
  MemberCreateRequest,
  MemberDetail,
  MemberDisableResponse,
  MemberGroupAssignResponse,
  MemberGroupRemoveResponse,
  MemberImportCommitRequest,
  MemberImportCommitResponse,
  MemberImportDraftPayload,
  MemberImportDraftResponse,
  MemberImportPlanRequest,
  MemberImportPreviewResponse,
  MemberImportSchemaResponse,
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

  // CSV import utility. Nothing is written before `commitImport`.
  importSchema: () => api.get<MemberImportSchemaResponse>("/members/import/schema"),
  importDraft: () => api.get<MemberImportDraftResponse>("/members/import/draft"),
  /** `version` = celle lue au chargement (verrou optimiste) ; la réponse porte la nouvelle. */
  saveImportDraft: (fileName: string | null, payload: MemberImportDraftPayload, version: number) =>
    api.put<MemberImportDraftResponse>("/members/import/draft", {
      file_name: fileName,
      payload,
      version,
    }),
  deleteImportDraft: () => api.delete<void>("/members/import/draft"),
  validateImport: (plan: MemberImportPlanRequest) =>
    api.post<MemberImportPreviewResponse>("/members/import/validate", plan),
  /**
   * Le commit ne prend PAS le même corps que la validation : chaque ligne y rejoue l'action
   * que `/validate` avait annoncée (`expected_action`). Sans elle, le serveur répond 422.
   */
  commitImport: (plan: MemberImportCommitRequest) =>
    api.post<MemberImportCommitResponse>("/members/import/commit", plan),
};
