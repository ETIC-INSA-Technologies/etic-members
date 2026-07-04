import { useQuery } from "@tanstack/react-query";
import { auditLogsApi } from "../api/auditLogs";
import type { AuditLogsListParams } from "../types/api";

export function useAuditLogs(params: AuditLogsListParams) {
  return useQuery({
    queryKey: ["audit-logs", params],
    queryFn: ({ signal }) => auditLogsApi.list(params, signal),
    placeholderData: (prev) => prev,
  });
}
