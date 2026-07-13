import { api } from "./client";
import type {
  BackupRun,
  BackupTarget,
  BackupsOverview,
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
  metrics: (signal?: AbortSignal) => api.get<SystemMetrics>("/system/metrics", undefined, signal),

  backups: (signal?: AbortSignal) =>
    api.get<BackupsOverview>("/system/backups", undefined, signal),

  // Queues a forced backup: the backup service performs it, so the run comes back
  // "pending" and its outcome shows up in the overview a few seconds later.
  runBackup: (target: BackupTarget) => api.post<BackupRun>("/system/backups/run", { target }),

  storage: (signal?: AbortSignal) =>
    api.get<StorageOverview>("/system/storage", undefined, signal),

  listEvents: (params: ServerEventsListParams = {}, signal?: AbortSignal) =>
    api.get<PaginatedServerEvents>(
      "/system/events",
      {
        level: params.level,
        source: params.source,
        resolved: params.resolved,
        limit: params.limit ?? 50,
        offset: params.offset ?? 0,
      },
      signal,
    ),

  resolveEvent: (id: string, resolved: boolean) =>
    api.patch<ServerEvent>(`/system/events/${id}/resolve?resolved=${resolved}`),

  bulkResolveEvents: (ids: string[], resolved: boolean) =>
    api.post<ServerEventBulkResolveOut>("/system/events/resolve", { ids, resolved }),

  // Seule route de l'API sans `response_model` : son corps n'est pas dans l'OpenAPI, la
  // forme ci-dessous vient donc de `system_service.delete_storage_file` et ne peut pas
  // être vérifiée par le typecheck. L'UI ne lit pas ce corps (elle recharge l'inventaire).
  deleteStorageFile: (kind: StoredFileKind, memberId: string) =>
    api.delete<{ deleted: boolean; was_referenced: boolean }>(
      `/system/storage/file?kind=${kind}&member_id=${memberId}`,
    ),

  bulkDeleteStorageFiles: (files: StorageFileRef[]) =>
    api.post<StorageBulkDeleteOut>("/system/storage/delete", { files }),
};
