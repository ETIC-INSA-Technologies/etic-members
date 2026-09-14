import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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

/**
 * Invalide sur-le-champ l'ancien secret d'une application après une rotation, puis rafraîchit
 * la liste (l'échéance « Ancien secret accepté jusqu'au … » disparaît).
 */
export function useRevokePreviousSecret() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => applicationsApi.revokePreviousSecret(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["applications"] }),
  });
}
