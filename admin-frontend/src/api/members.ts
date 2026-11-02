import { api, apiLong, chemin } from "./client";
import type {
  MemberBulkAction,
  MemberBulkDeleteResponse,
  MemberBulkFilters,
  MemberBulkStatus,
  MemberBulkStatusResponse,
  MemberCreateRequest,
  MemberDetail,
  MemberMatchingPreview,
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
    api.get<PaginatedMembers>("/members", {
      query: {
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
    }),
  get: (id: string) => api.get<MemberDetail>(chemin`/members/${id}`),
  create: (payload: MemberCreateRequest) => api.post<MemberDetail>("/members", payload),
  update: (id: string, payload: MemberUpdateRequest) =>
    api.patch<MemberDetail>(chemin`/members/${id}`, payload),
  disable: (id: string) => api.post<MemberDisableResponse>(chemin`/members/${id}/disable`),
  /** Permanent, cascading delete server-side (cahier §12.5) — irreversible. */
  remove: (id: string) => api.delete<void>(chemin`/members/${id}`),
  /** Drops the status the handover scheduled for the changeover day. */
  cancelScheduledStatus: (id: string) =>
    api.delete<void>(chemin`/members/${id}/scheduled-status`),

  // Actions de masse (jusqu'à 500 membres sélectionnés, ou toute une liste filtrée, sans
  // plafond) : délai long (`apiLong`), une écriture abandonnée trop tôt paraîtrait échouée.
  /** Same permanent delete for several members, all or nothing: one refusal (protected
   * member, last superadmin, own account) aborts the whole batch server-side. */
  bulkRemove: (ids: string[]) =>
    apiLong.post<MemberBulkDeleteResponse>("/members/delete", { ids }),
  /** What a bulk action by filters (`removeMatching`, `setStatusMatching`) would change
   * (all pages) — nothing is written. The own account and the protected members out of
   * reach are excluded, not refused. */
  previewMatching: (filters: MemberBulkFilters, action: MemberBulkAction) =>
    apiLong.post<MemberMatchingPreview>("/members/matching/preview", { filters, action }),
  /** Permanent delete of every member the list's filters match, all or nothing.
   * `expectedCount` = the preview's `affected`, confirmed by the admin: the server answers
   * 409 and deletes nothing if the list has changed since. */
  removeMatching: (filters: MemberBulkFilters, expectedCount: number) =>
    apiLong.post<MemberBulkDeleteResponse>("/members/delete-matching", {
      filters,
      expected_count: expectedCount,
    }),
  /** Disable or reactivate several members — one direction, never a toggle: those already
   * in `status` are left alone. All or nothing, like `bulkRemove`. */
  bulkSetStatus: (ids: string[], status: MemberBulkStatus) =>
    apiLong.post<MemberBulkStatusResponse>("/members/status", { ids, status }),
  /** Same, for every member the list's filters match; same 409 as `removeMatching`. */
  setStatusMatching: (filters: MemberBulkFilters, status: MemberBulkStatus, expectedCount: number) =>
    apiLong.post<MemberBulkStatusResponse>("/members/status-matching", {
      filters,
      status,
      expected_count: expectedCount,
    }),
  assignGroup: (memberId: string, groupCode: string) =>
    api.post<MemberGroupAssignResponse>(chemin`/members/${memberId}/groups`, {
      group_code: groupCode,
    }),
  removeGroup: (memberId: string, groupCode: string) =>
    api.delete<MemberGroupRemoveResponse>(chemin`/members/${memberId}/groups/${groupCode}`),

  // CSV import utility. Nothing is written before `commitImport`. Jusqu'à 500 lignes
  // enregistrées (brouillon) ou contrôlées contre la base : délai long, sauf lecture et effacement.
  importSchema: () => api.get<MemberImportSchemaResponse>("/members/import/schema"),
  importDraft: () => api.get<MemberImportDraftResponse>("/members/import/draft"),
  /** `version` = celle lue au chargement (verrou optimiste) ; la réponse porte la nouvelle. */
  saveImportDraft: (fileName: string | null, payload: MemberImportDraftPayload, version: number) =>
    apiLong.put<MemberImportDraftResponse>("/members/import/draft", {
      file_name: fileName,
      payload,
      version,
    }),
  deleteImportDraft: () => api.delete<void>("/members/import/draft"),
  validateImport: (plan: MemberImportPlanRequest) =>
    apiLong.post<MemberImportPreviewResponse>("/members/import/validate", plan),
  /**
   * Le commit ne prend PAS le même corps que la validation : chaque ligne y rejoue l'action
   * que `/validate` avait annoncée (`expected_action`). Sans elle, le serveur répond 422.
   */
  commitImport: (plan: MemberImportCommitRequest) =>
    apiLong.post<MemberImportCommitResponse>("/members/import/commit", plan),
};
