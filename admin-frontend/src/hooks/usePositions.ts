import { useQuery } from "@tanstack/react-query";
import { positionsApi } from "../api/positions";

export function usePositions() {
  return useQuery({ queryKey: ["positions"], queryFn: () => positionsApi.list() });
}
