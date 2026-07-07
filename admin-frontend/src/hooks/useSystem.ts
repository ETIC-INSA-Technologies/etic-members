import { useQuery } from "@tanstack/react-query";
import { systemApi } from "../api/system";
import type { ServerEventsListParams } from "../types/api";

/** Health metrics snapshot, auto-refreshed while the tab is open. */
export function useSystemMetrics() {
  return useQuery({
    queryKey: ["system-metrics"],
    queryFn: ({ signal }) => systemApi.metrics(signal),
    refetchInterval: 30_000,
  });
}

/** Backups inventory (walks the backup volumes server-side; no auto-refresh). */
export function useBackups() {
  return useQuery({
    queryKey: ["system-backups"],
    queryFn: ({ signal }) => systemApi.backups(signal),
    staleTime: 60_000,
  });
}

/** Internal media storage inventory (walks MEDIA_ROOT server-side; no auto-refresh). */
export function useStorage() {
  return useQuery({
    queryKey: ["system-storage"],
    queryFn: ({ signal }) => systemApi.storage(signal),
    staleTime: 60_000,
  });
}

export function useServerEvents(params: ServerEventsListParams) {
  return useQuery({
    queryKey: ["server-events", params],
    queryFn: ({ signal }) => systemApi.listEvents(params, signal),
    placeholderData: (prev) => prev,
  });
}
