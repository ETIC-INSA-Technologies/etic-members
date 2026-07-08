import { api } from "./client";
import type { LogFacets, LogsListParams, PaginatedLogs } from "../types/api";

export const logsApi = {
  facets: (signal?: AbortSignal) => api.get<LogFacets>("/audit-logs/facets", undefined, signal),
  list: (params: LogsListParams = {}, signal?: AbortSignal) =>
    // Network path "/audit-logs" (not "/logs") to avoid ad-blocker / privacy filters
    // that block request paths containing "/logs". UI route/label stay "Logs".
    api.get<PaginatedLogs>(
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
