import { useQuery } from "@tanstack/react-query";
import { mandateApi } from "../api/mandate";

export function useCurrentPresident() {
  return useQuery({
    queryKey: ["current-president"],
    queryFn: () => mandateApi.currentPresident(),
    retry: false,
  });
}

export function useCurrentBoard() {
  return useQuery({ queryKey: ["current-board"], queryFn: () => mandateApi.currentBoard() });
}
