import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { systemApi } from "../api/system";
import type { BackupsOverview, BackupTarget, ServerEventsListParams } from "../types/api";

/** A forced backup the backup service has not picked up yet, or has not finished. */
export function isBackupRunActive(run: { status: string } | null | undefined): boolean {
  return run?.status === "pending" || run?.status === "running";
}

/** Health metrics snapshot, auto-refreshed while the tab is open. */
export function useSystemMetrics() {
  return useQuery({
    queryKey: ["system-metrics"],
    queryFn: ({ signal }) => systemApi.metrics(signal),
    refetchInterval: 30_000,
  });
}

/** Charge processeur des `hours` dernières heures, au rythme des métriques. */
export function useCpuHistory(hours: number) {
  return useQuery({
    queryKey: ["system-cpu-history", hours],
    queryFn: ({ signal }) => systemApi.cpuHistory(hours, signal),
    refetchInterval: 30_000,
    // Pas de `placeholderData` : garder la courbe d'une autre période le temps de la
    // requête l'afficherait sous les libellés (axe, légende) de la nouvelle.
  });
}

/**
 * Backups inventory (walks the backup volumes server-side; no auto-refresh) — except while
 * a forced backup is in flight: it is performed by the backup service, so re-reading the
 * overview is the only way to learn it finished.
 */
export function useBackups() {
  return useQuery({
    queryKey: ["system-backups"],
    queryFn: ({ signal }) => systemApi.backups(signal),
    staleTime: 60_000,
    refetchInterval: (query) => {
      const data = query.state.data as BackupsOverview | undefined;
      const active =
        isBackupRunActive(data?.database.last_run) || isBackupRunActive(data?.media.last_run);
      return active ? 3_000 : false;
    },
  });
}

/** Force a backup now, without waiting for its CRON. */
export function useRunBackup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (target: BackupTarget) => systemApi.runBackup(target),
    // Re-read the overview: the queued run appears as in-flight, which starts the polling.
    onSettled: () => qc.invalidateQueries({ queryKey: ["system-backups"] }),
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
