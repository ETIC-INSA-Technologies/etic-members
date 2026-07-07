import { useQuery } from "@tanstack/react-query";
import { permissionsApi } from "../api/permissions";
import type { PermissionsListParams } from "../types/api";

export function usePermissions(params: PermissionsListParams = {}) {
  return useQuery({
    queryKey: ["permissions", params],
    queryFn: ({ signal }) => permissionsApi.list(params, signal),
    placeholderData: (prev) => prev,
  });
}
