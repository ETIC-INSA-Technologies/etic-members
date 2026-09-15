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

/** Une application, pour sa fiche. Couverte par l'invalidation du préfixe `["applications"]`. */
export function useApplication(id: string | undefined) {
  return useQuery({
    queryKey: ["applications", id],
    queryFn: () => applicationsApi.get(id as string),
    enabled: Boolean(id),
  });
}

/** Droits rattachés à une application et droits acquis par son préfixe. */
export function useApplicationPermissions(id: string | undefined) {
  return useQuery({
    queryKey: ["application-permissions", id],
    queryFn: () => applicationsApi.permissions(id as string),
    enabled: Boolean(id),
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
