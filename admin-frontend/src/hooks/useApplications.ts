import { useQuery } from "@tanstack/react-query";
import { applicationsApi } from "../api/applications";

interface UseApplicationsOptions {
  /** Skip the request — listing applications needs `access.manage`. */
  enabled?: boolean;
}

export function useApplications({ enabled = true }: UseApplicationsOptions = {}) {
  return useQuery({
    queryKey: ["applications"],
    queryFn: () => applicationsApi.list(),
    enabled,
  });
}
