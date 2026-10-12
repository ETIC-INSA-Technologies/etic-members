import { useQuery } from "@tanstack/react-query";
import { positionsApi } from "../api/positions";

/** `enabled` : les pages qui n'offrent les postes qu'à certains administrateurs (import de
 * membres) ne déclenchent pas la lecture pour les autres. */
export function usePositions(enabled = true) {
  return useQuery({ ...positionsQueryOptions, enabled });
}

/** Clé et lecture des postes, partagées par le hook et les lectures impératives
 * (`queryClient.ensureQueryData`) pour qu'elles tombent sur le même cache. */
export const positionsQueryOptions = {
  queryKey: ["positions"],
  queryFn: () => positionsApi.list(),
};
