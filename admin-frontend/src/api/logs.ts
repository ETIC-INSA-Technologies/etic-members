import { api } from "./client";
import type { LogsListParams, PaginatedLogs } from "../types/api";

export const logsApi = {
  list: (params: LogsListParams = {}, signal?: AbortSignal) =>
    api.get<PaginatedLogs>(
      "/logs",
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
