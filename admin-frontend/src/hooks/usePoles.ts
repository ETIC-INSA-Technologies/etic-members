import { useQuery } from "@tanstack/react-query";
import { polesApi } from "../api/poles";

/** Les pôles changent rarement : chaque `PositionSearchSelect` d'une page les relirait sinon. */
export function usePoles(enabled = true) {
  return useQuery({
    queryKey: ["poles"],
    queryFn: () => polesApi.list(),
    enabled,
    staleTime: 5 * 60_000,
  });
}
