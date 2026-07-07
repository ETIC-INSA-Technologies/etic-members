import { api } from "./client";
import type {
  PaginatedServerEvents,
  ServerEvent,
  ServerEventsListParams,
} from "../types/api";

export const serverEventsApi = {
  list: (params: ServerEventsListParams = {}, signal?: AbortSignal) =>
    // Network path "/system-events" (not "/errors"/"/logs") to avoid ad-blocker /
    // privacy filters that block those path substrings. UI route/label stay "Erreurs serveur".
    api.get<PaginatedServerEvents>(
      "/system-events",
      {
        level: params.level,
        source: params.source,
        resolved: params.resolved,
        limit: params.limit ?? 50,
        offset: params.offset ?? 0,
      },
      signal,
    ),

  resolve: (id: string, resolved: boolean) =>
    api.patch<ServerEvent>(`/system-events/${id}/resolve?resolved=${resolved}`),
};
