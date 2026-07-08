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

/** Préfixes d'application valides pour les codes de permission (eticmembers + apps déclarées). */
export function usePermissionPrefixes() {
  return useQuery({
    queryKey: ["permissions", "prefixes"],
    queryFn: ({ signal }) => permissionsApi.prefixes(signal),
  });
}
