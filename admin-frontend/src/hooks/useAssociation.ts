import { useQuery } from "@tanstack/react-query";
import { associationApi } from "../api/association";

export function useCurrentPresident() {
  return useQuery({
    queryKey: ["current-president"],
    queryFn: () => associationApi.currentPresident(),
    retry: false,
  });
}

export function useCurrentBoard() {
  return useQuery({ queryKey: ["current-board"], queryFn: () => associationApi.currentBoard() });
}
