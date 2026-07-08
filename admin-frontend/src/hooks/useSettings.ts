import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { settingsApi } from "../api/settings";
import type { AppSettings, AppSettingsUpdate } from "../types/api";

/** Effective application settings + their .env defaults. */
export function useSettings() {
  return useQuery({
    queryKey: ["settings"],
    queryFn: ({ signal }) => settingsApi.get(signal),
    staleTime: 60_000,
  });
}

/** Persist a partial settings update; primes the cache with the returned state. */
export function useUpdateSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: AppSettingsUpdate) => settingsApi.update(payload),
    onSuccess: (data: AppSettings) => {
      queryClient.setQueryData(["settings"], data);
    },
  });
}
