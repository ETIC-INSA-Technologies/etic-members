import { useQuery } from "@tanstack/react-query";
import { serverEventsApi } from "../api/serverEvents";
import type { ServerEventsListParams } from "../types/api";

export function useServerEvents(params: ServerEventsListParams) {
  return useQuery({
    queryKey: ["server-events", params],
    queryFn: ({ signal }) => serverEventsApi.list(params, signal),
    placeholderData: (prev) => prev,
  });
}
