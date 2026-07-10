import { useMemo } from "react";
import { useApplications } from "./useApplications";
import { useAuth } from "../auth/AuthContext";
import { HOST_APP_CODE, HOST_APP_NAME } from "../config";

/**
 * Maps an application prefix to its display name ("eticmembers" -> "ETIC Members").
 *
 * Listing applications needs `apps.read`, which a member allowed to manage groups may not
 * hold — the query is then skipped and prefixes fall back to their raw code, so the UI
 * degrades to the code rather than erroring.
 */
export function useAppLabel(): (prefix: string) => string {
  const { hasPermission } = useAuth();
  const { data } = useApplications({ enabled: hasPermission("eticmembers.apps.read") });

  return useMemo(() => {
    const nameByCode = new Map<string, string>([
      [HOST_APP_CODE, HOST_APP_NAME],
      ...(data?.items ?? []).map((app): [string, string] => [app.code, app.name]),
    ]);
    return (prefix: string) => nameByCode.get(prefix) ?? prefix;
  }, [data]);
}
