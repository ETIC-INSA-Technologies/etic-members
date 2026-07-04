import { api } from "./client";
import type { AuditLogsListParams, PaginatedAuditLogs } from "../types/api";

export const auditLogsApi = {
  list: (params: AuditLogsListParams = {}, signal?: AbortSignal) =>
    api.get<PaginatedAuditLogs>(
      "/audit-logs",
      {
        action: params.action,
        resource_type: params.resource_type,
        actor_member_id: params.actor_member_id,
        limit: params.limit ?? 50,
        offset: params.offset ?? 0,
      },
      signal,
    ),
};
