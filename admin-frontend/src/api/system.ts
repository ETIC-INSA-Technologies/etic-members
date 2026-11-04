import { api, apiLong, chemin } from "./client";
import { lireFichier } from "./files";
import type {
  BackupRun,
  BackupTarget,
  BackupsOverview,
  CpuHistory,
  PaginatedServerEvents,
  ServerEvent,
  ServerEventBulkResolveOut,
  ServerEventsListParams,
  StorageBulkDeleteOut,
  StorageFileRef,
  StorageOverview,
  StoredFileKind,
  SystemMetrics,
} from "../types/api";

export const systemApi = {
  // Network prefix "/system" (not "/errors"/"/logs") to avoid ad-blocker /
  // privacy filters that block those path substrings. UI label stays "Gestion serveur".
  metrics: (signal?: AbortSignal) => api.get<SystemMetrics>("/system/metrics", { signal }),

  // Charge processeur des `hours` dernières heures, relevée par l'API toutes les 30 s.
  cpuHistory: (hours: number, signal?: AbortSignal) =>
    api.get<CpuHistory>("/system/metrics/cpu-history", { query: { hours }, signal }),

  backups: (signal?: AbortSignal) => api.get<BackupsOverview>("/system/backups", { signal }),

  // Queues a forced backup: the backup service performs it, so the run comes back
  // "pending" and its outcome shows up in the overview a few seconds later.
  runBackup: (target: BackupTarget) => api.post<BackupRun>("/system/backups/run", { target }),

  storage: (signal?: AbortSignal) => api.get<StorageOverview>("/system/storage", { signal }),

  listEvents: (params: ServerEventsListParams = {}, signal?: AbortSignal) =>
    api.get<PaginatedServerEvents>("/system/events", {
      query: {
        level: params.level,
        source: params.source,
        resolved: params.resolved,
        limit: params.limit ?? 50,
        offset: params.offset ?? 0,
      },
      signal,
    }),

  resolveEvent: (id: string, resolved: boolean) =>
    api.patch<ServerEvent>(chemin`/system/events/${id}/resolve`, undefined, {
      query: { resolved },
    }),

  bulkResolveEvents: (ids: string[], resolved: boolean) =>
    api.post<ServerEventBulkResolveOut>("/system/events/resolve", { ids, resolved }),

  // Seule route de l'API sans `response_model` : son corps n'est pas dans l'OpenAPI, la
  // forme ci-dessous vient donc de `system_service.delete_storage_file` et ne peut pas
  // être vérifiée par le typecheck. L'UI ne lit pas ce corps (elle recharge l'inventaire).
  deleteStorageFile: (kind: StoredFileKind, memberId: string) =>
    api.delete<{ deleted: boolean; was_referenced: boolean }>("/system/storage/file", {
      query: { kind, member_id: memberId },
    }),

  /** Les octets d'un fichier de l'inventaire (aperçu), désigné comme pour la suppression. */
  readStorageFile: (kind: StoredFileKind, memberId: string, signal?: AbortSignal) =>
    lireFichier("/system/storage/file", signal, { kind, member_id: memberId }),

  // Suppression définitive de fichiers en masse (stockage puis références) : délai long.
  bulkDeleteStorageFiles: (files: StorageFileRef[]) =>
    apiLong.post<StorageBulkDeleteOut>("/system/storage/delete", { files }),
};
