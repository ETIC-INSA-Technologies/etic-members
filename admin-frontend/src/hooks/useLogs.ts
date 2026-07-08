import { useQuery } from "@tanstack/react-query";
import { logsApi } from "../api/logs";
import type { LogsListParams } from "../types/api";

export function useLogs(params: LogsListParams) {
  return useQuery({
    queryKey: ["logs", params],
    queryFn: ({ signal }) => logsApi.list(params, signal),
    placeholderData: (prev) => prev,
  });
}

export function useLogFacets() {
  return useQuery({
    queryKey: ["logs", "facets"],
    queryFn: ({ signal }) => logsApi.facets(signal),
    staleTime: 5 * 60 * 1000,
  });
}
